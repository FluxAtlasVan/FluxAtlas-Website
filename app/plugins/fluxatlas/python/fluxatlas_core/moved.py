"""Finds the banks that moved between two public surveys, without anybody drawing a line.

Every steep place in the earlier survey is measured as if someone had drawn a line across it there. With hundreds of places,
some look clearly moved by chance. So a stretch only counts when three neighbours or more moved the same way, each by more
than its own range and by at least a metre. docs/two-surveys.md says how often that raises a false alarm.

The same is then done for the foot of banks of 5 m or higher, where no such stretch was found: waves cut the foot first.
"""
from dataclasses import dataclass, replace

import numpy as np

from .align import AlignmentError, Sampler
from .geometry import Surface
from .surveys import (FOOT, MIN_HIGH_BANK_M, PLACES_APART_M, PROFILES_APART_M, REACH_HIGH_M, REACH_LOW_M, TOP, CheckedSurveys, Retreat,
                      _parts, _Profiles, _smooth, _to_level, _together)

STEEP = 0.6  # rise over run, about 31 degrees
MIN_DROP_M = 2.5
LEAST_M = 1.0
NEIGHBOURS = 3
SAME_FACE_M = 25.0
NEAR_M = 2.1 * PLACES_APART_M  # places are 10 to 20 m apart along a bank
MOST_PLACES = 1500
MANY_ALONE = 0.4  # chosen on 24 shores: see docs/two-surveys.md


@dataclass(frozen=True)
class MovedBank:
    whole: Retreat  # over all of its places. least_m and most_m are of single profiles
    most_m: float  # at the place, 10 m wide, that moved most
    length_m: float  # roughly
    places: tuple[tuple[tuple[float, float], tuple[float, float], float], ...]  # start of the line, end of it, metres back
    foot: bool = False  # measured near the foot, which was cut back further than the top. Otherwise half way up


@dataclass(frozen=True)
class MovedBanks:
    banks: tuple[MovedBank, ...]  # the most ground lost or gained first
    looked: int  # steep places that could be measured
    gone: int  # steep places where the later survey has no such bank within reach
    alone: int  # places that look clearly moved half way up, but whose neighbours do not

    @property
    def patchy(self) -> bool:
        """Real retreat is continuous. Plants mistaken for ground, digging and poor surveys leave many places alone."""
        together = sum(len(bank.places) for bank in self.banks if not bank.foot)
        return together > 0 and self.alone >= MANY_ALONE * (self.alone + together)


def _steep_places(survey: Surface):
    """The steepest places, 10 m apart along each bank, with the way down."""
    cell, heights = survey.cell_size, survey.heights.astype(float)
    down, right = np.gradient(_smooth(heights, 1.5 / cell), cell)
    slope = np.hypot(right, down)
    slope[~np.isfinite(slope)] = 0
    margin = int((REACH_HIGH_M + 5) / cell)
    open_ = np.zeros(slope.shape, bool)
    open_[margin:-margin, margin:-margin] = slope[margin:-margin, margin:-margin] >= STEEP
    reach = int(np.hypot(SAME_FACE_M, PLACES_APART_M) / cell)
    rows, columns = np.mgrid[-reach:reach + 1, -reach:reach + 1] * cell
    # A place takes the slope above and below it, so that a wide face is measured once and not in several rows.
    open_ = np.pad(open_, reach)
    found = 0
    for r, c in np.argwhere(open_)[np.argsort(-np.pad(slope, reach)[open_], kind="stable")]:
        if not open_[r, c]:
            continue
        row, column = r - reach, c - reach
        way = np.array([-right[row, column], down[row, column]]) / slope[row, column]
        along, across = columns * way[0] - rows * way[1], columns * way[1] + rows * way[0]
        open_[r - reach:r + reach + 1, c - reach:c + reach + 1] &= (abs(along) > SAME_FACE_M) | (abs(across) > PLACES_APART_M)
        yield np.array([survey.west + (column + 0.5) * cell, survey.north - (row + 0.5) * cell]), way
        found += 1
        if found == MOST_PLACES:
            return


