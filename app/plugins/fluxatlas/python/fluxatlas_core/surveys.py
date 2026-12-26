"""Compare two public surveys of the same place, with no phone scan.

Both are grids that already know where they are, so there is no search for a position. But two surveys never agree exactly:
one can sit a hand's width to the side of the other. `check_surveys` measures that on every 100 m square of uneven ground,
corrects the later survey by the middle value, and keeps the squares' own values as the possible errors. The measurements
in measure.py then work as they do for a scan.

The limits are PROVISIONAL. docs/two-surveys.md says how they were tested.
"""
from dataclasses import dataclass, replace

import numpy as np
from scipy.ndimage import gaussian_filter

from .align import KEPT_FRACTION, AlignmentError, Fit, Sampler
from .check import REDRAWS, CheckedFit, block_noise
from .geometry import Pose, Surface, points_of

SMOOTH_M = 2.0  # noise in the slopes would make a sideways offset look smaller than it is
SQUARE_M = 100.0
MIN_SQUARES = 8
MAX_SQUARE_ERROR_M = 0.1  # a square whose own offset is less certain than this is left out
OUTLIER = 3.0  # times the usual spread
MAX_SHIFT_M = 1.5
MAX_SPREAD_M = 1.0
MAX_HELD_OUT_M = 0.25
MIN_SHARED = 0.2
MIN_BANK_M = 1.5
PROFILE_STEP_M, PROFILES_APART_M = 0.05, 0.5
ALIKE_M = 5.0  # neighbouring profiles go wrong together, so 10 m of bank counts as two or three of them
RANGE_95 = 2.0
PLACES_APART_M, MAX_PLACES = 10.0, 150
REACH_HIGH_M, REACH_LOW_M = 20.0, 15.0
MAX_UP_SPREAD_M = 0.2
SAME_M, MAX_SAME = 0.01, 0.45  # separate flights agreed to 1 cm on 29% of the ground at most, one flight sold twice on 58% or more
LOWEST_M = 1.0
NOTE = ("The later survey was moved so that ground that did not change agrees, in height too. So this cannot show "
        "whether the whole area sank or rose.")


@dataclass(frozen=True)
class Retreat:
    mean_m: float  # positive means the edge moved back, toward the start of the line
    range_m: float  # 95%: mean_m plus or minus this
    least_m: float
    most_m: float
    profiles: int  # profiles where the edge was found on both dates
    missed: int  # profiles where it was not


@dataclass(frozen=True)
class CheckedSurveys(CheckedFit):
    source_cell_m: float = 1.0  # the coarser survey's own cells. The grids compared here may be drawn finer than that


def _smooth(heights, cells):
    """Smoothed, and unknown wherever an unknown cell had a say."""
    known = np.isfinite(heights)
    share = gaussian_filter(known.astype(float), cells, truncate=3)
    return np.where(known & (share > 0.999), gaussian_filter(np.where(known, heights, 0.0), cells, truncate=3), np.nan)


def _low(heights):
    """The lowest metre of the area: open water, whose level differs from day to day, and the beach, which moves."""
    known = np.isfinite(heights)
    return ~known | (heights < np.percentile(heights[known], 2) + LOWEST_M)


def _offset(difference, slope_east, slope_north, usable):
    """How far a square of the later survey sits east, north and up from the earlier one, and how certain that is.

    Ground moved sideways looks higher or lower by the slope times the move. Cells that really changed count little.
    """
    d = difference[usable]
    if len(d) < 0.1 * usable.size:
        return None
    ways = np.column_stack([-slope_east[usable], -slope_north[usable], np.ones(len(d))])
    found = np.array([0.0, 0.0, np.median(d)])
    for _ in range(12):
        left = d - ways @ found
        scale = max(1.4826 * np.median(np.abs(left)), 0.02)
        weight = 1 / (1 + (left / (2 * scale)) ** 2) ** 2
        normal = ways.T @ (ways * weight[:, None])
        if np.linalg.cond(normal) > 1e8:
            return None  # too flat to tell sideways from up
        found = np.linalg.solve(normal, ways.T @ (weight * d))
    return found, scale * np.sqrt(np.diag(np.linalg.inv(normal)))


