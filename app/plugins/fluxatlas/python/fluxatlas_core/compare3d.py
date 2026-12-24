"""EXPERIMENTAL. Compare two phone scans over their whole 3D surface, including under overhangs.

This follows the M3C2 method (Lague and others, 2013), which CloudCompare also offers. At points spread over
the first scan it finds which way the surface faces, then measures along that direction to the later scan.

One addition: each surface gets an inside and an outside, and only surfaces facing the same way are compared.
Without it, the roof of an undercut can be compared with its floor. Where the outside cannot be told, there is no result.

It gives distances, not volumes. It has only been tested on made-up banks. See docs/3d-comparison.md.
"""
from dataclasses import dataclass

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import breadth_first_order, connected_components, minimum_spanning_tree
from scipy.spatial import cKDTree

from .align import AlignmentError
from .check import CheckedFit
from .geometry import Scan
from .measure import RANGE_95, _require_pass

REACH_M = 2.0  # ground that moved further than this gets no result
RADIUS_M = 0.15  # of the cylinder that is averaged
FACING_M = 0.30  # size of the patch that decides which way the surface faces
SPACING_M = 0.10  # between compared points; wider for a large scan
DETAIL_M = 0.025  # one point is kept per cube of this size; wider for a large scan
MOST_COMPARED, MOST_POINTS = 40_000, 600_000
FEWEST = 5  # points needed on each date
NEIGHBOURS = 12
MOST_CONFLICT = 0.05  # share of neighbours that disagree about the outside
SLICE_M = 0.10  # half the thickness of a cross-section


@dataclass(frozen=True)
class Comparison:
    points: np.ndarray  # (n, 3) on the first scan
    facing: np.ndarray  # (n, 3) pointing out of the ground; zero where that could not be told
    change_m: np.ndarray  # along facing: negative means ground was lost. NaN where not measured
    range_m: np.ndarray  # 95%: change_m plus or minus this
    later_points: np.ndarray  # the later scan after alignment, thinned the same way, for showing
    later_facing: np.ndarray
    spacing_m: float

    @property
    def clear(self) -> np.ndarray:
        """True where the change is larger than its range."""
        return np.abs(self.change_m) > self.range_m  # False for NaN


def thin(points, size, most):
    """At most `most` points: one per cube of `size`, or of a larger size if needed. Also returns the size."""
    points = np.asarray(points, float)
    low = points.min(axis=0)
    while True:
        cube = np.floor((points - low) / size).astype(np.int64)
        across = cube.max(axis=0) + 1
        _, first = np.unique((cube[:, 0] * across[1] + cube[:, 1]) * across[2] + cube[:, 2], return_index=True)
        if len(first) <= most:
            return points[np.sort(first)], size
        size *= 1.05 * np.sqrt(len(first) / most)


def _directions(cloud, chosen):
    """The line at right angles to the surface at each chosen point. In or out is not settled here."""
    even, size = thin(cloud, 0.05, MOST_POINTS)
    tree, found = cKDTree(even), []
    radius = max(FACING_M, 4 * size)
    for i in range(0, len(chosen), 4000):
        distance, near = tree.query(chosen[i:i + 4000], k=min(150, len(even)), distance_upper_bound=radius)
        known = np.isfinite(distance)[..., None]
        points = even[np.where(known[..., 0], near, 0)]
        count = known.sum(1, keepdims=True)
        centred = (points - (points * known).sum(1, keepdims=True) / np.maximum(count, 1)) * known
        line = np.linalg.eigh(np.einsum("nki,nkj->nij", centred, centred))[1][:, :, 0]
        found.append(np.where(count[:, 0] >= 6, line, 0.0))
    return np.concatenate(found)


