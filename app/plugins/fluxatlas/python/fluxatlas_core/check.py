"""Align a scan, then decide whether the result may be used, and say why not in plain language.

The limits are PROVISIONAL. The first two came from one site. The others only add refusals:
they catch scans that fit well in several places. See docs/pass-fail.md.
"""
from dataclasses import dataclass, replace

import numpy as np
from scipy.ndimage import maximum_filter

from .align import (
    FINE_CELL_M, FINE_MAX_CELLS, KEPT_FRACTION, AlignmentError, Fit, _align, _misfit, _refine, Sampler, _scan_cells,
)
from .geometry import Pose, Scan, Surface, inside, surface_from_scan
from .size import size_and_lean
from .twice import Twice

MAX_RMS_M = 0.08  # the original rule, together with "not at the search limit"
MAX_UNCERTAINTY_M = 1.0
MIN_RUNNER_UP = 1.2
MIN_DEPTH = 3.0
MIN_STABLE_M2 = 25.0
MIN_SCAN_OVERLAP = 0.75  # only when the baseline is itself a phone scan

# A bank in the marked ground: a drop of 3 m within 6 m, over 20 m² or more. It is left out of the fit.
BANK_DROP_M, BANK_REACH_M, BANK_M2, BELOW_EDGE_M = 3.0, 6, 20, 2.0
BELOW_BANK_M = 1.0  # ground this much lower than a bank within 6 m is its foot, not the ground behind it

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
    cautions: tuple[str, ...] = ()  # what to look at before trusting it; these do not refuse it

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


def both_ways(ground, first: Surface, pose, on_progress=lambda fraction: None) -> float:
    """Fit the first scan to the later one, from scratch, and compare with the fit of the later one to the first.

    Returns how far apart the two answers put the later scan, sideways, where they differ most. Infinite when there is
    no fit the other way. Two scans can only fit in one place, so two answers mean that at least one is wrong.
    """
    placed = pose.apply(ground.points.astype(float))
    # Only the first scan's ground that the later one covers, give or take 1 m. The rest has nothing to fit to.
    rows, columns = first.heights.shape
    step = FINE_CELL_M / 2  # four points in each cell of the fit, which drops cells with only one
    east, north = np.meshgrid(first.west + np.arange(step / 2, columns * first.cell_size, step),
                              first.north - np.arange(step / 2, rows * first.cell_size, step))
    known = np.column_stack([east.ravel(), north.ravel(), Sampler(first).heights_at(east.ravel(), north.ravel())])
    known = known[np.isfinite(known[:, 2])]
    corner = np.minimum(placed.min(axis=0), known.min(axis=0))[:2] - 2
    (c, r), (kc, kr) = (np.floor(points[:, :2] - corner).astype(np.int64).T for points in (placed, known))
    covered = np.zeros((max(r.max(), kr.max()) + 3, max(c.max(), kc.max()) + 3), bool)
    for up in (-1, 0, 1):
        for right in (-1, 0, 1):
            covered[r + up, c + right] = True
    try:
        there = replace(ground, points=known[covered[kr, kc]])
        back = _align(there, surface_from_scan(ground), on_progress)[0].pose
    except (AlignmentError, ValueError):  # no fit, or almost no shared ground
        return np.inf
    apart = back.apply(placed) - ground.points
    return float(np.hypot(apart[:, 0], apart[:, 1]).max())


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


def behind_the_bank(points):
    """Which points lie on the ground behind a bank's edge. None when there is no bank 3 m high or more.

    Leaves out the top 6 m behind the edge, the face, its foot, and everything more than 2 m below the edge.
    """
    east, north, up = points.T
    column, row = (np.floor(axis - axis.min()).astype(np.int64) for axis in (east, north))
    shape = row.max() + 1, column.max() + 1
    flat = row * shape[1] + column
    count = np.bincount(flat, minlength=shape[0] * shape[1])
    with np.errstate(invalid="ignore"):
        heights = (np.bincount(flat, weights=up, minlength=len(count)) / count).reshape(shape)  # 1 m cells
    r = BANK_REACH_M
    around = np.pad(heights, r, constant_values=np.nan)
    d = round(r / np.sqrt(2))
    above = np.zeros(shape, bool)
    for down, right in ((r, 0), (-r, 0), (0, r), (0, -r), (d, d), (d, -d), (-d, d), (-d, -d)):
        there = around[r + down:r + down + shape[0], r + right:r + right + shape[1]]
        above |= heights - there >= BANK_DROP_M  # False where either is unknown
    # Counting only the top side keeps a single bush or post from looking like a bank.
    if above.sum() < BANK_M2:
        return None
    behind = ~above & (heights >= np.median(heights[above]) - BELOW_EDGE_M)
    # The foot of a low bank has no 3 m drop near it, but it has the bank above it.
    behind &= maximum_filter(np.where(above, heights, -np.inf), 2 * r + 1, mode="constant", cval=-np.inf) < heights + BELOW_BANK_M
    return behind[row, column]