def _stretches(clear):
    """Neighbours that moved the same way, as lists of numbers into clear. Each starts with a place, the way down and the movement."""
    left = set(range(len(clear)))
    while left:
        stretch, waiting = [], [left.pop()]
        while waiting:
            i = waiting.pop()
            stretch.append(i)
            at, way, moved = clear[i][:3]
            for j in sorted(left):
                other, other_way, other_moved = clear[j][:3]
                if np.hypot(*(at - other)) < NEAR_M and moved * other_moved > 0 and way @ other_way > 0.5:
                    left.discard(j)
                    waiting.append(j)
        if len(stretch) >= NEIGHBOURS:
            yield stretch


def _cut_foot(before, after, checked, quick, at, way, width):
    """One place whose foot was clearly cut back further than its top, as moved_banks keeps it, or None."""
    start = at - _to_level(before, at, -way, REACH_HIGH_M, -1) * way
    end = at + _to_level(before, at, way, REACH_LOW_M, 1) * way
    first = _Profiles(after, before, quick, start, end, width, with_parts=True)
    if len(first.parts) < 2 or not np.median(first.high) >= MIN_HIGH_BANK_M or first.ends_on_the_slope():
        return None
    foot, top = (part.retreat[part.found].mean() for part in (first.parts[FOOT], first.parts[TOP]))
    if foot < LEAST_M or foot - top < LEAST_M:
        return None
    profiles = _Profiles(after, before, checked, start, end, width, with_parts=True)
    parts = _parts(profiles, checked.source_cell_m)
    if not parts or not parts.undercut:
        return None
    return at, way, parts.foot.mean_m, profiles.parts[FOOT], (tuple(map(float, start)), tuple(map(float, end)), parts.foot.mean_m)


def moved_banks(later: Surface, earlier: Surface, checked: CheckedSurveys) -> MovedBanks:
    if not checked.passed:
        raise AlignmentError("These surveys were refused, so change cannot be measured from them.")
    before, after = Sampler(earlier), Sampler(later)
    quick = replace(checked, redrawn_poses=())  # without the slow part, which only the range needs
    width = PLACES_APART_M - PROFILES_APART_M
    clear, looked, gone, feet = [], 0, 0, []
    for at, way in _steep_places(earlier):
        line = before.heights_at(*(at + np.arange(-REACH_HIGH_M, REACH_LOW_M, 0.5)[:, None] * way).T)
        if not np.isfinite(line).any() or np.nanmax(line) - np.nanmin(line) < MIN_DROP_M:
            continue
        start, end = at - REACH_HIGH_M * way, at + REACH_LOW_M * way
        first = _Profiles(after, before, quick, start, end, width)
        if not first.enough:
            gone += first.was_there
            continue
        looked += 1
        if foot := _cut_foot(before, after, checked, quick, at, way, width):
            feet.append(foot)
        if abs(first.retreat[first.found].mean()) < LEAST_M:
            continue
        profiles = _Profiles(after, before, checked, start, end, width)
        try:
            answer = _together([profiles], checked.source_cell_m)
        except AlignmentError:
            continue
        if abs(answer.mean_m) > answer.range_m:
            clear.append((at, way, answer.mean_m, profiles, (tuple(map(float, start)), tuple(map(float, end)), answer.mean_m)))

    def add(places, foot):
        try:
            whole = _together([profiles for _, _, _, profiles, _ in places], checked.source_cell_m)
        except AlignmentError:
            return
        banks.append(MovedBank(whole=whole, most_m=float(max((moved for _, _, moved, *_ in places), key=abs)),
                               length_m=len(places) * PLACES_APART_M, places=tuple(place[-1] for place in places), foot=foot))

    banks = []
    for stretch in _stretches(clear):
        add([clear[i] for i in stretch], foot=False)
    alone = len(clear) - sum(len(bank.places) for bank in banks)
    # Where the middle moved too, the stretch is listed already, and measuring it tells about its foot.
    listed = np.array([(np.array(start) + end) / 2 for bank in banks for start, end, _ in bank.places]).reshape(-1, 2)
    feet = [foot for foot in feet if not (np.hypot(*(listed - foot[0]).T) < NEAR_M).any()]
    for stretch in _stretches(feet):
        add([feet[i] for i in stretch], foot=True)
    banks.sort(key=lambda bank: -abs(bank.whole.mean_m) * bank.length_m)
    return MovedBanks(tuple(banks), looked, int(gone), alone)