def check_surveys(earlier: Surface, later: Surface, source_cell_m: float) -> CheckedSurveys:
    """Line the later survey up with the earlier one and say whether they agree well enough to measure change.

    Both must be on the same grid. Raises AlignmentError when they cannot be compared at all.
    """
    same = (earlier.heights.shape == later.heights.shape and earlier.frame == later.frame
            and earlier.cell_size == later.cell_size and earlier.west == later.west and earlier.north == later.north)
    if not same:
        raise ValueError("The two surveys must be on the same grid.")
    if earlier.height_reference != later.height_reference:
        raise AlignmentError(f"The surveys measure height from different levels ({earlier.height_reference} and "
                             f"{later.height_reference}), so they cannot be compared.")
    cell = earlier.cell_size
    before, after = earlier.heights.astype(float), later.heights.astype(float)
    known = np.isfinite(after - before)
    smooth_before, smooth_after = _smooth(before, SMOOTH_M / cell), _smooth(after, SMOOTH_M / cell)
    difference = smooth_after - smooth_before
    down, slope_east = np.gradient((smooth_before + smooth_after) / 2, cell)
    usable = np.isfinite(difference + down + slope_east) & ~_low(before) & ~_low(after)
    shared = float(known.sum() / max(1, min(np.isfinite(before).sum(), np.isfinite(after).sum())))
    if shared < MIN_SHARED:
        raise AlignmentError("The two surveys share too little ground here.")

    side, found = int(SQUARE_M / cell), []
    for top in range(0, before.shape[0] - side + 1, side):
        for left in range(0, before.shape[1] - side + 1, side):
            here = np.s_[top:top + side, left:left + side]
            answer = _offset(difference[here], slope_east[here], -down[here], usable[here])
            if answer is not None and np.hypot(*answer[1][:2]) < MAX_SQUARE_ERROR_M:
                found.append(answer[0])
    if len(found) < MIN_SQUARES:
        raise AlignmentError(f"Only {len(found)} of the 100 m squares here have enough uneven, unchanged ground to check that "
                             f"the two surveys line up. At least {MIN_SQUARES} are needed. Look at a wider area.")
    found = np.array(found)
    middle = np.median(found, axis=0)
    # Squares take turns, so that each half is checked against the other.
    held_out = float(np.hypot(*(np.median(found[::2], axis=0) - np.median(found[1::2], axis=0))[:2]))
    spreads = 1.4826 * np.median(np.abs(found - middle), axis=0)
    spread, up_spread = float(np.hypot(*spreads[:2])), float(spreads[2])

    centre = earlier.west + before.shape[1] * cell / 2, earlier.north - before.shape[0] * cell / 2
    pose = Pose(-float(middle[0]), -float(middle[1]), -float(middle[2]), 0.0, *centre)
    # Where the ground itself changed, a square can claim that the surveys are metres apart. Those say nothing about the surveys.
    usual = found[(np.abs(found - middle) <= OUTLIER * spreads + 0.02).all(axis=1)]
    picked = np.random.default_rng(0).permutation(len(usual))[:REDRAWS]
    others = tuple(Pose(-float(e), -float(n), -float(u), 0.0, *centre) for e, n, u in usual[picked])

    cells = points_of(replace(later, heights=np.where(usable, after, np.nan).astype(np.float32)))
    cells = cells[np.random.default_rng(0).permutation(len(cells))[:400_000]]
    placed = pose.apply(cells)
    misfit = np.abs(placed[:, 2] - Sampler(earlier).heights_at(placed[:, 0], placed[:, 1]))
    misfit = np.sort(misfit[np.isfinite(misfit)])
    rms = float(np.sqrt(np.mean(misfit[:max(1, int(KEPT_FRACTION * len(misfit)))] ** 2)))

    # Agencies republish an old survey under a newer year. Comparing the two would show, wrongly, that nothing moved.
    apart = (after - before)[usable]
    same_flight = float(np.mean(np.abs(apart - np.median(apart)) < SAME_M))

    reasons = []
    if same_flight > MAX_SAME:
        reasons.append(f"These look like one survey published twice. {100 * same_flight:.0f}% of the ground agrees to within 1 cm, "
                       "which two separate flights do not. Choose another survey.")
    shift = float(np.hypot(*middle[:2]))
    if shift > MAX_SHIFT_M:
        reasons.append(f"The two surveys sit {shift:.1f} m apart sideways. The limit is {MAX_SHIFT_M} m. One may be in the wrong place.")
    if spread > MAX_SPREAD_M:
        reasons.append(f"How the two surveys line up differs by about {spread:.1f} m from place to place here. "
                       f"The limit is {MAX_SPREAD_M} m.")
    if up_spread > MAX_UP_SPREAD_M:
        reasons.append(f"How much higher one survey reads differs by about {100 * up_spread:.0f} cm from place to place here. "
                       f"The limit is {100 * MAX_UP_SPREAD_M:.0f} cm.")
    if held_out > MAX_HELD_OUT_M:
        reasons.append(f"Two halves of the area disagree by {100 * held_out:.0f} cm on how the surveys line up. "
                       f"The limit is {100 * MAX_HELD_OUT_M:.0f} cm.")
    fit = Fit(pose=pose, rms_m=rms, coverage=shared, at_search_limit=False, distinct_minima=1, runner_up=np.inf, depth=np.inf,
              height_reference=earlier.height_reference, note=NOTE)
    return CheckedSurveys(
        fit=fit, reasons=tuple(reasons), held_out_rms_m=held_out, position_uncertainty_m=spread,
        stable_m2=len(found) * SQUARE_M**2, overlap=shared, relative_only=False, redrawn_poses=others,
        block_noise_m=block_noise(tuple(cells.T), earlier, pose), source_cell_m=source_cell_m)


