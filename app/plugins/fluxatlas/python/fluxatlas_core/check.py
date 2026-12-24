"""Align a scan, then decide whether the result may be used, and say why not in plain language.

The limits are PROVISIONAL. The first two came from one site. The others only add refusals:
they catch scans that fit well in several places. See docs/pass-fail.md.
"""
from dataclasses import dataclass, replace

import numpy as np

from .align import (
    FINE_CELL_M, FINE_MAX_CELLS, KEPT_FRACTION, AlignmentError, Fit, _align, _misfit, _refine, Sampler, _scan_cells,
)
from .geometry import Pose, Scan, Surface, inside

MAX_RMS_M = 0.08  # the original rule, together with "not at the search limit"
MAX_UNCERTAINTY_M = 1.0
MIN_RUNNER_UP = 1.2
MIN_DEPTH = 3.0
MIN_STABLE_M2 = 25.0
MIN_SCAN_OVERLAP = 0.75  # only when the baseline is itself a phone scan

PATCH_M, REDRAWS = 4.0, 24
PARTS = 8
BLOCK_M = 2.0
ALIGN_SHARE = 0.65  # rough share of the time, for the progress report


@dataclass(frozen=True)
class CheckedFit:
    fit: Fit
    reasons: tuple[str, ...]  # why it was refused; empty when it passed
    held_out_rms_m: float  # error on ground left out of the fit, best 60% of cells
    position_uncertainty_m: float  # expected sideways error at the scan's edge, one standard deviation
    stable_m2: float  # area the fit relied on
    overlap: float  # shared area as a fraction of the smaller of scan and baseline
    relative_only: bool  # the baseline was a phone scan, so its own position errors remain
    redrawn_poses: tuple[Pose, ...]  # fits to randomly redrawn patches of ground, for measure.py
    block_noise_m: float  # typical height error of a 2 m square of stable ground after alignment

    @property
    def passed(self) -> bool:
        return not self.reasons


def _leave_out(cells, baseline, fit, positions, on_progress):
    """Fit again with each eighth of the ground left out.

    Returns the error on the ground left out, and how unsettled the position is, in metres.
    """
    sampler = Sampler(baseline)
    centre = fit.pose.centre_east, fit.pose.centre_north
    east, north, up = cells
    part = (np.floor(east / BLOCK_M) + 3 * np.floor(north / BLOCK_M)).astype(np.int64) % PARTS
    points = np.column_stack(cells).astype(float)
    edge = points[[pick(axis) for axis in (east, north, east + north, east - north)
                   for pick in (np.argmin, np.argmax)]]
    left_out, moves = [], []
    for i in range(PARTS):
        out = part == i
        if out.any() and not out.all():
            rest = tuple(axis[~out] for axis in cells)
            _, best = min((_refine(p, rest, centre, sampler) for _, p in positions[:6]),
                          key=lambda r: r[0])
            _, median, _ = _misfit(best, rest, centre, sampler)
            pose = Pose(float(best[0]), float(best[1]), -median, float(np.degrees(best[2])), *centre)
            placed = pose.apply(points[out])
            left_out.append(placed[:, 2] - sampler.heights_at(placed[:, 0], placed[:, 1]))
            moves.append(np.linalg.norm((pose.apply(edge) - fit.pose.apply(edge))[:, :2], axis=1))
        on_progress((i + 1) / PARTS)
    size = np.abs(np.concatenate(left_out))
    size = np.sort(size[np.isfinite(size)])
    size = size[:max(1, int(KEPT_FRACTION * len(size)))]
    # Jackknife: the fits share most of their ground, so their spread understates the error.
    spread = np.sqrt((PARTS - 1) / PARTS * np.sum(np.square(moves), axis=0)).max()
    held_out = float(np.sqrt(np.mean(size**2))) if len(size) else np.inf
    return held_out, float(spread)


def redraw(cells, baseline, pose):
    """Positions fitted to random selections of 4 m patches of the stable ground (a bootstrap).

    How much they differ shows how far off the position may be. Whole patches are drawn because
    height errors a metre or two apart are usually alike. The leave-out fits above are too
    erratic for this: in trials they often gave half the real error.
    """
    sampler = Sampler(baseline)
    centre = pose.centre_east, pose.centre_north
    # Only ground that the baseline also has. Otherwise a draw can hold too little of it to be fitted.
    placed = pose.apply(np.column_stack(cells).astype(float))
    shared = np.isfinite(sampler.heights_at(placed[:, 0], placed[:, 1]))
    cells = tuple(axis[shared] for axis in cells)
    start = np.array([pose.d_east, pose.d_north, np.radians(pose.yaw_deg)])
    poses = []
    for seed in range(REDRAWS):
        rng = np.random.default_rng(seed)
        shift = rng.uniform(0, PATCH_M, 2)  # so patch borders fall in different places each time
        column, row = (np.floor((axis + s) / PATCH_M).astype(np.int64) for axis, s in zip(cells, shift))
        _, patch = np.unique(row * 1_000_000 + column, return_inverse=True)
        patches = patch.max() + 1
        times = np.bincount(rng.integers(0, patches, patches), minlength=patches)
        drawn = tuple(np.repeat(axis, times[patch]) for axis in cells)
        _, best = _refine(start, drawn, centre, sampler)
        _, median, _ = _misfit(best, drawn, centre, sampler)
        poses.append(Pose(float(best[0]), float(best[1]), -median, float(np.degrees(best[2])), *centre))
    return tuple(poses)


