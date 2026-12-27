"""Find the shift and turn that best place a scan on a baseline surface.

Ported from an earlier FluxAtlas script (see research/). The search is identical. The
refinement was changed twice:
- it runs from many starting points, because the original stopped at different places
- it caps large errors instead of ignoring the worst 40% of the scan, because ignoring
  them let a scan slide by metres while still looking good

Method: turn the scan into a coarse height grid, try every shift and turn in the
search range, then refine the best few on a finer grid and retry around the winner. Height is solved separately
at each trial as the median difference, so uniform sinking cannot be seen.
"""
from dataclasses import dataclass

import numpy as np
from scipy.ndimage import map_coordinates, minimum_filter
from scipy.optimize import minimize

from .geometry import Pose, Scan, Surface

SEARCH_M = 12.0
STEP_M = 0.5
YAW_LIMIT_DEG = 30.0
YAW_STEP_DEG = 3.0
COARSE_CELL_M, COARSE_MAX_CELLS = 0.4, 4000
FINE_CELL_M, FINE_MAX_CELLS = 0.2, 15000
EXTRA_STARTS = 47  # random starts near the best position found
EXTRA_REACH_M, EXTRA_REACH_DEG = 1.0, 5.0
SEARCH_SHARE = 0.5  # rough share of the time spent in the search, for the progress report
ERROR_CAP_M = 0.10
KEPT_FRACTION = 0.6  # the error uses the best-fitting 60% of cells; changed ground is ignored
MIN_COVERAGE = 0.5  # at least half of the scan must land on known baseline cells

SINKING_NOTE = (
    "Alignment moves the scan up or down to fit the baseline, so ground that sank or rose "
    "evenly across the whole scan will not show up."
)


class AlignmentError(Exception):
    """No alignment could be calculated. The message says why, in plain language."""


@dataclass(frozen=True)
class Fit:
    """The best fit found. This is NOT a pass: no accept/refuse rule has been applied."""

    pose: Pose
    rms_m: float  # over the best-fitting 60% of cells, so it understates the total misfit
    coverage: float  # fraction of scan cells that landed on known baseline cells
    at_search_limit: bool  # if true, the real answer may lie outside the search range
    distinct_minima: int  # separate positions that fit almost as well, including the best (max 8)
    runner_up: float  # error of the best clearly different position, divided by the best error
    depth: float  # typical error in the search divided by the best; near 1 means ambiguous
    height_reference: str  # height reference of the aligned scan, taken from the baseline
    note: str = SINKING_NOTE


class Sampler:
    """Reads a surface's heights between cell centres. Unknown next to a missing cell."""

    def __init__(self, surface: Surface):
        known = np.isfinite(surface.heights)
        self.surface = surface
        self.known = known.astype(np.float32)
        self.filled = np.where(known, surface.heights, 0).astype(np.float32)

    def heights_at(self, east, north):
        s = self.surface
        column = (east - s.west) / s.cell_size - 0.5
        row = (s.north - north) / s.cell_size - 0.5
        z = map_coordinates(self.filled, [row, column], order=1, mode="constant", cval=np.nan)
        known = map_coordinates(self.known, [row, column], order=1, mode="constant", cval=0.0)
        z[known < 0.999] = np.nan  # any missing neighbour makes the height unknown
        return z