def outward(points, lines, spacing):
    """Point each line out of the ground. Zero where that cannot be told.

    Neighbours on a smooth surface face nearly the same way, so the choice is passed from point to point.
    Seen from outside, ground faces up more than down, which settles the whole.
    """
    count = len(points)
    distance, near = cKDTree(points).query(points, k=min(NEIGHBOURS + 1, count), distance_upper_bound=2.5 * spacing)
    a, b = np.repeat(np.arange(count), near.shape[1]), near.ravel()
    linked = np.isfinite(distance.ravel()) & (a != b)
    a, b, apart = a[linked], b[linked], distance.ravel()[linked]
    alike = np.abs((lines[a] * lines[b]).sum(1))
    # Two surfaces facing each other are neighbours across a gap, not along a surface.
    step = (points[b] - points[a]) / np.maximum(apart, 1e-9)[:, None]
    through = np.maximum(np.abs((step * lines[a]).sum(1)), np.abs((step * lines[b]).sum(1)))
    good = (alike > 0.5) & (through < 0.7)
    a, b, weight = a[good], b[good], (1.001 - alike + through**2)[good]
    # Each link once: coo_matrix would add repeats together.
    low, high = np.minimum(a, b), np.maximum(a, b)
    _, once = np.unique(low * count + high, return_index=True)
    a, b, weight = low[once], high[once], weight[once]
    links = coo_matrix((weight, (a, b)), shape=(count, count)).tocsr()
    groups, group = connected_components(links, directed=False)
    tree = minimum_spanning_tree(links)

    # Ground with nothing above or below it can only face up. Elsewhere only the largest piece is used.
    cell = np.floor(points[:, :2] / (2 * spacing)).astype(np.int64)
    _, column = np.unique(cell, axis=0, return_inverse=True)
    column = column.ravel()
    pairs = np.unique(np.column_stack([column, group]), axis=0)
    pieces_here = np.bincount(pairs[:, 0])[column]
    sizes = np.bincount(group, minlength=groups)
    shared = np.bincount(group, pieces_here > 1, minlength=groups) / sizes

    result = np.zeros_like(lines)
    order_of_size = np.argsort(-sizes)
    for rank, piece in enumerate(order_of_size):
        if sizes[piece] < 20 or (rank > 0 and shared[piece] > 0.2):
            continue
        start = np.flatnonzero(group == piece)[0]
        order, before = breadth_first_order(tree, start, directed=False)
        sign = np.ones(count)
        raw = (lines[order[1:]] * lines[before[order[1:]]]).sum(1)
        for point, parent, dot in zip(order[1:], before[order[1:]], raw):
            sign[point] = sign[parent] * (1 if dot >= 0 else -1)
        turned = lines[order] * sign[order, None]
        up = turned[:, 2].mean()
        if abs(up) > (0.1 if rank == 0 else 0.3):
            result[order] = turned * np.sign(up)

    clash = (result[a] * result[b]).sum(1) < 0
    if clash.sum() > MOST_CONFLICT * max(1, len(a)):
        raise AlignmentError("The 3D comparison cannot tell the inside of the ground from the outside in these "
                             "scans. Dense plants or a very patchy scan can cause this.")
    result[a[clash]] = result[b[clash]] = 0
    return result


def _along(cloud, tree, cloud_facing, chosen, facing, radius):
    """Count, mean and spread of the nearest layer that faces the same way, along each direction."""
    owners, members = [], []
    for step in np.arange(-REACH_M, REACH_M + 1e-9, radius):  # overlapping balls that cover the cylinder
        found = tree.query_ball_point(chosen + step * facing, np.hypot(radius, radius / 2))
        owners.append(np.repeat(np.arange(len(chosen)), [len(f) for f in found]))
        members.append(np.concatenate([np.asarray(f, np.int64) for f in found]))
    pairs = np.unique(np.concatenate(owners) * len(cloud) + np.concatenate(members))
    owner, member = pairs // len(cloud), pairs % len(cloud)
    away = cloud[member] - chosen[owner]
    depth = (away * facing[owner]).sum(1)
    kept = (((away**2).sum(1) - depth**2 <= radius**2) & (np.abs(depth) <= REACH_M)
            & ((cloud_facing[member] * facing[owner]).sum(1) > 0.3))
    owner, depth = owner[kept], depth[kept]
    nearest = np.full(len(chosen), np.inf)
    np.minimum.at(nearest, owner, np.abs(depth))
    # The nearest point can lie on either side, so keep a layer around it.
    at_nearest = np.abs(depth) == nearest[owner]
    side = np.zeros(len(chosen))
    side[owner[at_nearest]] = depth[at_nearest]
    kept = np.abs(depth - side[owner]) <= 2 * radius
    owner, depth = owner[kept], depth[kept]
    count = np.bincount(owner, minlength=len(chosen))
    mean = np.bincount(owner, depth, len(chosen)) / np.maximum(count, 1)
    spread = np.sqrt(np.bincount(owner, (depth - mean[owner]) ** 2, len(chosen)) / np.maximum(count - 1, 1))
    return count, mean, spread


