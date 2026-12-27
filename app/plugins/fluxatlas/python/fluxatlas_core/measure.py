"""Measure change between a baseline and a scan that passed the check.

Every measurement is repeated with the 24 positions fitted to redrawn ground (see check.redraw).
How much the answer moves is its uncertainty from alignment.

Start with `prepare`. It reduces the scan to 5 cm cells (larger for a sparse scan) and crops the baseline, both rounded to
1 mm. Those two surfaces are what a project file stores, so a reopened project gives the same numbers.

Areas and lines are in the baseline's local coordinates: where things are after alignment.
Uncertainties are 95% ranges: the true value should lie within them 19 times out of 20.
"""
from dataclasses import dataclass, replace

import numpy as np

from .align import FINE_CELL_M, AlignmentError, Sampler, _scan_cells
from .check import PATCH_M, CheckedFit
from .geometry import Scan, Surface, inside, points_of, surface_from_scan
from .surveys import CheckedSurveys, Retreat, face_retreat

# Standard errors are multiplied by this to give the 95% range. In theory it would be 2.07, but
# in random trials (core/tests/trials.py, seeds 0-59) some kinds of baseline needed about 2.6.
RANGE_95 = 2.6
STEEP_DEG = 45.0
MOST_CELLS, KEPT_MARGIN_M = 20_000_000, 5.0
EDGE_DROP_M, EDGE_WITHIN_M = 0.3, 1.0


@dataclass(frozen=True)
class Volume:
    net_m3: float  # negative means ground was lost
    range_m3: float  # 95%: net_m3 plus or minus this
    area_m2: float  # area that was measured
    covered: float  # measured share of the outlined area; the rest is NOT in the volume
    steep: float  # share of the measured area steeper than 45 degrees, where volume is less certain


@dataclass(frozen=True)
class Section:
    distance_m: np.ndarray
    before_m: np.ndarray  # heights; NaN where unknown
    after_m: np.ndarray


def _require_pass(checked):
    if not checked.passed:
        raise AlignmentError("This scan was refused, so change cannot be measured from it.")
    if not np.isfinite([(p.d_east, p.d_north, p.d_up, p.yaw_deg) for p in checked.redrawn_poses]).all():
        raise AlignmentError("It is not possible to say how certain a result would be, so none is shown. "
                             "Align the scan again.")