def _scan_cells(points, cell_m, max_cells, seed):
    """Mean height per grid cell, dropping thinly covered cells. Returns east, north, up."""
    east, north, up = points.T
    west, top = np.floor(east.min()), np.ceil(north.max())
    columns = int(np.ceil((np.ceil(east.max()) - west) / cell_m))
    rows = int(np.ceil((top - np.floor(north.min())) / cell_m))
    column = ((east - west) / cell_m).astype(np.int64)
    row = ((top - north) / cell_m).astype(np.int64)
    inside = (column < columns) & (row < rows)
    flat = row[inside] * columns + column[inside]
    count = np.bincount(flat, minlength=rows * columns)
    total = np.bincount(flat, weights=up[inside], minlength=rows * columns)
    keep = np.flatnonzero(count >= max(2, 0.1 * np.median(count[count > 0])))
    if len(keep) == 0:
        raise AlignmentError("The scan has too few points to build a surface from.")
    if len(keep) > max_cells:
        keep = keep[np.random.RandomState(seed).choice(len(keep), max_cells, replace=False)]
    e = west + (keep % columns + 0.5) * cell_m
    n = top - (keep // columns + 0.5) * cell_m
    return e, n, (total[keep] / count[keep]).astype(np.float32)


def _differences(shift, cells, centre, sampler):
    """Scan minus baseline height where the baseline is known, and the known fraction."""
    d_east, d_north, yaw = shift
    (east, north, up), (ce, cn) = cells, centre
    c, s = np.cos(yaw), np.sin(yaw)
    e = ce + c * (east - ce) - s * (north - cn) + d_east
    n = cn + s * (east - ce) + c * (north - cn) + d_north
    difference = up - sampler.heights_at(e, n)
    known = np.isfinite(difference)
    return difference[known], float(known.mean())


def _misfit(shift, cells, centre, sampler):
    """RMS, median height difference and coverage at one trial (east, north, yaw in radians)."""
    difference, coverage = _differences(shift, cells, centre, sampler)
    if coverage < MIN_COVERAGE:
        return np.inf, np.nan, coverage
    median = np.median(difference)
    size = np.abs(difference - median)
    kept = int(KEPT_FRACTION * len(size))
    size = np.partition(size, kept)[:kept]
    return float(np.sqrt(np.mean(size**2))), float(median), coverage


def _capped_error(shift, cells, centre, sampler):
    """The score used to refine: like an RMS, but no cell counts for more than about 10 cm.

    Unlike _misfit it never ignores cells, so a scan cannot slide until its bad parts are hidden.
    """
    difference, coverage = _differences(shift, cells, centre, sampler)
    if coverage < MIN_COVERAGE:
        return 1e6  # not infinite: the optimiser cannot subtract infinities
    squared = ((difference - np.median(difference)) / ERROR_CAP_M) ** 2
    return float(ERROR_CAP_M * np.sqrt(np.mean(squared / (1 + squared))))


def _search(cells, centre, sampler, on_progress):
    shifts = np.arange(-SEARCH_M, SEARCH_M + 1e-9, STEP_M)
    yaws = np.radians(np.arange(-YAW_LIMIT_DEG, YAW_LIMIT_DEG + 1e-9, YAW_STEP_DEG))
    errors = np.full((len(yaws), len(shifts), len(shifts)), np.inf, dtype=np.float32)
    for i, yaw in enumerate(yaws):
        for j, dn in enumerate(shifts):
            for k, de in enumerate(shifts):
                errors[i, j, k] = _misfit((de, dn, yaw), cells, centre, sampler)[0]
        on_progress(SEARCH_SHARE * (i + 1) / len(yaws))
    return errors, shifts, yaws


def _distinct_minima(errors, shifts, yaws):
    """Local minima within 1.5x the best error and at least 2 m or 5 degrees apart."""
    finite = np.isfinite(errors)
    best = errors[finite].min()
    lowest_nearby = minimum_filter(np.where(finite, errors, 1e9), size=(3, 5, 5), mode="nearest")
    found = sorted(
        (float(errors[i, j, k]), float(shifts[k]), float(shifts[j]), float(yaws[i]))
        for i, j, k in np.argwhere((errors == lowest_nearby) & (errors < 1.5 * best) & finite)
    )
    distinct = []
    for a in found:
        if all(np.hypot(a[1] - b[1], a[2] - b[2]) > 2.0 or abs(a[3] - b[3]) > np.radians(5)
               for b in distinct):
            distinct.append(a)
    return distinct[:8]


def _refine(start, cells, centre, sampler):
    """Improve one position, starting again from each answer until the error stops falling."""
    def error(shift):
        return _capped_error(shift, cells, centre, sampler)

    first_steps = np.array([[0, 0, 0], [0.3, 0, 0], [0, 0.3, 0], [0, 0, np.radians(1)]])
    best, best_error = np.asarray(start, float), np.inf
    for _ in range(20):
        found = minimize(error, best, method="Nelder-Mead", options=dict(
            xatol=1e-4, fatol=1e-7, initial_simplex=best + first_steps)).x
        found_error = error(found)
        if not found_error < best_error - 1e-6:
            break
        best, best_error = found, found_error
    return best_error, best


def align(scan: Scan, baseline: Surface, on_progress=lambda fraction: None) -> Fit:
    """Fit the scan to the baseline. Raises AlignmentError when no fit can be calculated.

    on_progress is called with the finished fraction, from 0 to 1.
    The result still has to be checked before anyone relies on it: see check.py.
    """
    return _align(scan, baseline, on_progress)[0]


def _distinct(refined):
    """The best of each group of similar positions (1 m, 5 degrees), best first."""
    kept = []
    for error, position in sorted(refined, key=lambda r: r[0]):
        if all(np.hypot(*(position - other)[:2]) > 1.0 or abs(position[2] - other[2]) > np.radians(5)
               for _, other in kept):
            kept.append((error, position))
    return kept


def _align(scan, baseline, on_progress):
    """Returns the fit, and every distinct position found as (error, (east, north, yaw))."""
    if scan.frame != baseline.frame:
        raise AlignmentError(
            "The scan and the baseline use different coordinate systems or origins "
            f"({scan.frame} and {baseline.frame}). Convert one of them first."
        )
    points = scan.points
    centre = float(points[:, 0].mean()), float(points[:, 1].mean())
    sampler = Sampler(baseline)

    coarse = _scan_cells(points, COARSE_CELL_M, COARSE_MAX_CELLS, seed=0)
    errors, shifts, yaws = _search(coarse, centre, sampler, on_progress)
    finite = errors[np.isfinite(errors)]
    if len(finite) == 0:
        raise AlignmentError("Less than half of the scan lies on the baseline at any tested position.")
    starts = _distinct_minima(errors, shifts, yaws)
    if not starts:
        raise AlignmentError("No position fits better than its neighbours. The ground may be flat.")

    fine = _scan_cells(points, FINE_CELL_M, FINE_MAX_CELLS, seed=1)
    refined = [_refine(start[1:], fine, centre, sampler) for start in starts[:5]]
    winner = min(refined, key=lambda r: r[0])[1]
    random = np.random.RandomState(2)  # fixed, so the same files always give the same answer
    for i in range(EXTRA_STARTS):
        nearby = random.uniform(-1, 1, 3) * [EXTRA_REACH_M, EXTRA_REACH_M, np.radians(EXTRA_REACH_DEG)]
        refined.append(_refine(winner + nearby, fine, centre, sampler))
        on_progress(SEARCH_SHARE + (1 - SEARCH_SHARE) * (i + 1) / EXTRA_STARTS)
    distinct = _distinct(refined)
    d_east, d_north, yaw = distinct[0][1]
    rms, median, coverage = _misfit((d_east, d_north, yaw), fine, centre, sampler)
    if not np.isfinite(rms):
        raise AlignmentError("Less than half of the scan lies on the baseline at the best position.")

    yaw_deg = float(np.degrees(yaw))
    fit = Fit(
        pose=Pose(float(d_east), float(d_north), -median, yaw_deg, *centre),
        rms_m=rms,
        coverage=coverage,
        at_search_limit=bool(
            max(abs(d_east), abs(d_north)) > SEARCH_M - STEP_M
            or abs(yaw_deg) > YAW_LIMIT_DEG - YAW_STEP_DEG
        ),
        distinct_minima=len(starts),
        runner_up=distinct[1][0] / distinct[0][0] if len(distinct) > 1 and distinct[0][0] > 0 else np.inf,
        depth=float(np.median(finite) / finite.min()),
        height_reference=baseline.height_reference,
    )
    return fit, distinct