def without_drawn_twice(checked: CheckedFit, twice: Twice | None, scan="this scan", undercut=False) -> CheckedFit:
    """Refuses a fit of a scan in which a phone drew ground twice, see twice.py. The checks above cannot see it: such scans have
    passed while metres off, with a stated error of centimetres.

    undercut: a person says that the bank really is hollow underneath, which looks the same. Then it is only a caution."""
    if twice is None:
        return checked
    if undercut:
        return replace(checked, cautions=(*checked.cautions, twice.words(scan) + " You said that the bank really is undercut. Compare it in "
                       "3D: the height map, volume and retreat cannot see under an edge."))
    reason = (twice.words(scan) + " Scan again in one slow pass, without going back over the same ground.")
    return replace(checked, reasons=(*checked.reasons, reason))


def align_and_check(scan: Scan, baseline: Surface, stable=None, baseline_is_scan=False,
                    on_progress=lambda fraction: None) -> CheckedFit:
    """Fit the scan on stable ground only, check the fit, and list every reason to refuse it.

    stable is a list of polygons, each a list of (east, north) corners in the coordinates of the
    scan as it was uploaded, before alignment. None means all of the scan is stable.
    Raises AlignmentError when no fit can be calculated at all.
    """
    whole = _scan_cells(scan.points, FINE_CELL_M, FINE_MAX_CELLS, seed=1)
    one_way = 1 / (1 + ALIGN_SHARE) if baseline_is_scan else 1  # two scans are fitted a second time, the other way
    report, on_progress = on_progress, lambda fraction: report(one_way * fraction)
    ground = scan
    if stable is not None:
        chosen = inside(stable, scan.points[:, 0], scan.points[:, 1])
        try:
            ground = replace(scan, points=scan.points[chosen])
        except ValueError as error:  # nothing marked, or a sliver under 1 m
            raise AlignmentError(_too_little_ground(0)) from error
    behind = behind_the_bank(ground.points)
    if behind is not None:
        # A bank that moved back and kept its shape would pull the scan with it, and the loss would disappear.
        try:
            ground = replace(ground, points=ground.points[behind])
        except ValueError as error:
            raise AlignmentError(NOTHING_BEHIND) from error
    all_cells = _scan_cells(ground.points, FINE_CELL_M, 10**9, seed=1)
    stable_m2 = len(all_cells[0]) * FINE_CELL_M**2
    if stable_m2 < MIN_STABLE_M2 and behind is not None:
        raise AlignmentError(NOTHING_BEHIND)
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
    if baseline_is_scan and not reasons:
        # Two answers that differ show how far off the position may be, so it counts as position error.
        apart = both_ways(ground, baseline, fit.pose, lambda f: report(one_way + (1 - one_way) * f))
        uncertainty = max(uncertainty, apart)
        if apart > MAX_UNCERTAINTY_M:
            how = (f"put it {apart:.1f} m apart. The limit is {MAX_UNCERTAINTY_M:.0f} m" if np.isfinite(apart)
                   else "do not agree: there is no fit the other way")
            reasons.append(f"Fitting this scan to the first one, and the first one to this, {how}. The two scans may not "
                           "show the same place, or a phone may have lost its place while scanning.")
    cautions = []
    if behind is not None:
        cautions.append("The ground marked as unmoved includes a steep bank. Only the ground behind its edge was used "
                        "to line up the scan. If the bank has moved, it could have pulled the scan with it, and the "
                        "loss would not show.")
    again, noise = redraw(cells, baseline, fit.pose), block_noise(cells, baseline, fit.pose)
    # People read the shift as the whole scan's, also when only part of it was used.
    fit = replace(fit, pose=fit.pose.about(*scan.points[:, :2].mean(axis=0)))
    size = size_and_lean(cells, baseline, fit.pose)
    if size is not None:
        middle = [axis.mean() for axis in cells[:2]]
        reach = np.hypot(whole[0] - middle[0], whole[1] - middle[1]).max()
        if words := size.words(reach, baseline_is_scan):
            cautions.append(words)
    return CheckedFit(fit, tuple(reasons), held_out, uncertainty, stable_m2, overlap, baseline_is_scan, again, noise, tuple(cautions))


NOTHING_BEHIND = ("The marked ground is mostly a steep bank, which may have moved. Lining up the scan needs at least "
                  f"{MIN_STABLE_M2:.0f} m² of firm ground more than {BANK_REACH_M} m behind its edge. Scan further back.")


def _cm(metres):
    return f"{100 * metres:.0f} cm" if metres < 1 else f"{metres:.1f} m"


def _too_little_ground(area):
    return (f"Only {area:.0f} m² of the scan is marked as stable ground. "
            f"At least {MIN_STABLE_M2:.0f} m² is needed.")