def prepare(scan: Scan, baseline: Surface, checked: CheckedFit) -> tuple[Surface, Surface]:
    """The scan as cells of 5 cm or more, before alignment, and the part of the baseline around it."""
    _require_pass(checked)
    cell = surface_from_scan(scan).cell_size / 2  # 5 cm, or more for a sparse scan
    while np.prod(np.ptp(scan.points[:, :2], axis=0) + 2) / cell**2 > MOST_CELLS:
        cell *= 2
    kept = surface_from_scan(scan, cell, least=1)
    placed = checked.fit.pose.apply(points_of(kept))[:, :2]
    low, high = placed.min(axis=0) - KEPT_MARGIN_M, placed.max(axis=0) + KEPT_MARGIN_M
    size, (rows, columns) = baseline.cell_size, baseline.heights.shape
    left = int(np.clip((low[0] - baseline.west) // size, 0, columns - 1))
    right = int(np.clip((high[0] - baseline.west) // size + 1, left + 1, columns))
    top = int(np.clip((baseline.north - high[1]) // size, 0, rows - 1))
    bottom = int(np.clip((baseline.north - low[1]) // size + 1, top + 1, rows))
    around = Surface(baseline.heights[top:bottom, left:right], baseline.west + left * size,
                     baseline.north - top * size, size, baseline.frame, baseline.height_reference)
    return in_millimetres(kept), in_millimetres(around)


def in_millimetres(surface: Surface) -> Surface:
    """Heights rounded to 1 mm, which is what a project file keeps."""
    return replace(surface, heights=np.round(surface.heights.astype(float), 3).astype(np.float32))


def _standard_error(value, repeats):
    return float(np.sqrt(np.mean((np.asarray(repeats) - value) ** 2)))


def _joined_cells(surface: Surface, times: int) -> Surface:
    """The mean of each block of times by times cells. Known where any of them is."""
    rows, columns = (-(-size // times) for size in surface.heights.shape)
    row, column = np.nonzero(np.isfinite(surface.heights))
    block = (row // times) * columns + column // times
    count = np.bincount(block, minlength=rows * columns)
    total = np.bincount(block, weights=surface.heights[row, column].astype(float), minlength=rows * columns)
    heights = np.where(count > 0, total / np.maximum(count, 1), np.nan).astype(np.float32)
    return replace(surface, heights=heights.reshape(rows, columns), cell_size=times * surface.cell_size)


class _Later:
    """The aligned scan as a surface, readable in baseline coordinates under any position."""

    def __init__(self, scan: Surface, baseline: Surface, checked: CheckedFit):
        if isinstance(checked, CheckedSurveys):  # both dates are already equally smooth
            self.sampler = Sampler(scan)
            return
        # About the same cell size as the baseline, so that both dates are equally smooth, and at least two cells of the scan,
        # so that a few empty ones leave no holes. Always whole cells of the scan: sharing them out would shift the ground.
        times = max(2, int(np.ceil(baseline.cell_size / scan.cell_size - 1e-6)))
        self.sampler = Sampler(_joined_cells(scan, times))

    def heights_at(self, east, north, pose):
        m = pose.matrix()
        back = (np.column_stack([np.ravel(east), np.ravel(north)]) - m[:2, 3]) @ m[:2, :2]
        return (self.sampler.heights_at(back[:, 0], back[:, 1]) + pose.d_up).reshape(np.shape(east))


def change_map(scan: Surface, baseline: Surface, checked: CheckedFit) -> Surface:
    """Height change (scan minus baseline) on the baseline's grid. NaN where either is unknown."""
    _require_pass(checked)
    rows, columns = baseline.heights.shape
    east = baseline.west + (np.arange(columns) + 0.5) * baseline.cell_size
    north = baseline.north - (np.arange(rows) + 0.5) * baseline.cell_size
    after = _Later(scan, baseline, checked).heights_at(*np.meshgrid(east, north), checked.fit.pose)
    change = (after - baseline.heights).astype(np.float32)
    if not np.isfinite(change).any():
        raise AlignmentError("The scan and the baseline share no ground to compare.")
    return Surface(change, baseline.west, baseline.north, baseline.cell_size, baseline.frame,
                   "change in metres")


def volume_change(scan: Surface, baseline: Surface, checked: CheckedFit, area) -> Volume:
    """Net volume change inside an outlined area, a list of (east, north) corners."""
    _require_pass(checked)
    size, cells = scan.cell_size, points_of(scan)
    if 2 * size <= FINE_CELL_M:  # average finer cells first, so that a few empty ones leave no gaps
        size = FINE_CELL_M
        cells = np.column_stack(_scan_cells(cells, size, 10**9, seed=1)).astype(float)
    sampler, cell_m2 = Sampler(baseline), size**2

    def measure(pose):
        placed = pose.apply(cells)
        placed = placed[inside([area], placed[:, 0], placed[:, 1])]
        difference = placed[:, 2] - sampler.heights_at(placed[:, 0], placed[:, 1])
        known = np.isfinite(difference)
        return difference[known].sum() * cell_m2, placed[known]

    net, placed = measure(checked.fit.pose)
    if len(placed) < 25:
        raise AlignmentError("The outlined area has too little ground covered by both dates.")
    from_alignment = _standard_error(net, [measure(pose)[0] for pose in checked.redrawn_poses])
    measured_m2 = len(placed) * cell_m2
    # Noise is measured on 2 m squares, but taken to be shared across each 4 m patch.
    from_noise = checked.block_noise_m * measured_m2 / np.sqrt(max(1.0, measured_m2 / PATCH_M**2))

    e, n = np.asarray(area, float).T
    outlined_m2 = abs(np.dot(e, np.roll(n, 1)) - np.dot(n, np.roll(e, 1))) / 2
    step = max(baseline.cell_size, FINE_CELL_M)
    slope = np.hypot(
        sampler.heights_at(placed[:, 0] + step, placed[:, 1]) - sampler.heights_at(placed[:, 0] - step, placed[:, 1]),
        sampler.heights_at(placed[:, 0], placed[:, 1] + step) - sampler.heights_at(placed[:, 0], placed[:, 1] - step),
    ) / (2 * step)
    return Volume(
        net_m3=float(net),
        range_m3=float(RANGE_95 * np.hypot(from_alignment, from_noise)),
        area_m2=float(measured_m2),
        covered=float(min(1.0, measured_m2 / outlined_m2)),
        steep=float(np.mean(slope[np.isfinite(slope)] > np.tan(np.radians(STEEP_DEG)))) if np.isfinite(slope).any() else 0.0,
    )


def cross_section(scan: Surface, baseline: Surface, checked: CheckedFit, start, end, step_m=0.1) -> Section:
    """Heights on both dates along a straight line."""
    _require_pass(checked)
    distance, east, north = _line(start, end, step_m)
    return Section(distance, Sampler(baseline).heights_at(east, north),
                   _Later(scan, baseline, checked).heights_at(east, north, checked.fit.pose))


def _line(start, end, step_m):
    start, end = np.asarray(start, float), np.asarray(end, float)
    length = float(np.hypot(*(end - start)))
    if length < 2 * EDGE_WITHIN_M:
        raise AlignmentError(f"The line must be at least {2 * EDGE_WITHIN_M:.0f} m long.")
    distance = np.arange(0, length, step_m)
    east, north = (start + np.outer(distance / length, end - start)).T
    return distance, east, north


def _top_edge(heights, step_m):
    """Distance to the top edge on each profile (one per row), from the landward end.

    The edge is where the ground first drops 0.3 m within 1 m. NaN when it is not found, or
    when the ground before it is not known all the way.
    """
    ahead = int(round(EDGE_WITHIN_M / step_m))
    drop = heights[:, :-ahead] - heights[:, ahead:]
    edges = np.full(len(heights), np.nan)
    for i, row in enumerate(drop):
        past = np.flatnonzero(~(row < EDGE_DROP_M))  # also stops at unknown ground
        if len(past) and past[0] > 0 and np.isfinite(row[past[0]]):
            k = past[0]
            part = (EDGE_DROP_M - row[k - 1]) / (row[k] - row[k - 1])
            edges[i] = (k - 1 + part) * step_m + EDGE_WITHIN_M
    return edges


def edge_retreat(scan: Surface, baseline: Surface, checked: CheckedFit, start, end, width_m=10.0,
                 spacing_m=0.5) -> Retreat:
    """How far the top edge of a bank moved, measured on parallel profiles.

    The line runs from firm ground (start) out over the edge (end). Profiles are spread over
    width_m, centred on it.
    """
    if isinstance(checked, CheckedSurveys):
        _require_pass(checked)
        return face_retreat(scan, baseline, checked, start, end, width_m)
    edges = EdgeProfiles(scan, baseline, checked, start, end, width_m, spacing_m)
    return edges.average(edges.found)


class EdgeProfiles:
    """How far the top edge moved on each parallel profile. Several dates can then be averaged over the same profiles."""

    def __init__(self, scan: Surface, baseline: Surface, checked: CheckedFit, start, end, width_m=10.0, spacing_m=0.5):
        _require_pass(checked)
        step_m = 0.05
        _, east, north = _line(start, end, step_m)
        along = np.subtract(end, start) / np.hypot(*np.subtract(end, start))
        across = np.array([-along[1], along[0]])
        count = max(1, int(width_m / spacing_m) + 1)
        offsets = (np.arange(count) - (count - 1) / 2) * spacing_m
        east, north = east + offsets[:, None] * across[0], north + offsets[:, None] * across[1]

        before = _top_edge(Sampler(baseline).heights_at(east.ravel(), north.ravel()).reshape(east.shape), step_m)
        later = _Later(scan, baseline, checked)
        self.retreat = before - _top_edge(later.heights_at(east, north, checked.fit.pose), step_m)
        self.found = np.isfinite(self.retreat)
        if self.found.sum() < 3:
            raise AlignmentError(
                "The top edge was not found on both dates. Start the line on firm, scanned ground, cross "
                f"the edge, and check that the ground drops at least {EDGE_DROP_M} m within {EDGE_WITHIN_M:.0f} m.")
        self.repeats = [before - _top_edge(later.heights_at(east, north, pose), step_m) for pose in checked.redrawn_poses]
        self.spacing_m, self.baseline_cell_m, self.cell_m = spacing_m, baseline.cell_size, max(baseline.cell_size, later.sampler.surface.cell_size)

    def average(self, used) -> Retreat:
        """used: which profiles count."""
        mean = float(self.retreat[used].mean())
        repeats = [np.nanmean(again[used]) if np.isfinite(again[used]).any() else np.nan for again in self.repeats]
        if not np.isfinite(repeats).all():
            raise AlignmentError("The top edge is not clear enough to measure reliably.")
        # Each edge is only located to about a cell. Profiles closer than a cell share that error.
        independent = max(1.0, used.sum() * min(1.0, self.spacing_m / max(self.baseline_cell_m, self.spacing_m)))
        from_cells = self.cell_m / np.sqrt(6) / np.sqrt(independent)
        return Retreat(
            mean_m=mean, range_m=float(RANGE_95 * np.hypot(_standard_error(mean, repeats), from_cells)),
            least_m=float(self.retreat[used].min()), most_m=float(self.retreat[used].max()),
            profiles=int(used.sum()), missed=int((~used).sum()),
        )
