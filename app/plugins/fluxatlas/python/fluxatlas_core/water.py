"""Finds open water that both of two public surveys show, so that its change is not drawn.

A laser sees little of a water surface: waves, the tide and guesses by the agency's software give it heights that mean nothing.
Water is told from land by three things that must all hold:

1. It is large, nearly level over tens of metres, and does not tilt.
2. The ground around it is higher. A field that is as flat usually has lower ground on one side.
3. Its small relief is not the same on both dates. Furrows and ditches are still there years later, and waves are not.

Only water in BOTH surveys counts. Where a bank fell into the sea the later survey shows water, and that is change to be seen.
This decides what is drawn and nothing else: no measurement uses it. The limits are PROVISIONAL. docs/two-surveys.md says how
they were chosen, and what is missed.
"""
import numpy as np
from scipy.ndimage import binary_dilation, binary_erosion, distance_transform_edt, gaussian_filter, label, zoom

from .geometry import Surface

CELL_M = 2.0
WIDE_M, LEVEL_SLOPE = 8.0, 0.01  # smoothed this much, water is flatter than this
SHORE_M, REACH_M = 3.0, 20.0  # beside a bank the wide smoothing stops short, so water is followed this far with finer heights
LEAST_M2 = 5000.0
ABOVE_M, BELOW_M = 0.3, 0.6  # waves, swell and the seams between flight lines, around the usual level
MIN_LEVEL, MIN_HIGHER = 0.55, 0.95  # shares of the water that is level, and of its surroundings that are higher
MAX_TILT = 0.0025  # over all of it. Real water had 0.0017 at most, and a gentle beach falls 0.004 or more
SPECK_M2 = 500.0
MOST_PLACES = 12
RELIEF_M = 2.0, 10.0  # relief between these widths is compared
SQUARE = 16  # cells
MAX_ALIKE = 0.6  # open water had 0.49 at most, and flat fields 0.78 at least


def _coarse(heights, step):
    rows, columns = (n // step * step for n in heights.shape)
    blocks = heights[:rows, :columns].astype(float).reshape(rows // step, step, columns // step, step)
    known = np.isfinite(blocks)
    count = known.sum((1, 3))
    return np.where(count >= step * step / 2, np.where(known, blocks, 0).sum((1, 3)) / np.maximum(count, 1), np.nan)


def _smooth(heights, cells):
    known = np.isfinite(heights)
    share = gaussian_filter(known.astype(float), cells, truncate=3)
    return np.where(known, gaussian_filter(np.where(known, heights, 0.0), cells, truncate=3) / np.maximum(share, 1e-9), np.nan)


def _sizes(ids):
    sizes = np.bincount(ids.ravel())
    sizes[0] = 0
    return sizes


def _usual(heights):
    """The most common height, to 5 cm."""
    edges = np.arange(heights.min() - 0.1, heights.max() + 0.2, 0.05)
    return edges[np.convolve(np.histogram(heights, edges)[0], np.ones(5), "same").argmax()] + 0.025


def _tilt(heights, where, cell):
    """The slope of the plane through these heights, as rise over run."""
    down, right = np.nonzero(where & np.isfinite(heights))
    ways = np.column_stack([down - down.mean(), right - right.mean()]) * cell
    return float(np.hypot(*np.linalg.lstsq(ways, heights[down, right] - heights[down, right].mean(), rcond=None)[0]))


def _basins(heights, cell):
    """Large level places in one survey with higher ground all around."""
    wide, fine = (_smooth(heights, width / cell) for width in (WIDE_M, SHORE_M))
    known = np.isfinite(wide)
    level = np.hypot(*np.gradient(wide, cell)) < LEVEL_SLOPE
    found, left = np.zeros(wide.shape, bool), level.copy()
    for _ in range(MOST_PLACES):
        ids, _ = label(left)
        sizes = _sizes(ids)
        if sizes.max() * cell**2 < LEAST_M2:
            break
        here = ids == sizes.argmax()
        usual = _usual(wide[here])
        near, _ = label(known & (wide < usual + ABOVE_M) & (wide > usual - BELOW_M))
        body = near == np.bincount(near[here & (near > 0)]).argmax()
        body = binary_dilation(body, iterations=round(REACH_M / cell), mask=body | (known & (fine < usual + ABOVE_M) & (fine > usual - BELOW_M)))
        holes, _ = label(~body)
        body |= (_sizes(holes) * cell**2 < SPECK_M2)[holes] & (holes > 0) & known
        around = binary_dilation(body, iterations=5) & ~binary_dilation(body) & known
        higher = (fine[around] > usual).mean() if around.any() else 1.0
        if body.sum() * cell**2 >= LEAST_M2 and higher >= MIN_HIGHER and level[body].mean() >= MIN_LEVEL \
                and _tilt(wide, body, cell) < MAX_TILT:
            found |= body
        left &= ~body & ~(here & (abs(wide - usual) < ABOVE_M))
    return found


def _alike(before, after, where, cell):
    """How much of the small relief there is the same on both dates: 1 is all of it, 0 none. The middle value of many squares."""
    first, later = (_smooth(h, RELIEF_M[0] / cell) - _smooth(h, RELIEF_M[1] / cell) for h in (before, after))
    inside = binary_erosion(where, iterations=4) & np.isfinite(first + later)
    found = []
    for top in range(0, inside.shape[0] - SQUARE + 1, SQUARE):
        for left in range(0, inside.shape[1] - SQUARE + 1, SQUARE):
            square = np.s_[top:top + SQUARE, left:left + SQUARE]
            known = inside[square]
            if known.mean() < 0.7:
                continue
            a, b = (relief[square][known] - relief[square][known].mean() for relief in (first, later))
            size = np.sqrt((a @ a) * (b @ b))
            found.append(a @ b / size if size > 1e-6 * len(a) else 0.0)  # agencies often draw water perfectly flat
    return float(np.median(found)) if found else 1.0  # too small to tell, so it counts as land


def metres_into_water(earlier: Surface, change: Surface) -> np.ndarray:
    """For every cell of change, how far it lies from the edge of open water. 0 on land, and where that is not certain.

    earlier and change (from change_map) share one grid.
    """
    step = max(1, round(CELL_M / earlier.cell_size))
    cell = earlier.cell_size * step
    nothing = np.zeros(change.heights.shape, np.float32)
    if min(change.heights.shape) < 2 * step:
        return nothing
    before, after = (_coarse(heights, step) for heights in (earlier.heights, earlier.heights + change.heights))
    known = np.isfinite(before + after)
    ids, count = label(_basins(before, cell) & _basins(after, cell) & known)
    large = np.flatnonzero(_sizes(ids) * cell**2 >= LEAST_M2)
    water = np.isin(ids, [i for i in large if _alike(before, after, ids == i, cell) < MAX_ALIKE])
    if not water.any():
        return nothing
    land = known & ~water  # where the data ends is no shore
    far = distance_transform_edt(~land, sampling=cell) * water if land.any() else water * 1e6
    whole = zoom(np.minimum(far, 1000), step, order=1, grid_mode=True, mode="nearest")
    rows, columns = (min(a, b) for a, b in zip(whole.shape, nothing.shape))
    nothing[:rows, :columns] = whole[:rows, :columns]
    if rows < nothing.shape[0]:
        nothing[rows:] = nothing[rows - 1]
    if columns < nothing.shape[1]:
        nothing[:, columns:] = nothing[:, columns - 1:columns]
    return nothing