def _alignment_error(checked: CheckedFit, points, facing):
    """How far the alignment may be off along each direction, one standard error."""
    best = checked.fit.pose.matrix()
    uploaded = (points - best[:3, 3]) @ best[:3, :3]  # the inverse of the shift and turn
    moved = [((pose.apply(uploaded) - points) * facing).sum(1) for pose in checked.redrawn_poses]
    return np.sqrt(np.mean(np.square(moved), axis=0))


def compare_3d(first: Scan, later: Scan, checked: CheckedFit, on_progress=lambda fraction: None) -> Comparison:
    """Both scans as uploaded, in the first scan's frame. checked is the later scan's fit to the first."""
    _require_pass(checked)
    if not np.isfinite([(p.d_east, p.d_north, p.d_up, p.yaw_deg) for p in checked.redrawn_poses]).all():
        raise AlignmentError("It is not possible to say how certain a 3D comparison of these scans would be, so none is "
                             "shown. This happens when much of the later scan lies outside the first one.")
    if first.frame != later.frame:
        raise ValueError("Both scans must be in the same frame.")
    clouds, chosen, facings, sizes = [], [], [], []
    for i, points in enumerate((first.points, checked.fit.pose.apply(later.points))):
        cloud, detail = thin(points, DETAIL_M, MOST_POINTS)
        some, spacing = thin(cloud, SPACING_M, MOST_COMPARED)
        facings.append(outward(some, _directions(cloud, some), spacing))
        clouds.append(cloud), chosen.append(some), sizes.append((detail, spacing))
        on_progress(0.15 * (i + 1))
    detail, spacing = np.max(sizes, axis=0)
    # Typical distance between points, for scans sparser than the thinning.
    sample = clouds[0][:: max(1, len(clouds[0]) // 5000)]
    detail = max(detail, float(np.median(cKDTree(clouds[0]).query(sample, k=2)[0][:, 1])))
    if detail > 0.10:
        raise AlignmentError("These scans have too few points for a 3D comparison. Points should be 10 cm apart or closer.")
    radius = max(RADIUS_M, 3 * detail)

    points, facing = chosen[0], facings[0]
    trees = [cKDTree(cloud) for cloud in clouds]
    cloud_facing = [f[cKDTree(c).query(cloud)[1]] for f, c, cloud in zip(facings, chosen, clouds)]
    known = np.flatnonzero(facing.any(axis=1))
    change, roughness = np.full(len(points), np.nan), np.full(len(points), np.nan)
    for i in range(0, len(known), 2000):
        part = known[i:i + 2000]
        (n1, mean1, s1), (n2, mean2, s2) = (
            _along(cloud, tree, face, points[part], facing[part], radius)
            for cloud, tree, face in zip(clouds, trees, cloud_facing))
        seen = (n1 >= FEWEST) & (n2 >= FEWEST)
        change[part] = np.where(seen, mean2 - mean1, np.nan)
        roughness[part] = np.sqrt(s1**2 / np.maximum(n1, 1) + s2**2 / np.maximum(n2, 1))
        on_progress(0.3 + 0.7 * min(1, (i + 2000) / len(known)))
    if not np.isfinite(change).any():
        raise AlignmentError("The two scans share no surface to compare in 3D.")
    shared_error = np.hypot(_alignment_error(checked, points, facing), checked.block_noise_m)
    return Comparison(points, facing, change, 1.96 * roughness + RANGE_95 * shared_error,
                      chosen[1], facings[1], float(spacing))


def slice_3d(first: Scan, later: Scan, checked: CheckedFit, start, end, most=6000):
    """The points of both dates near a line, as [(distance along the line, height), ...] for each date.

    Unlike measure.cross_section this shows undercuts, because nothing is averaged.
    """
    _require_pass(checked)
    start, end = np.asarray(start, float), np.asarray(end, float)
    length = float(np.hypot(*(end - start)))
    if length < 1:
        raise AlignmentError("The line must be at least 1 m long.")
    along = (end - start) / length
    across = np.array([-along[1], along[0]])
    result = []
    for points in (first.points, checked.fit.pose.apply(later.points)):
        away = points[:, :2] - start
        distance = away @ along
        near = (np.abs(away @ across) <= SLICE_M) & (distance >= 0) & (distance <= length)
        cut = np.column_stack([distance[near], points[near, 2]])
        result.append(cut[:: max(1, -(-len(cut) // most))])
    if min(map(len, result)) < 20:
        raise AlignmentError("Both scans need points along the line. Draw it where they overlap.")
    return tuple(result)
