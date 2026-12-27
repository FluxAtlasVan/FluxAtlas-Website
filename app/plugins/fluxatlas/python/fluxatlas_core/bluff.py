"""How fast a bluff moves, from every satellite survey of the place at once.

Satellites have measured the heights of the Arctic many times, in strips with 2 m cells (ArcticDEM). Two strips are not
enough to measure a bluff: strips taken days apart often show it metres away. But their errors differ, so the trend
through eight or more dates is good. docs/satellite-bluffs.md says how that was tested.

The limits are PROVISIONAL. They are for satellite strips only. Surveys from aircraft are compared in surveys.py.
"""
from dataclasses import dataclass, replace

import numpy as np
from scipy.stats import t as students_t

from .align import AlignmentError, Sampler
from .check import block_noise
from .geometry import Pose, Surface, points_of
from .surveys import square_offsets

# How well a strip must line up with the reference strip to count.
MAX_SQUARE_ERROR_M = 1.0
MIN_SQUARES = 30
LEAST_TEXTURE = 0.5  # of the uneven ground in a square must be the same in both strips
MAX_SPREAD_M = 3.5
MAX_HELD_OUT_M = 2.0
PASSES = 5
MAX_NOISE_M = 0.6

MIN_DATES, MIN_YEARS = 8, 5.0
PLACES_APART_M, MIN_PLACES, MAX_PLACES = 10.0, 5, 100
MIN_BLUFF_M = 2.5
INLAND_M, SEAWARD_M = 45.0, 40.0  # how far each way from the bluff's place in the reference strip it is looked for
LOOK_M = 40.0  # the drawn line may be this far from the bluff
ACROSS_M, STEP_M = 1.0, 0.25  # between the profiles of a place, and along them
MAX_GONE = 0.2
CANDIDATES = 4


@dataclass(frozen=True)
class BluffTrend:
    rate_m: float  # metres a year. Positive means that the bluff moves back, away from the water
    range_m: float  # 95%: rate_m plus or minus this
    days: tuple[float, ...]  # in years, such as 2017.46, oldest first
    moved_m: tuple[float, ...]  # how far back the bluff was on each day, from its usual place
    scatter_m: float  # how far single dates usually sit from the trend
    reference: int  # which survey the others were lined up with
    used: tuple[int, ...]  # which surveys the days belong to
    left_out: tuple[tuple[int, str], ...]  # which surveys could not be used, and why
    places: int  # 10 m wide, along the drawn line
    speeds_m: tuple[float | None, ...]  # the rate of each place in lines, less certain than rate_m. None if seen too rarely
    lines: tuple[tuple[tuple[float, float], tuple[float, float]], ...]  # where each place was measured, high ground first


def _shifted(heights, right, down):
    """The same heights, some whole cells to the right and down. Unknown where nothing moved in."""
    out = np.full_like(heights, np.nan)
    rows, columns = heights.shape
    if abs(down) < rows and abs(right) < columns:
        out[max(down, 0):rows + min(down, 0), max(right, 0):columns + min(right, 0)] = (
            heights[max(-down, 0):rows - max(down, 0), max(-right, 0):columns - max(right, 0)])
    return out


def line_up(reference: Surface, strip: Surface) -> Pose:
    """The shift that puts a strip on the reference strip. Raises AlignmentError when they do not agree well enough."""
    cell, right, down = strip.cell_size, 0, 0
    for turn in range(PASSES):
        # Moved by whole cells first, so that the two show the same ground at the same place, and nothing is blurred.
        near = replace(strip, heights=_shifted(strip.heights, right, down))
        squares, usable, _ = square_offsets(reference, near, MAX_SQUARE_ERROR_M, LEAST_TEXTURE if turn else None)
        if len(squares) < MIN_SQUARES:
            raise AlignmentError("too little uneven ground in common")
        middle = np.median(squares, axis=0)
        # The margin keeps an offset of half a cell from going back and forth.
        more = [round(off / cell) if abs(off) > 0.75 * cell else 0 for off in (-middle[0], middle[1])]
        if turn and not any(more):
            break
        right, down = right + more[0], down + more[1]
    else:
        raise AlignmentError("does not settle in one place")
    spread = 1.4826 * np.median(np.abs(squares - middle), axis=0)
    if np.hypot(*spread[:2]) > MAX_SPREAD_M:
        raise AlignmentError("does not line up evenly")
    # Squares take turns, so that each half is checked against the other.
    if np.hypot(*(np.median(squares[::2], axis=0) - np.median(squares[1::2], axis=0))[:2]) > MAX_HELD_OUT_M:
        raise AlignmentError("two halves of the ground line up differently")
    left = Pose(*(-float(v) for v in middle), 0.0, 0.0, 0.0)
    cells = points_of(replace(near, heights=np.where(usable, near.heights, np.nan).astype(np.float32)))
    cells = cells[np.random.default_rng(0).permutation(len(cells))[:200_000]]
    if block_noise(tuple(cells.T), reference, left) > MAX_NOISE_M:
        raise AlignmentError("too rough")
    return replace(left, d_east=left.d_east + right * cell, d_north=left.d_north - down * cell)