def block_noise(cells, baseline, pose):
    """Robust spread of the mean height difference over 2 m squares that are at least half full."""
    placed = pose.apply(np.column_stack(cells).astype(float))
    difference = placed[:, 2] - Sampler(baseline).heights_at(placed[:, 0], placed[:, 1])
    known = np.isfinite(difference)
    column, row = np.floor(placed[known, :2] / BLOCK_M).astype(np.int64).T
    _, block, count = np.unique(row * 1_000_000 + column, return_inverse=True, return_counts=True)
    mean = np.bincount(block, weights=difference[known]) / count
    mean = mean[count >= (BLOCK_M / FINE_CELL_M) ** 2 / 2]
    if len(mean) < 4:
        mean = difference[known]  # too few squares: use single cells, which overstates the noise
    return float(1.4826 * np.median(np.abs(mean - np.median(mean))))


def align_and_check(scan: Scan, baseline: Surface, stable=None, baseline_is_scan=False,
                    on_progress=lambda fraction: None) -> CheckedFit:
    """Fit the scan on stable ground only, check the fit, and list every reason to refuse it.

    stable is a list of polygons, each a list of (east, north) corners in the coordinates of the
    scan as it was uploaded, before alignment. None means all of the scan is stable.
    Raises AlignmentError when no fit can be calculated at all.
    """
    whole = _scan_cells(scan.points, FINE_CELL_M, FINE_MAX_CELLS, seed=1)
    ground = scan
    if stable is not None:
        chosen = inside(stable, scan.points[:, 0], scan.points[:, 1])
        try:
            ground = replace(scan, points=scan.points[chosen])
        except ValueError as error:  # nothing marked, or a sliver under 1 m
            raise AlignmentError(_too_little_ground(0)) from error
    all_cells = _scan_cells(ground.points, FINE_CELL_M, 10**9, seed=1)
    stable_m2 = len(all_cells[0]) * FINE_CELL_M**2
    if stable_m2 < MIN_STABLE_M2:
        raise AlignmentError(_too_little_ground(stable_m2))

    fit, positions = _align(ground, baseline, lambda f: on_progress(ALIGN_SHARE * f))
    cells = _scan_cells(ground.points, FINE_CELL_M, FINE_MAX_CELLS, seed=1)
    held_out, uncertainty = _leave_out(
        cells, baseline, fit, positions, lambda f: on_progress(ALIGN_SHARE + (1 - ALIGN_SHARE) * f))
    placed = fit.pose.apply(np.column_stack(whole).astype(float))
    on_baseline = np.isfinite(Sampler(baseline).heights_at(placed[:, 0], placed[:, 1])).mean()
    scan_m2 = len(_scan_cells(scan.points, FINE_CELL_M, 10**9, seed=1)[0]) * FINE_CELL_M**2
    baseline_m2 = np.isfinite(baseline.heights).sum() * baseline.cell_size**2
    # Of the smaller one, so it does not matter which scan came first.
    overlap = float(min(1.0, on_baseline * scan_m2 / min(scan_m2, baseline_m2)))

    reasons = []
    if fit.at_search_limit:
        reasons.append("The best position is at the edge of the search area (12 m and 30° from where "
                       "the phone placed the scan), so the true position may be outside it.")
    if fit.rms_m > MAX_RMS_M:
        reasons.append(f"The scan and the baseline differ by {_cm(fit.rms_m)} on the ground that fits "
                       f"best. The limit is {_cm(MAX_RMS_M)}. The ground may have changed since the "
                       "baseline was made, or the baseline may be too coarse.")
    elif held_out > MAX_RMS_M:
        reasons.append(f"The fit does not hold on ground that was left out of it: the difference there "
                       f"is {_cm(held_out)}, and the limit is {_cm(MAX_RMS_M)}.")
    if fit.depth < MIN_DEPTH:
        reasons.append("The ground is too flat or featureless to fix the scan's position. Mark stable "
                       "ground that includes slopes, banks or bumps.")
    elif fit.runner_up < MIN_RUNNER_UP:
        reasons.append("The scan fits almost equally well in more than one place.")
    if uncertainty > MAX_UNCERTAINTY_M:
        reasons.append(f"The position is not settled: leaving out part of the ground moves the scan's "
                       f"edge by about {uncertainty:.1f} m. The limit is {MAX_UNCERTAINTY_M:.0f} m. "
                       "Mark more stable ground, with slopes facing different ways.")
    if baseline_is_scan and overlap < MIN_SCAN_OVERLAP:
        reasons.append(f"This scan and the first scan share only {overlap:.0%} of the smaller one's area. "
                       f"At least {MIN_SCAN_OVERLAP:.0%} is needed.")
    return CheckedFit(fit, tuple(reasons), held_out, uncertainty, stable_m2, overlap, baseline_is_scan,
                      redraw(cells, baseline, fit.pose), block_noise(cells, baseline, fit.pose))


def _cm(metres):
    return f"{100 * metres:.0f} cm" if metres < 1 else f"{metres:.1f} m"


def _too_little_ground(area):
    return (f"Only {area:.0f} m² of the scan is marked as stable ground. "
            f"At least {MIN_STABLE_M2:.0f} m² is needed.")
