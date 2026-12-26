"""One edge on many dates: several scans of a site, each compared with the same baseline.

All dates are averaged over the same profiles. Otherwise a scan that missed part of the bank would show movement that did
not happen, just because the rest of the bank had moved less.
"""
import numpy as np

from .align import AlignmentError
from .geometry import Frame, Surface
from .measure import EdgeProfiles, Retreat
from .surveys import CheckedSurveys

SAME_M = 0.0021  # both were rounded to 1 mm, and the later one may have been read again from the same file
LEAST_SAME = 0.99  # cells at the rim of a streamed baseline can differ a little
LEAST_SHARED_CELLS = 100


def same_baseline(one: Surface, other: Surface) -> bool:
    """Whether two baselines are parts of the same one. Each was cut to fit around its own scan."""
    if one.frame.crs != other.frame.crs or one.cell_size != other.cell_size or one.height_reference != other.height_reference:
        return False
    cell = one.cell_size
    right = (other.west + other.frame.origin_east - one.west - one.frame.origin_east) / cell
    down = (one.north + one.frame.origin_north - other.north - other.frame.origin_north) / cell
    if abs(right - round(right)) > 0.001 or abs(down - round(down)) > 0.001:
        return False
    right, down = round(right), round(down)
    rows, columns = one.heights.shape
    top, bottom = max(down, 0), min(down + other.heights.shape[0], rows)
    left, east = max(right, 0), min(right + other.heights.shape[1], columns)
    if top >= bottom or left >= east:
        return False
    apart = np.abs(one.heights[top:bottom, left:east].astype(float) - other.heights[top - down:bottom - down, left - right:east - right])
    known = np.isfinite(apart)
    return known.sum() >= LEAST_SHARED_CELLS and np.mean(apart[known] <= SAME_M) >= LEAST_SAME


def edge_history(comparisons, start, end, frame: Frame | None = None) -> list[Retreat | str]:
    """How far the top edge had moved back on each date, or why that date cannot be used.

    comparisons: (scan, baseline, checked) of each date, in order of time. start and end: a line from firm ground over the
    edge, in the local coordinates of frame, which is that of the first baseline if not given.
    """
    home = comparisons[0][1]
    frame = frame or home.frame
    dates = []
    for scan, baseline, checked in comparisons:
        if isinstance(checked, CheckedSurveys) or not same_baseline(home, baseline):
            raise AlignmentError("These were not compared with the same baseline, so they cannot be shown together.")
        to_own = np.subtract((frame.origin_east, frame.origin_north), (baseline.frame.origin_east, baseline.frame.origin_north))
        try:
            dates.append(EdgeProfiles(scan, baseline, checked, start + to_own, end + to_own))
        except AlignmentError as error:
            dates.append(str(error))
    for i, date in enumerate(dates):
        if not isinstance(date, str) and date.found.mean() < 0.5:
            dates[i] = f"The edge was found on only {date.found.sum()} of {len(date.found)} profiles."
    good = [date.found for date in dates if not isinstance(date, str)]
    if not good:
        return dates
    shared = np.all(good, axis=0)
    if shared.sum() < 3:
        raise AlignmentError("The scans did not cover the same part of this edge. Draw the line where all of them did.")
    answers = []
    for date in dates:
        try:
            answers.append(date if isinstance(date, str) else date.average(shared))
        except AlignmentError as error:
            answers.append(str(error))
    return answers
