"""Where does a scan without coordinates belong?

Some apps save a scan or a model without saying where it was made or which way north is. The shape of the ground can tell:
this tries the scan at every position and heading on the baseline, and keeps the one that fits best.

The answer is only a starting point, right to a few metres. It says nothing about change. align_and_check still has to fit the
scan on ground that did not move, and applies every pass/fail rule.

The scan must be in metres, with its third axis roughly up. A lean of up to about 8 degrees is solved along the way. The wrong
size is not: without a known size, wrong places fit too well.
"""
from dataclasses import dataclass

import numpy as np
from scipy.fft import irfft2, next_fast_len, rfft2
from scipy.ndimage import minimum_filter

from .align import AlignmentError, Sampler
from .geometry import Surface

SEARCH_CELL_M = 2.0  # the search over the whole area
FIT_CELL_M = 0.5  # the best places are then fitted on this
POINT_M = 0.3  # the scan is thinned to one point per square of this size
HEADING_STEP_DEG = 4.0
MOST_POINTS = 8000  # for the fit, which takes most of the time
KEPT = 40  # places taken from the search to the fit
MOST_LEAN = 0.15  # as a slope, 8.5 degrees
ON_GROUND = 0.9  # share of the scan that must lie on known ground
SAME_PLACE_M, SAME_HEADING_DEG = 4.0, 10.0
# Both limits come from trials on lidar of banks and cliffs. See docs/placing.md before changing them.
MIN_UNIQUE = 1.5  # the next best place must fit this much worse
MAX_RMS_M = 0.2  # a worse fit than this is no evidence of anything
UPRIGHT_DEG = 2.0  # a smaller lean is left alone: phones know which way is down
MIN_CELLS = 20  # of 2 m, so 80 square metres
MAX_CELLS = 4_000_000  # of 2 m, so 16 square kilometres


@dataclass(frozen=True)
class Placed:
    """rotation and shift bring the scan to the baseline: (points - middle) @ rotation.T + shift."""

    middle: np.ndarray
    rotation: np.ndarray
    shift: np.ndarray
    lean_deg: float  # that was found. It is only taken out when it is more than UPRIGHT_DEG
    rms_m: float  # over the best-fitting 60%
    unique: float  # how much worse the next best place fits. MIN_UNIQUE or more

    def apply(self, points):
        return (points - self.middle) @ self.rotation.T + self.shift


class _Ground:
    """The baseline in the two sizes of cell that are needed. Rows run north here, unlike in Surface."""

    def __init__(self, surface: Surface):
        heights = np.asarray(surface.heights, float)[::-1]
        south = surface.north - len(heights) * surface.cell_size
        fine, fine_cell = _coarser(heights, surface.cell_size, FIT_CELL_M)
        self.sampler = Sampler(Surface(fine[::-1], surface.west, south + len(fine) * fine_cell, fine_cell, surface.frame,
                                       surface.height_reference))
        coarse, self.cell = _coarser(fine, fine_cell, SEARCH_CELL_M)
        self.west, self.south, self.size = surface.west, south, coarse.shape
        known = np.isfinite(coarse)
        if not known.any():
            raise AlignmentError("The baseline has too little ground to look for the scan on.")
        # Heights near zero keep the sums below exact.
        heights = np.where(known, coarse - coarse[known].mean(), 0.0)
        self.shape = tuple(next_fast_len(n + 200, real=True) for n in coarse.shape)
        self.known, self.heights, self.squares = (rfft2(a, self.shape) for a in (known.astype(float), heights, heights**2))

    def misfit(self, model, there):
        """Error of a small height grid at every position, at its best height and lean. Infinite where the ground is unknown."""
        rows, columns = (self.size[i] - model.shape[i] + 1 for i in (0, 1))
        if rows < 1 or columns < 1:
            return None
        n = there.sum()
        model = np.where(there, model - model[there].mean(), 0.0)

        def sums(ground, weights):
            return irfft2(ground * np.conj(rfft2(weights, self.shape)), self.shape)[:rows, :columns]

        inside = there.astype(float)
        mean = sums(self.heights, inside) / n
        error = (sums(self.squares, inside) - 2 * sums(self.heights, model) + (model**2).sum()) / n - mean**2
        # A lean adds a slope. What a slope explains is taken off, up to the largest lean.
        row, column = np.nonzero(there)
        across, up = np.zeros(there.shape), np.zeros(there.shape)
        across[row, column], up[row, column] = column - column.mean(), row - row.mean()
        for axis in (across, up - across * (up * across).sum() / max((across**2).sum(), 1e-9)):
            length = np.sqrt((axis**2).sum())
            if length < 1e-6:
                continue
            slope = (sums(self.heights, axis) - (model * axis).sum()) / length / np.sqrt(n)
            most = MOST_LEAN * self.cell * length / np.sqrt(n)
            lean = np.clip(slope, -most, most)
            error = error - 2 * slope * lean + lean**2
        return np.where(sums(self.known, inside) > ON_GROUND * n, np.sqrt(np.maximum(error, 1e-9)), np.inf)


