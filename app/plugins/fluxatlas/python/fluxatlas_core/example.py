"""A made-up undercut bank with a known answer, for the tests and for the example on the website.

Not a real place. The bank runs north and its face looks west. A notch runs under the face. On the later
date the notch is DEEPER_M deeper along its middle 8 m, tapering to nothing 2 m further each way.
"""
import numpy as np

LENGTH_M, DEEPER_M, NOTCH_M = 24.0, 0.40, 0.8
# Firm land behind the edge, east and north, in the first scan's coordinates.
STABLE = [(1.5, 0.5), (9.5, 0.5), (9.5, 23.5), (1.5, 23.5)]
# How far the phone misplaced the later scan: this shift and turn put it back.
MOVE = dict(d_east=0.8, d_north=-0.6, d_up=0.3, yaw_deg=2.0)


def deepening(north):
    """How much deeper the notch became, at each distance along the bank."""
    return DEEPER_M * np.clip((6.0 - np.abs(np.asarray(north) - LENGTH_M / 2)) / 2.0, 0, 1)


def bank(count, seed, deeper=0.0, noise=0.01, wedge=False):
    """Points on the bank, and which part each is on: 0 beach, 1 notch floor, 2 notch back, 3 notch roof, 4 face, 5 top.

    deeper is 0 to 1: how much of the deepening has happened. A wedge notch has no back wall.
    """
    rng = np.random.default_rng(seed)
    north = rng.uniform(0, LENGTH_M, count)
    back = NOTCH_M + deeper * deepening(north)
    low, high = (0.55, 0.65) if wedge else (0.2, 1.0)
    # The outline of the bank from the beach to the top: east and up at each corner.
    east = np.stack([np.full(count, -5.0), np.zeros(count), back, back, np.zeros(count), np.full(count, 0.2), np.full(count, 10.0)])
    up = np.stack([np.full(count, v) for v in (-0.3, 0.0, low, high, 1.3, 2.8, 3.0)])
    along = np.concatenate([np.zeros((1, count)), np.hypot(np.diff(east, axis=0), np.diff(up, axis=0)).cumsum(0)])
    longest = along[-1].max()
    place = rng.uniform(0, longest, count)
    kept = place < along[-1]  # so that every part is equally dense
    part = np.minimum((place >= along[1:]).sum(0), 5)
    i = np.arange(count)
    share = (place - along[part, i]) / np.maximum(along[part + 1, i] - along[part, i], 1e-9)
    e, u = (c[part, i] + share * (c[part + 1, i] - c[part, i]) for c in (east, up))
    # Uneven land on top, for the alignment to lock on to. It fades out at the edge.
    fade = np.clip((e - 0.2) / 1.5, 0, 1) * (part == 5)
    u = u + fade * (0.30 * np.sin(e / 1.1 + 0.7) * np.cos(north / 1.7) + 0.20 * np.sin((e + 2 * north) / 2.9))
    u = u + (part == 0) * 0.05 * np.sin(north / 1.3) * np.clip(-e, 0, 1)
    points = np.column_stack([e, north, u]) + rng.normal(0, noise, (count, 3))
    return points[kept], part[kept]


def misplaced(points):
    """The same points as the phone recorded them: moved by the inverse of MOVE, about (0, 0)."""
    yaw = np.radians(MOVE["yaw_deg"])
    e, n = points[:, 0] - MOVE["d_east"], points[:, 1] - MOVE["d_north"]
    return np.column_stack([np.cos(yaw) * e + np.sin(yaw) * n, -np.sin(yaw) * e + np.cos(yaw) * n,
                            points[:, 2] - MOVE["d_up"]])