def _falls_below(heights, levels):
    """Distance along each profile (one per row) to where the ground first falls below that row's level, or NaN."""
    crossing = np.full(len(heights), np.nan)
    for i, (row, level) in enumerate(zip(heights, levels)):
        past = np.flatnonzero(~(row > level))  # also stops at unknown ground
        if len(past) and past[0] > 0 and np.isfinite(row[past[0]]):
            k = past[0]
            crossing[i] = (k - 1 + (row[k - 1] - level) / (row[k - 1] - row[k])) * PROFILE_STEP_M
    return crossing


class _Profiles:
    """Where the face of the bank lies on both dates, on parallel profiles 0.5 m apart over width_m."""

    def __init__(self, later, earlier, checked, start, end, width_m):
        start, end = np.asarray(start, float), np.asarray(end, float)
        length = float(np.hypot(*(end - start)))
        if length < 4:
            raise AlignmentError("The line must be at least 4 m long.")
        along = (end - start) / length
        across = np.array([-along[1], along[0]])
        distance = np.arange(0, length, PROFILE_STEP_M)
        count = int(round(width_m / PROFILES_APART_M)) + 1
        offsets = (np.arange(count) - (count - 1) / 2) * PROFILES_APART_M
        east, north = (start[i] + distance * along[i] + offsets[:, None] * across[i] for i in (0, 1))

        def heights(surface, pose=None):
            shift = (pose.d_east, pose.d_north, pose.d_up) if pose else (0, 0, 0)
            return surface.heights_at((east - shift[0]).ravel(), (north - shift[1]).ravel()).reshape(east.shape) + shift[2]

        before = heights(earlier)
        low = np.where(np.isfinite(before), before, np.inf).min(axis=1)
        levels = np.where(before[:, 0] - low >= MIN_BANK_M, (before[:, 0] + low) / 2, np.nan)
        was = _falls_below(before, levels)
        self.retreat = was - _falls_below(heights(later, checked.fit.pose), levels)
        self.found = np.isfinite(self.retreat)
        self.enough = self.found.sum() >= count / 2
        self.was_there = np.isfinite(was).sum() >= count / 2
        # The same profiles under each of the other positions that the surveys may have.
        self.repeats = [was - _falls_below(heights(later, pose), levels) for pose in checked.redrawn_poses] if self.enough else []


def _together(parts, source_cell_m) -> Retreat:
    """One answer from the profiles of one or more places."""
    retreat = np.concatenate([part.retreat[part.found] for part in parts])
    mean = float(retreat.mean())
    repeats = []
    for i in range(len(parts[0].repeats)):
        again = np.concatenate([part.repeats[i][part.found] for part in parts])
        repeats.append(np.nanmean(again) if np.isfinite(again).any() else np.nan)
    if not np.isfinite(repeats).all():
        raise AlignmentError("The bank is not clear enough to measure reliably.")
    from_position = float(np.sqrt(np.mean((np.array(repeats) - mean) ** 2)))
    metres = len(retreat) * PROFILES_APART_M
    from_profiles = float(retreat.std()) / np.sqrt(max(1.0, metres / ALIKE_M))
    from_cells = source_cell_m / np.sqrt(6) / np.sqrt(max(1.0, metres / source_cell_m))
    return Retreat(
        mean_m=mean, range_m=float(RANGE_95 * np.sqrt(from_position**2 + from_profiles**2 + from_cells**2)),
        least_m=float(retreat.min()), most_m=float(retreat.max()),
        profiles=len(retreat), missed=int(sum((~part.found).sum() for part in parts)))


def face_retreat(later: Surface, earlier: Surface, checked: CheckedSurveys, start, end, width_m=10.0) -> Retreat:
    """How far the face of a bank moved, half way up it, on parallel profiles.

    The line runs from the high ground (start) down over the bank (end). The top edge that a phone scan shows is rounded
    off in a survey with 1 m cells, so its place depends on how it is defined. Half way up, the face is clear.
    """
    profiles = _Profiles(Sampler(later), Sampler(earlier), checked, start, end, width_m)
    if not profiles.enough:
        raise AlignmentError(f"The bank was not found on both dates. Start the line on the high ground, and end it below the "
                             f"bank. The bank must be at least {MIN_BANK_M} m high, and still lie on the line on both dates.")
    return _together([profiles], checked.source_cell_m)