def _coarser(heights, cell, wanted):
    """Averages whole blocks of cells, up to about the wanted size. A block needs half of its cells."""
    k = max(1, round(wanted / cell))
    if k == 1:
        return heights, cell
    rows, columns = (n // k for n in heights.shape)
    if not rows or not columns:
        raise AlignmentError("The baseline is too small to look for the scan on.")
    blocks = heights[:rows * k, :columns * k].reshape(rows, k, columns, k)
    known = np.isfinite(blocks)
    count = known.sum(axis=(1, 3))
    total = np.where(known, blocks, 0).sum(axis=(1, 3))
    return np.where(count * 2 >= k * k, total / np.maximum(count, 1), np.nan), cell * k


def _grid(points, cell):
    """Mean height per cell, which cells have any, and the south-west corner."""
    corner = points[:, :2].min(axis=0)
    column, row = ((points[:, :2] - corner) / cell).astype(np.int64).T
    shape = row.max() + 1, column.max() + 1
    flat = row * shape[1] + column
    count = np.bincount(flat, minlength=shape[0] * shape[1])
    heights = np.bincount(flat, weights=points[:, 2], minlength=len(count)) / np.maximum(count, 1)
    return heights.reshape(shape), (count > 0).reshape(shape), corner


def _turn(degrees):
    c, s = np.cos(np.radians(degrees)), np.sin(np.radians(degrees))
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def _search(points, ground, on_progress):
    """The best places on the coarse grid, as (error, east, north, heading), best first."""
    found = []
    headings = np.arange(0, 360, HEADING_STEP_DEG)
    for i, heading in enumerate(headings):
        model, there, corner = _grid(points @ _turn(heading).T, ground.cell)
        if there.sum() < MIN_CELLS:
            raise AlignmentError(f"The scan covers too little ground to find its place. It needs {MIN_CELLS * SEARCH_CELL_M**2:.0f} m² or more.")
        error = ground.misfit(model, there)
        if error is not None:
            row, column = np.nonzero((error == minimum_filter(error, 5)) & np.isfinite(error))
            for j in np.argsort(error[row, column])[:KEPT]:
                found.append((error[row[j], column[j]], ground.west + column[j] * ground.cell - corner[0],
                              ground.south + row[j] * ground.cell - corner[1], heading))
        on_progress(0.6 * (i + 1) / len(headings))
    places = []
    for place in sorted(found):
        if not any(_same(place[1:], other[1:], 6, 12) for other in places):
            places.append(place)
        if len(places) == KEPT:
            break
    return places


def _same(one, other, metres, degrees):
    return (np.hypot(one[0] - other[0], one[1] - other[1]) < metres and
            abs((one[2] - other[2] + 180) % 360 - 180) <= degrees)


def _fit(points, sampler, rotation, shift, lean=True, steps=45):
    """Refines a place, ignoring ground that changed. Returns rotation, shift and error."""
    limits = np.array([2, 2, np.inf, 0.05, 0.05, 0.05])
    use = slice(0, 6 if lean else 4)
    hold = np.array([1e-3, 1e-3, 1e-3, 1e-3, 30, 30]) * len(points) / 1000  # a lean needs evidence
    for step in range(steps):
        x, y, z = (points @ rotation.T).T
        east, north, up = x + shift[0], y + shift[1], z + shift[2]
        apart = up - sampler.heights_at(east, north)
        slope_east = (sampler.heights_at(east + 1, north) - sampler.heights_at(east - 1, north)) / 2
        slope_north = (sampler.heights_at(east, north + 1) - sampler.heights_at(east, north - 1)) / 2
        # What a small shift east, north and up, a turn, and a lean each way do to the height difference.
        effect = np.column_stack([-slope_east, -slope_north, np.ones(len(x)), slope_east * y - slope_north * x,
                                  y + slope_north * z, -x - slope_east * z])
        known = np.isfinite(apart) & np.isfinite(effect).all(axis=1)
        if known.sum() < len(points) / 2:
            return rotation, shift, np.inf
        apart, effect = apart[known], effect[known][:, use]
        spread = 1.4826 * np.median(np.abs(apart - np.median(apart))) + 0.02
        looser = 3 if step < 12 else 1.5 if step < 24 else 1
        weights = np.clip(1 - (apart / (4.7 * looser * spread)) ** 2, 0, None) ** 2
        change = np.zeros(6)
        change[use] = -np.linalg.solve(effect.T @ (effect * weights[:, None]) + np.diag(hold[use]), effect.T @ (weights * apart))
        change = np.clip(change, -limits, limits)
        shift = shift + change[:3]
        turn, about_east, about_north = change[3:]
        u, _, v = np.linalg.svd(np.array([[1, -turn, about_north], [turn, 1, -about_east], [-about_north, about_east, 1]]) @ rotation)
        rotation = u @ v
        if step > 26 and np.abs(change[:2]).max() < 0.002:
            break
    east, north, up = (points @ rotation.T + shift).T
    apart = up - sampler.heights_at(east, north)
    apart = apart[np.isfinite(apart)]
    best = np.sort(np.abs(apart - np.median(apart)))[:int(0.6 * len(points))] if len(apart) else apart
    return rotation, shift, float(np.sqrt((best**2).mean())) if len(best) >= len(points) / 2 else np.inf


def _heading(rotation):
    return float(np.degrees(np.arctan2(rotation[1, 0], rotation[0, 0])) % 360)


def place(points, baseline: Surface, on_progress=lambda fraction: None) -> Placed:
    """Find where points, an (n, 3) array in metres with the third axis up, belong on the baseline.

    Raises AlignmentError when no place fits, or when another place fits nearly as well.
    """
    points = np.asarray(points, float)
    if baseline.heights.size * baseline.cell_size**2 > MAX_CELLS * SEARCH_CELL_M**2:
        raise AlignmentError("The baseline is too large to look for the scan on. Use 16 square kilometres or less around the place.")
    ground = _Ground(baseline)
    middle = points.mean(axis=0)
    heights, there, corner = _grid(points - middle, POINT_M)
    row, column = np.nonzero(there)
    thin = np.column_stack([corner[0] + (column + 0.5) * POINT_M, corner[1] + (row + 0.5) * POINT_M, heights[there]])

    fits = []
    places = _search(thin, ground, on_progress)
    if len(thin) > MOST_POINTS:
        thin = thin[np.random.default_rng(1).choice(len(thin), MOST_POINTS, replace=False)]
    for i, (_, east, north, heading) in enumerate(places):
        rotation = _turn(heading)
        x, y, z = (thin @ rotation.T).T
        apart = ground.sampler.heights_at(x + east, y + north) - z
        if np.isfinite(apart).any():
            fits.append(_fit(thin, ground.sampler, rotation, np.array([east, north, np.nanmedian(apart)])))
        on_progress(0.6 + 0.4 * (i + 1) / len(places))
    fits = sorted((fit for fit in fits if np.isfinite(fit[2])), key=lambda fit: fit[2])
    if not fits:
        raise AlignmentError("The scan does not fit anywhere on this baseline.")
    rotation, shift, rms = fits[0]
    best = (*shift[:2], _heading(rotation))
    others = [error for turned, moved, error in fits[1:] if not _same((*moved[:2], _heading(turned)), best, SAME_PLACE_M, SAME_HEADING_DEG)]
    unique = float(others[0] / rms) if others else np.inf
    if rms > MAX_RMS_M:
        raise AlignmentError("The scan does not fit anywhere on this baseline. It may be from another place, or the ground may have "
                             "changed too much. If it is a model from photos, it may also have the wrong size.")
    if unique < MIN_UNIQUE:
        raise AlignmentError("The scan fits almost equally well in more than one place, so its shape alone does not say where "
                             "it belongs. A larger scan, with more slopes and bumps, has a better chance.")
    lean = float(np.degrees(np.arccos(np.clip(rotation[2, 2], -1, 1))))
    if lean <= UPRIGHT_DEG:
        rotation, shift, rms = _fit(thin, ground.sampler, _turn(_heading(rotation)), shift, lean=False)
        if not np.isfinite(rms):
            raise AlignmentError("The scan does not fit anywhere on this baseline.")
    return Placed(middle, rotation, shift, lean, rms, unique)
