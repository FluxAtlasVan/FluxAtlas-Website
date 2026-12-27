"""EXPERIMENTAL. Find ground that a phone drew twice in one scan.

A phone works out where it is from what it sees. When it loses its place and comes back to a bank it has already
scanned, it can draw the bank again, half a metre to one side. Such a scan has two parallel surfaces where there is one.
Fitted to a baseline, it shows change that never happened.

This looks from each small piece of the surface straight out and straight in, for a second piece that faces the same way.
A flat overhang has two surfaces as well, and cannot be told from it. check.py refuses the scan either way.
"""
from dataclasses import dataclass

import numpy as np
from scipy.spatial import cKDTree

CELL_M = 0.1  # the scan is thinned to one point per cube of this size
NEAREST_M, FURTHEST_M = 0.25, 1.25  # how far apart two surfaces may be. Closer ones are logs, tufts and noise
NEIGHBOURS, WITHIN_M = 16, 0.4  # points that decide which way a piece faces
FLATNESS = 0.03  # of a piece: its spread across, as a share of all its spread
SAME_WAY = 0.95  # cosine of the largest angle between two surfaces that count as parallel, 18°
LEAST_M2 = 1.0


@dataclass(frozen=True)
class Twice:
    area_m2: float  # of the ground that is there twice, roughly
    apart_m: float  # typical distance between the two surfaces
    places: np.ndarray  # (n, 3) points on both surfaces

    def words(self, scan="this scan") -> str:
        """For a client. It must allow for an overhang."""
        return (f"About {self.area_m2:.0f} m² of {scan} may be drawn twice: there is a second surface {100 * self.apart_m:.0f} cm "
                "from the first. This happens when a phone loses its place, and the whole scan can then be metres off. "
                "A flat overhang looks the same.")


def drawn_twice(points: np.ndarray) -> Twice | None:
    """points is (n, 3) east, north, up in metres. None when less than LEAST_M2 is there twice."""
    cloud = _thinned(points)
    if len(cloud) <= NEIGHBOURS:
        return None
    tree = cKDTree(cloud)
    distance, near = tree.query(cloud, NEIGHBOURS)
    group = cloud[near]
    away = group - group.mean(axis=1, keepdims=True)
    spread, directions = np.linalg.eigh(np.einsum("nki,nkj->nij", away, away))
    facing = directions[:, :, 0]
    flat = (spread[:, 0] < FLATNESS * spread.sum(axis=1)) & (distance[:, -1] < WITHIN_M)

    apart = np.full(len(cloud), np.inf)
    here = np.flatnonzero(flat)
    for step in np.arange(NEAREST_M, FURTHEST_M, 0.8 * CELL_M):
        for side in (1, -1):
            gap, other = tree.query(cloud[here] + side * step * facing[here], distance_upper_bound=0.8 * CELL_M)
            found = np.isfinite(gap)
            one, two = here[found], other[found]
            parallel = flat[two] & (np.abs((facing[one] * facing[two]).sum(axis=1)) > SAME_WAY)
            apart[one[parallel]] = np.minimum(apart[one[parallel]], step)

    twice = np.isfinite(apart)
    twice &= twice[near].mean(axis=1) > 0.5  # patches, not single points
    # Half of the points are on each surface.
    area = float(twice.sum() * CELL_M**2 / 2)
    if area < LEAST_M2:
        return None
    return Twice(area, float(np.median(apart[twice])), cloud[twice])


def _thinned(points):
    """The mean of the points in each cube, without cubes that hold only one."""
    cube = np.floor(np.asarray(points, float) / CELL_M).astype(np.int64)
    cube -= cube.min(axis=0)
    size = cube.max(axis=0) + 1
    _, which, count = np.unique(cube[:, 0] * size[1] * size[2] + cube[:, 1] * size[2] + cube[:, 2],
                                return_inverse=True, return_counts=True)
    mean = np.column_stack([np.bincount(which, weights=axis) / count for axis in np.asarray(points, float).T])
    return mean[count >= 2]