def _reference(strips, path, known, on_progress):
    """The strip that most others line up with, and their shifts. Tried on the few that show most ground.

    known keeps every answer, so that a second line at the same place is quick.
    """
    seen = [np.isfinite(strip.heights).mean() + np.isfinite(Sampler(strip).heights_at(*path.T)).mean() for strip in strips]
    best = None
    for turn, i in enumerate(np.argsort(-np.array(seen), kind="stable")[:CANDIDATES].tolist()):
        for k, strip in enumerate(strips):
            if (i, k) not in known:
                try:
                    known[i, k] = line_up(strips[i], strip)
                except AlignmentError as problem:
                    known[i, k] = str(problem)
            on_progress((turn + (k + 1) / len(strips)) / CANDIDATES)
        poses = {k: known[i, k] for k in range(len(strips)) if isinstance(known[i, k], Pose)}
        problems = {k: known[i, k] for k in range(len(strips)) if k not in poses}
        if best is None or len(poses) > len(best[1]):
            best = i, poses, problems
        if len(poses) == len(strips):
            break
    return best


def _along(path):
    """Places 10 m apart along a drawn line, and the direction square to it at each."""
    lengths = np.hypot(*np.diff(path, axis=0).T)
    ends, total = np.concatenate([[0], np.cumsum(lengths)]), float(lengths.sum())
    count = int(total // PLACES_APART_M)
    if count < MIN_PLACES:
        raise AlignmentError(f"Follow at least {MIN_PLACES * PLACES_APART_M:.0f} m of the bluff. This line is {total:.0f} m long.")
    if count > MAX_PLACES:
        raise AlignmentError(f"The line is {total:.0f} m long. The most is {MAX_PLACES * PLACES_APART_M:.0f} m.")

    def at(distance):
        return np.column_stack([np.interp(distance, ends, path[:, axis]) for axis in (0, 1)])

    middle = (np.arange(count) + 0.5) * total / count
    ahead = at(np.minimum(total, middle + PLACES_APART_M)) - at(np.maximum(0, middle - PLACES_APART_M))
    return at(middle), np.column_stack([-ahead[:, 1], ahead[:, 0]]) / np.hypot(*ahead.T)[:, None]


def _on_the_bluff(sampler, at, square):
    """Moves each place to the steepest ground near it, and points it downhill. Places without a bluff are left out."""
    out = np.arange(-LOOK_M, LOOK_M + 0.1, 1.0)
    spots = at[:, None] + out[:, None] * square[:, None]
    heights = sampler.heights_at(spots[..., 0].ravel(), spots[..., 1].ravel()).reshape(len(at), len(out))
    places = []
    for place, way, row in zip(at, square, heights):
        if np.isfinite(row).sum() < len(row) / 4:
            continue
        falls = row[:-8] - row[8:]  # over 8 m
        if not np.isfinite(falls).any():
            continue
        steepest = int(np.nanargmax(np.abs(falls)))
        if abs(falls[steepest]) >= MIN_BLUFF_M * 0.6:
            places.append((place + out[steepest + 4] * way, way if falls[steepest] > 0 else -way))
    return places


def _faces(sampler, places, levels=None, pose=None):
    """How far along each profile the ground first falls below its level, half way down the bluff. NaN where it is not seen.

    Returns that, the levels, and which profiles begin below their level: there the bluff has gone past the start.
    """
    offsets = np.arange(-PLACES_APART_M / 2 + ACROSS_M / 2, PLACES_APART_M / 2, ACROSS_M)
    distance = np.arange(-INLAND_M, SEAWARD_M, STEP_M)
    at, way = (np.array(values) for values in zip(*places))
    side = np.column_stack([-way[:, 1], way[:, 0]])
    spots = at[:, None, None] + distance[:, None] * way[:, None, None] + offsets[:, None, None] * side[:, None, None]
    east, north, up = (pose.d_east, pose.d_north, pose.d_up) if pose else (0.0, 0.0, 0.0)
    rows = sampler.heights_at((spots[..., 0] - east).ravel(), (spots[..., 1] - north).ravel()).reshape(-1, len(distance)) + up
    if levels is None:
        low = np.where(np.isfinite(rows), rows, np.inf).min(axis=1)
        levels = np.where(rows[:, 0] - low >= MIN_BLUFF_M, (rows[:, 0] + low) / 2, np.nan)
    below = ~(rows > levels[:, None])  # also stops at unknown ground
    first = below.argmax(axis=1)
    every = np.arange(len(rows))
    before, after = rows[every, first - 1], rows[every, first]
    seen = below.any(axis=1) & (first > 0) & np.isfinite(after)
    with np.errstate(invalid="ignore", divide="ignore"):
        face = np.where(seen, (first - 1 + (before - levels) / (before - after)) * STEP_M, np.nan)
    return face.reshape(len(places), len(offsets)), levels, (rows[:, 0] <= levels).reshape(len(places), len(offsets))


def _slopes(days, moved):
    """The middle one of the slopes between all pairs of dates, for each row of moved (Theil and Sen)."""
    one, other = np.triu_indices(len(days), 1)
    apart = np.abs(days[one] - days[other]) > 1  # within a year, errors are larger than any movement
    one, other = one[apart], other[apart]
    return np.nanmedian((moved[..., other] - moved[..., one]) / (days[other] - days[one]), axis=-1)


def _middle_half(values):
    """The mean of the middle half of each column's known values. Steadier than a mean, and smoother than a median."""
    values = np.sort(values, axis=0)  # unknown values go last
    known = np.isfinite(values).sum(axis=0)
    place, cut = np.arange(len(values)).reshape(-1, *[1] * (values.ndim - 1)), np.floor(known / 4)
    kept = (place >= cut) & (place < known - cut)
    return np.where(kept, np.nan_to_num(values), 0.0).sum(axis=0) / np.maximum(kept.sum(axis=0), 1)


def _together(moved, days):
    """The bluff's average position on each date, although no date shows every place. moved is places x dates.

    Also returns how much faster than the average each place moves, in metres a year. NaN where it was seen too rarely.

    Parts of a bluff may move at different speeds. So each place has its own usual position and its own speed, and a date
    that misses the fast part does not make the bluff look slow. A median over the places would not do: with 14 slow
    places and 16 fast ones it gives the speed of the fast ones.
    """
    dates = np.isfinite(moved).sum(axis=0) >= max(MIN_PLACES, 0.4 * len(moved))
    position, speeds = np.full(moved.shape[1], np.nan), np.full(len(moved), np.nan)
    if dates.sum() < MIN_DATES:
        return position, speeds
    moved, years = moved[:, dates], days[dates] - days[dates].mean()
    often = np.isfinite(moved).mean(axis=1) >= 0.5
    if often.sum() < MIN_PLACES:
        return position, speeds
    moved = moved[often]
    usual, faster = np.nanmedian(moved, axis=1), np.zeros(len(moved))
    for _ in range(20):
        day = _middle_half(moved - usual[:, None] - faster[:, None] * years)
        faster = np.nan_to_num(_slopes(years, moved - day))
        faster -= faster.mean()  # what all have in common belongs to the bluff
        usual = np.nanmedian(moved - day - faster[:, None] * years, axis=1)
    position[dates], speeds[often] = day, faster
    return position, speeds


def steady_trend(days, position):
    """The rate, its 95% range, and how far single dates usually sit from it."""
    days, position = np.asarray(days, float), np.asarray(position, float)
    rate = float(_slopes(days, position))
    left = position - rate * days
    left = left - np.median(left)
    scatter = max(1.4826 * np.median(np.abs(left)), np.sqrt((left**2).sum() / (len(days) - 2)))
    width = np.sqrt(((days - days.mean()) ** 2).sum())
    return rate, float(students_t.ppf(0.975, len(days) - 2) * scatter / width), float(scatter)


def bluff_trend(strips: list[Surface], days: list[float], path, true_scale=1.0, known=None,
                on_progress=lambda fraction: None) -> BluffTrend:
    """How fast the bluff along a drawn line moved, from strips on one grid, each with its day in years.

    true_scale is the true length of one metre of the grid: map projections stretch the ground. known is a dictionary that
    keeps the line-ups between calls with the same strips. Raises AlignmentError, with the reason, when there is no trustworthy answer.
    """
    path = np.asarray(path, float)
    if any(strip.frame != strips[0].frame or strip.heights.shape != strips[0].heights.shape or strip.west != strips[0].west
           or strip.north != strips[0].north or strip.cell_size != strips[0].cell_size for strip in strips):
        raise ValueError("The strips must be on the same grid.")
    if len(strips) < MIN_DATES:
        raise AlignmentError(f"Only {len(strips)} satellite surveys show this place in summer. At least {MIN_DATES} are needed.")
    at, square = _along(path)
    reference, poses, problems = _reference(strips, at, {} if known is None else known, on_progress)
    if len(poses) < MIN_DATES:
        raise AlignmentError(f"Only {len(poses)} of {len(strips)} satellite surveys line up with each other here. At least {MIN_DATES} "
                             "are needed. On very flat land there is too little to line them up with.")
    places = _on_the_bluff(Sampler(strips[reference]), at, square)
    if len(places) < max(MIN_PLACES, len(at) / 2):
        raise AlignmentError(f"There is no clear bluff along this line in the survey that shows it best. It must be at least "
                             f"{MIN_BLUFF_M} m high. Follow it more closely.")
    was, levels, _ = _faces(Sampler(strips[reference]), places)
    moved, gone = np.full((len(places), len(strips)), np.nan), np.zeros(len(strips))
    for k, pose in poses.items():
        face, _, past = _faces(Sampler(strips[k]), places, levels, pose)
        back = was - face
        enough = np.isfinite(back).sum(axis=1) >= back.shape[1] / 2
        moved[enough, k] = [row[np.isfinite(row)].mean() for row in back[enough]]
        gone[k] = past[np.isfinite(levels).reshape(past.shape)].mean() if np.isfinite(levels).any() else 0
    position, faster = _together(moved, np.asarray(days, float))
    used = np.flatnonzero(np.isfinite(position))
    if (gone > 0.5).sum() > MAX_GONE * len(poses):
        raise AlignmentError(f"The bluff has moved so far that some surveys show it more than {INLAND_M:.0f} m from its place in others. "
                             "That is too far for this measurement.")
    if len(used) < MIN_DATES:
        raise AlignmentError(f"Fewer than {MIN_DATES} satellite surveys show enough of this bluff.")
    used = used[np.argsort(np.array(days)[used], kind="stable")]
    when, position = np.array(days)[used], position[used] * true_scale
    if when[-1] - when[0] < MIN_YEARS:
        raise AlignmentError(f"The surveys that can be used are only {when[-1] - when[0]:.1f} years apart. At least {MIN_YEARS:.0f} are needed.")
    rate, spread, scatter = steady_trend(when, position)
    problems = problems | {k: "does not show enough of the bluff" for k in poses if k not in used}
    on_progress(1.0)
    return BluffTrend(
        rate_m=rate, range_m=spread, days=tuple(map(float, when)), moved_m=tuple(map(float, position)), scatter_m=scatter,
        speeds_m=tuple(None if np.isnan(more) else float(rate + more * true_scale) for more in faster),
        reference=reference, used=tuple(map(int, used)), left_out=tuple(sorted(problems.items())), places=int(np.isfinite(faster).sum()),
        lines=tuple((tuple(map(float, a - INLAND_M * w)), tuple(map(float, a + SEAWARD_M * w))) for a, w in places))
