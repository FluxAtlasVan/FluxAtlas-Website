"""Is the scan the right size, and level?

A phone works out distances from its own movement, so a scan can come out a little too large, too small, or leaning.
The alignment only shifts and turns a scan. It hides such a fault instead of showing it: the stable ground still fits,
and the bank edge, further away, ends up in the wrong place.

From the position that the alignment found, this lets the scan also grow and lean until it fits the stable ground best.
The answer is a warning. It is never used to correct the scan.
"""
from dataclasses import dataclass

import numpy as np

from .align import Sampler

SLOPE_M = 2.0  # slopes are read over this distance. Over one small cell they would be mostly noise
STEPS = 30
MIN_CELLS = 100
LEAST_GROWTH, LEAST_LEAN_DEG = 0.01, 0.5  # smaller faults than these are not worth a warning
ALIKE = 400  # 0.2 m cells in 16 square metres
# How far each may usually be off: shift east, north, up in metres; turn, lean, lean in radians; growth. It only matters on
# ground too flat to tell, where the answer would otherwise run away.
USUAL = np.array([2.0, 2.0, 2.0, 0.2, 0.05, 0.05, 0.1])
ACROSS = 4  # the ground is cut into 4 x 2 pieces, and fitted again without each


@dataclass(frozen=True)
class Size:
    """How the scan compares with the baseline, with 95% ranges."""

    larger: float  # 0.02 means that the scan is 2% too large
    larger_range: float
    lean_deg: float
    lean_range_deg: float

    def words(self, reach_m, two_scans=False):
        """A warning when the fault is clear, else None. reach_m is how far the scan goes from the stable ground's middle."""
        other = "first scan" if two_scans else "baseline"
        blame = "One of the two phones" if two_scans else "The phone"
        faults, off = [], 0.0
        # On real cliffs the ranges came out too narrow, so being outside one of them is not enough.
        if abs(self.larger) > 2 * self.larger_range + LEAST_GROWTH:
            faults.append(f"is about {abs(self.larger):.0%} (± {max(self.larger_range, 0.01):.0%}) too {'large' if self.larger > 0 else 'small'}")
            off += abs(self.larger) * reach_m
        if self.lean_deg > 2 * self.lean_range_deg + LEAST_LEAN_DEG:
            faults.append(f"leans by about {self.lean_deg:.1f}° (± {max(self.lean_range_deg, 0.1):.1f}°)")
        if not faults:
            return None
        where = f" That puts its far end about {off:.1f} m out of place, and the ranges do not include it." if off else " The ranges do not include that."
        return (f"Next to the {other}, this scan {' and '.join(faults)}, judged on the unmoved ground.{where} {blame} may have "
                "measured its own movement wrongly. Check a length that you know, or scan again more slowly.")


def _equations(points, middle, sampler):
    """What each point's height difference would do if the scan shifted, turned, leaned or grew a little."""
    east, north, up = points.T
    half = max(sampler.surface.cell_size, SLOPE_M) / 2
    slope_east = (sampler.heights_at(east + half, north) - sampler.heights_at(east - half, north)) / (2 * half)
    slope_north = (sampler.heights_at(east, north + half) - sampler.heights_at(east, north - half)) / (2 * half)
    difference = up - sampler.heights_at(east, north)
    x, y, z = (points - middle).T
    # Columns: shift east, north, up; turn about the vertical; lean about east, about north; growth.
    effect = np.column_stack([-slope_east, -slope_north, np.ones(len(x)), slope_east * y - slope_north * x,
                              y + slope_north * z, -x - slope_east * z, z - slope_east * x - slope_north * y])
    known = np.isfinite(difference) & np.isfinite(effect).all(axis=1)
    return effect[known], difference[known], known


def _moved(points, middle, change):
    x, y, z = (points - middle).T
    east, north, up, turn, about_east, about_north, growth = change
    return points + np.column_stack([east + growth * x - turn * y + about_north * z,
                                     north + growth * y + turn * x - about_east * z,
                                     up + growth * z + about_east * y - about_north * x])


def _weights(difference, looser):
    """Ground that changed gets no say (Tukey's biweight)."""
    spread = 1.4826 * np.median(np.abs(difference)) + 1e-6
    return np.clip(1 - (difference / (4.7 * looser * spread)) ** 2, 0, None) ** 2


def _fitted(points, middle, sampler):
    """How much larger the scan is, and how far it leans east and north, in degrees. None without enough ground."""
    moved = points
    total = np.zeros(7)
    for step in range(STEPS):
        effect, difference, _ = _equations(moved, middle, sampler)
        if len(difference) < MIN_CELLS:
            return None
        # At first a scan of the wrong size fits badly everywhere, so ground is only thrown out step by step.
        weight = _weights(difference, max(1.0, 3.0 - step / 4))
        spread2 = max((weight * difference**2).sum() / weight.sum(), 1e-6)
        # Each cell counts, but neighbours are alike: about one in ALIKE says something new.
        inverse = spread2 * ALIKE / USUAL**2
        left = (effect * weight[:, None]).T @ effect + np.diag(inverse)
        change = -np.linalg.solve(left, effect.T @ (weight * difference) + inverse * total)
        change = np.clip(change, -0.5, 0.5)
        total += change
        moved = _moved(moved, middle, change)
        if step > 8 and np.abs(change).max() < 1e-5:
            break
    # Compare where the points began and ended, instead of adding up the steps.
    grown = np.linalg.lstsq(np.column_stack([points - middle, np.ones(len(points))]), moved - middle, rcond=None)[0][:3].T
    growth = np.cbrt(np.linalg.det(grown))
    return np.array([1 / growth - 1, *np.degrees(grown[:2, 2] / growth)])


def size_and_lean(cells, baseline, pose):
    """The scan's size and lean against the baseline, from stable ground. None when there is too little to tell."""
    sampler = Sampler(baseline)
    points = pose.apply(np.column_stack(cells).astype(float))
    middle = points.mean(axis=0)
    best = _fitted(points, middle, sampler)
    if best is None:
        return None
    # Large pieces, because real ground differs from a survey over many metres at a time: a repaved road, a filled hollow.
    long, across = np.linalg.svd(points[:, :2] - middle[:2], full_matrices=False)[2]
    along, side = ((points[:, :2] - middle[:2]) @ axis for axis in (long, across))
    piece = np.searchsorted(np.quantile(along, np.arange(1, ACROSS) / ACROSS), along) * 2 + (side > np.median(side))
    others = [_fitted(points[piece != i], middle, sampler) for i in range(2 * ACROSS)]
    if any(other is None for other in others):
        return None
    # Jackknife: the fits share most of their ground, so their spread understates the error.
    n = len(others)
    spread = 1.96 * np.sqrt((n - 1) / n * ((np.array(others) - best) ** 2).sum(axis=0))
    return Size(float(best[0]), float(spread[0]), float(np.hypot(*best[1:])), float(np.hypot(*spread[1:])))