def clearest_step(history: list[Retreat]) -> tuple[int, float, float] | None:
    """The largest movement between one survey and the next that stands out: (which, metres, range), or None.

    history is in order of time, and every entry is measured from one first survey. Step 0 is the movement up to entry 0.
    A bank that fell does not climb back, so a step must show between every survey before it and every one after it. One
    odd survey then cannot pass for a step, unless it is the last. The two ranges are added as if they had nothing in
    common. They share the first survey, so the range of a step is on the wide side.
    """
    mean = np.array([0.0] + [found.mean_m for found in history])
    spread = np.array([0.0] + [found.range_m for found in history])
    clear = []
    for i in range(1, len(mean)):
        apart = mean[i:, None] - mean[None, :i]
        needed = np.hypot(spread[i:, None], spread[None, :i])
        if (apart > needed).all() or (apart < -needed).all():
            clear.append((i - 1, float(mean[i] - mean[i - 1]), float(np.hypot(spread[i], spread[i - 1]))))
    return max(clear, key=lambda step: abs(step[1])) if clear else None


@dataclass(frozen=True)
class Stretch:
    """Movement along a length of bank. Lists have one entry for each 10 m."""

    whole: Retreat  # least_m and most_m are of single profiles. For the worst place, use places
    length_m: float
    distance_m: tuple[float, ...]  # along the drawn line, to the middle of each place
    places: tuple[Retreat | None, ...]  # None where the bank was not found on both dates
    lines: tuple[tuple[tuple[float, float], tuple[float, float]], ...]  # where each was measured, high ground first


def along_bank(later: Surface, earlier: Surface, checked: CheckedSurveys, path) -> Stretch:
    """How far the face of a bank moved, every 10 m along a line drawn roughly along it.

    Each place is measured square to the drawn line, from 20 m on the high side to 15 m on the low side.
    """
    if not checked.passed:
        raise AlignmentError("These surveys were refused, so change cannot be measured from them.")
    path = np.asarray(path, float)
    steps = np.hypot(*np.diff(path, axis=0).T)
    total = float(steps.sum())
    count = int(total // PLACES_APART_M)
    if count < 2:
        raise AlignmentError(f"The line must follow at least {2 * PLACES_APART_M:.0f} m of the bank.")
    if count > MAX_PLACES:
        raise AlignmentError(f"The line is {total:.0f} m long. The most is {MAX_PLACES * PLACES_APART_M:.0f} m.")
    ends = np.concatenate([[0], np.cumsum(steps)])

    def at(distance):
        return np.array([np.interp(distance, ends, path[:, axis]) for axis in (0, 1)])

    before, after = Sampler(earlier), Sampler(later)
    distances = (np.arange(count) + 0.5) * total / count
    parts, lines, places = [], [], []
    for distance in distances:
        # The direction over 20 m, so that a small wobble in the drawing does not turn the measuring line.
        ahead = at(min(total, distance + PLACES_APART_M)) - at(max(0, distance - PLACES_APART_M))
        square = np.array([-ahead[1], ahead[0]]) / np.hypot(*ahead)
        middle = at(distance)
        out = np.arange(2, REACH_LOW_M, 1.0)
        sides = [before.heights_at(*(middle + side * out[:, None] * square).T) for side in (1, -1)]
        means = [np.nanmean(side) if np.isfinite(side).any() else np.inf for side in sides]
        down = square if means[0] < means[1] else -square
        start, end = middle - REACH_HIGH_M * down, middle + REACH_LOW_M * down
        profiles = _Profiles(after, before, checked, start, end, total / count - PROFILES_APART_M)
        answer = None
        if profiles.enough:
            try:
                answer = _together([profiles], checked.source_cell_m)
                parts.append(profiles)
            except AlignmentError:
                pass
        places.append(answer)
        lines.append((tuple(map(float, start)), tuple(map(float, end))))
    if len(parts) < max(2, count / 2):
        raise AlignmentError(f"The bank was found on both dates at only {len(parts)} of {count} places. Follow the middle of the bank "
                             f"more closely. It must be at least {MIN_BANK_M} m high.")
    return Stretch(whole=_together(parts, checked.source_cell_m), length_m=total, distance_m=tuple(map(float, distances)),
                   places=tuple(places), lines=tuple(lines))
