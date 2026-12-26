"""Scans, surfaces and poses, with their coordinate conventions checked.

Conventions used everywhere in this package:
- Axis order is east, north, up. All three are in metres.
- Horizontal coordinates are local: projected coordinates minus the frame's origin.
- Surface row 0 is the northernmost row. Column 0 is the westernmost column.
- Positive yaw turns a scan counterclockwise when seen from above.
"""
from dataclasses import dataclass

import numpy as np

MAX_LOCAL_COORDINATE_M = 100_000.0


@dataclass(frozen=True)
class Frame:
    """The horizontal coordinate system, and the origin subtracted from it."""

    crs: str  # a projected system in metres, for example "EPSG:3155"
    origin_east: float
    origin_north: float

    def __post_init__(self):
        if not self.crs.strip():
            raise ValueError("The coordinate system is missing.")
        if not np.isfinite([self.origin_east, self.origin_north]).all():
            raise ValueError("The frame origin must be finite numbers.")


@dataclass(frozen=True)
class Scan:
    """Points as an (n, 3) array of local east, north, up in metres."""

    points: np.ndarray
    frame: Frame
    height_reference: str  # for example "CGVD2013", or "unknown"

    def __post_init__(self):
        points = self.points
        if points.ndim != 2 or points.shape[1] != 3 or len(points) == 0:
            raise ValueError("Scan points must be a non-empty (n, 3) array: east, north, up.")
        if not np.isfinite(points).all():
            raise ValueError("The scan contains missing or infinite coordinates.")
        if not self.height_reference.strip():
            raise ValueError('The height reference is missing. Use "unknown" if it is not known.')
        if np.abs(points[:, :2]).max() > MAX_LOCAL_COORDINATE_M:
            raise ValueError(
                "Scan coordinates are more than 100 km from the frame origin. "
                "Subtract the origin before creating the scan."
            )
        if np.ptp(points[:, :2], axis=0).max() < 1.0:
            raise ValueError(
                "The scan is less than 1 m across. Its coordinates may be in degrees, not metres."
            )


@dataclass(frozen=True)
class Surface:
    """A grid of heights in metres. Missing cells are NaN."""

    heights: np.ndarray  # [row, column], row 0 is north
    west: float  # local east coordinate of the grid's outer west edge
    north: float  # local north coordinate of the grid's outer north edge
    cell_size: float  # metres
    frame: Frame
    height_reference: str

    def __post_init__(self):
        if self.heights.ndim != 2 or not np.isfinite(self.heights).any():
            raise ValueError("The surface must be a 2D grid with at least one known height.")
        if not (np.isfinite(self.cell_size) and self.cell_size > 0):
            raise ValueError("The surface cell size must be a positive number of metres.")
        if not np.isfinite([self.west, self.north]).all():
            raise ValueError("The surface edges must be finite numbers.")
        if not self.height_reference.strip():
            raise ValueError('The height reference is missing. Use "unknown" if it is not known.')


def surface_from_scan(scan: Scan, cell_size: float | None = None, least: int = 3) -> Surface:
    """Mean height per cell, so that one scan can serve as the baseline for later ones.

    By default cells are 0.1 m, or larger if the scan is too sparse to put about 10 points in each.
    Cells with fewer than `least` points are left unknown.
    """
    east, north, up = scan.points.T.astype(float)
    if cell_size is None:
        half_metres = np.floor(scan.points[:, :2] * 2).astype(np.int64)
        area = len(np.unique(half_metres[:, 0] * 1_000_000 + half_metres[:, 1])) / 4
        cell_size = max(0.1, float(np.ceil(np.sqrt(10 * area / len(east)) * 20) / 20))
    west, top = np.floor(east.min()), np.ceil(north.max())
    columns = int(np.floor((east.max() - west) / cell_size)) + 1
    rows = int(np.floor((top - north.min()) / cell_size)) + 1
    flat = (np.floor((top - north) / cell_size) * columns + np.floor((east - west) / cell_size)).astype(np.int64)
    count = np.bincount(flat, minlength=rows * columns)
    total = np.bincount(flat, weights=up, minlength=rows * columns)
    heights = np.where(count >= least, total / np.maximum(count, 1), np.nan).astype(np.float32)
    return Surface(heights.reshape(rows, columns), west, top, cell_size, scan.frame, scan.height_reference)


def points_of(surface: Surface) -> np.ndarray:
    """The centre of each known cell, as (n, 3) east, north, up."""
    row, column = np.nonzero(np.isfinite(surface.heights))
    return np.column_stack([surface.west + (column + 0.5) * surface.cell_size,
                            surface.north - (row + 0.5) * surface.cell_size,
                            surface.heights[row, column].astype(float)])


def inside(polygons, east, north) -> np.ndarray:
    """True for points inside any polygon. Each polygon is a list of (east, north) corners."""
    result = np.zeros(np.shape(east), bool)
    for polygon in polygons:
        corners = np.asarray(polygon, float)
        if corners.ndim != 2 or corners.shape[1] != 2 or len(corners) < 3:
            raise ValueError("Each marked area needs at least three corners.")
        odd = np.zeros(np.shape(east), bool)
        for (e1, n1), (e2, n2) in zip(corners, np.roll(corners, -1, axis=0)):
            if n1 != n2:
                crosses = (n1 > north) != (n2 > north)
                odd ^= crosses & (east < e1 + (north - n1) * (e2 - e1) / (n2 - n1))
        result |= odd
    return result


@dataclass(frozen=True)
class Pose:
    """Turn about a vertical axis through (centre_east, centre_north), then shift."""

    d_east: float
    d_north: float
    d_up: float
    yaw_deg: float
    centre_east: float
    centre_north: float

    def matrix(self) -> np.ndarray:
        """4x4 matrix for column vectors (east, north, up, 1) in local coordinates."""
        yaw = np.radians(self.yaw_deg)
        c, s = np.cos(yaw), np.sin(yaw)
        e, n = self.centre_east, self.centre_north
        return np.array([
            [c, -s, 0.0, e - c * e + s * n + self.d_east],
            [s, c, 0.0, n - s * e - c * n + self.d_north],
            [0.0, 0.0, 1.0, self.d_up],
            [0.0, 0.0, 0.0, 1.0],
        ])

    def about(self, east, north):
        """The same move, with its shift given at another point. A turn moves each point by a different amount."""
        there = self.apply(np.array([[east, north, 0.0]]))[0]
        return Pose(float(there[0] - east), float(there[1] - north), self.d_up, self.yaw_deg, float(east), float(north))

    def apply(self, points: np.ndarray) -> np.ndarray:
        m = self.matrix()
        return points @ m[:3, :3].T + m[:3, 3]
