"""Reads scans and models that do not say where they are: LAS without a coordinate system, PLY, OBJ and GLB.

GLB is always in metres with the second axis up. The others do not say, so metres are assumed and each way up is tried. fluxatlas_core.placing finds where they belong.
"""
import json
import os
import struct
from dataclasses import dataclass

import laspy
import numpy as np
from fluxatlas_core import AlignmentError, Surface, place
from fluxatlas_web import FileError, MAX_POINTS, thinning
from pyproj import CRS

FACE_POINT_M = 0.05  # a flat triangle has points only at its corners, so more are added this far apart
SMALLEST_M, LARGEST_M = 3.0, 3000.0  # across. Outside this the size is not in metres
PLY_TYPES = {"char": "i1", "int8": "i1", "uchar": "u1", "uint8": "u1", "short": "i2", "int16": "i2", "ushort": "u2", "uint16": "u2",
             "int": "i4", "int32": "i4", "uint": "u4", "uint32": "u4", "float": "f4", "float32": "f4", "double": "f8", "float64": "f8"}
# Ways to turn a model so that its third axis is up. Scans have height last. Most programs that make models have it second,
# and some of those point down.
HEIGHT_LAST = np.eye(3)
HEIGHT_SECOND = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]])
HEIGHT_SECOND_DOWN = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]])


@dataclass
class Model:
    points: np.ndarray  # (n, 3), in the file's own directions
    rgb: np.ndarray | None  # (n, 3) bytes
    turns: tuple  # the ways up to try


def kind_of(path) -> str:
    with open(path, "rb") as file:
        start = file.read(4)
    return {b"LASF": "las", b"glTF": "glb"}.get(start, "ply" if start[:3] == b"ply" else "obj")


def has_position(path) -> bool:
    """Whether a file says where it is. Anything that is not LAS never does."""
    if kind_of(path) != "las":
        return False
    try:
        with laspy.open(path) as reader:
            return reader.header.parse_crs() is not None
    except laspy.errors.LaspyException as error:
        raise FileError(f"The scan is not a readable LAS file ({error}).") from error


def read_model(path) -> Model:
    kind = kind_of(path)
    points, rgb = {"las": _las, "ply": _ply, "obj": _obj, "glb": _glb}[kind](path)
    good = np.isfinite(points).all(axis=1)
    if not good.all():
        points, rgb = points[good], None if rgb is None else rgb[good]
    if len(points) < 1000:
        raise FileError(f"The file has only {len(points):,} points. That is too few to measure with.")
    wide, long, _ = np.ptp(points, axis=0)
    if kind == "las" and max(wide, long) < 0.1 and np.abs(points[:, 0]).max() <= 180 and np.abs(points[:, 1]).max() <= 90:
        raise FileError("The scan's positions look like degrees, but the file does not name its coordinate system. "
                        "Export it as a georeferenced LAS file.")
    across = np.ptp(np.quantile(points, [0.01, 0.99], axis=0), axis=0).max()
    if across < SMALLEST_M:
        raise FileError(f"The model is {across:.2g} m across. That is too small to find on a survey of the ground. "
                        "If the real thing is larger, the file is not in metres: save it again with its real size.")
    if across > LARGEST_M:
        raise FileError(f"The model is {across:,.0f} m across, if its units are metres. They are probably not. Save it again with its real size.")
    known = {"las": (HEIGHT_LAST,), "glb": (HEIGHT_SECOND,)}
    return Model(points, rgb, known.get(kind, (HEIGHT_LAST, HEIGHT_SECOND, HEIGHT_SECOND_DOWN)))


def _las(path):
    with laspy.open(path) as reader:
        step, seen, parts, colours = thinning(reader.header.point_count), 0, [], []
        coloured = "red" in reader.header.point_format.dimension_names
        for chunk in reader.chunk_iterator(1_000_000):
            read = len(chunk)
            chunk = chunk[-seen % step::step]
            seen += read
            parts.append(np.column_stack([chunk.x, chunk.y, chunk.z]))
            if coloured:
                colours.append(np.column_stack([chunk.red, chunk.green, chunk.blue]))
    if not parts:
        raise FileError("The scan has no points.")
    return np.concatenate(parts), _bytes(np.concatenate(colours)) if coloured else None


def _bytes(colours):
    """Colours as 0 to 255, from 8 or 16 bits or from 0 to 1. None when there are none."""
    most = colours.max(initial=0)
    if most <= 0:
        return None
    if colours.dtype.kind == "f" and most <= 1:
        colours = colours * 255
    elif most > 255:
        colours = colours / 257
    return np.clip(colours, 0, 255).astype(np.uint8)


def _ply(path):
    """The points of a PLY file, as text or binary. Its triangles are used to add points, if it has any."""
    with open(path, "rb") as file:
        header = []
        while not header or header[-1] != "end_header":
            line = file.readline(4096)
            if not line or len(header) > 1000:
                raise FileError("The PLY file is damaged: its header does not end.")
            header.append(line.decode("ascii", "replace").strip())
        layout, elements = None, []
        for words in (line.split() for line in header):
            if words[:1] == ["format"]:
                layout = words[1]
            elif words[:1] == ["element"]:
                elements.append((words[1], int(words[2]), []))
            elif words[:1] == ["property"] and elements:
                elements[-1][2].append(words[1:])
        if any(words[-1:] == ["f_dc_0"] for _, _, properties in elements for words in properties):
            raise FileError("This is a Gaussian splat, which is made for looking at and not for measuring. Export the mesh or the point cloud instead.")
        orders = {"ascii": "", "binary_little_endian": "<", "binary_big_endian": ">"}
        if layout not in orders:
            raise FileError("This kind of PLY file is not known.")
        order, corners, faces = orders[layout], None, None
        # A wrong count would ask for far more memory than there is.
        if any(count > os.path.getsize(path) for _, count, _ in elements):
            raise FileError("The PLY file is incomplete.")
        try:
            for name, count, properties in elements:
                lists = [one for one in properties if one[0] == "list"]
                if name == "vertex" and not lists:
                    names = [one[1] for one in properties]
                    if not {"x", "y", "z"} <= set(names):
                        raise FileError("The PLY file has no positions.")
                    if order:
                        kinds = np.dtype([(one[1], order + PLY_TYPES[one[0]]) for one in properties])
                        corners = np.fromfile(file, kinds, count)
                    else:
                        table = np.loadtxt(file, max_rows=count, ndmin=2) if count else np.empty((0, len(names)))
                        corners = {one: table[:, i] for i, one in enumerate(names)}
                    if len(corners["x"]) != count:
                        raise FileError("The PLY file is incomplete.")
                elif name == "face" and corners is not None and len(properties) == 1 and lists:
                    faces = _ply_faces(file, count, properties[0], order)
                    break
                elif corners is None:
                    raise FileError("This PLY file lists something else before its points, which is not supported.")
                else:
                    break  # everything needed has been read
        except (KeyError, ValueError) as error:
            raise FileError(f"The PLY file cannot be read ({error}).") from error
    if corners is None:
        raise FileError("The PLY file has no points.")
    points = np.column_stack([np.asarray(corners[axis], float) for axis in "xyz"])
    names = corners.dtype.names if isinstance(corners, np.ndarray) else corners
    rgb = None
    for three in (("red", "green", "blue"), ("r", "g", "b")):
        if set(three) <= set(names):
            rgb = _bytes(np.column_stack([corners[one] for one in three]))
            break
    return _filled(points, rgb, faces)


def _ply_faces(file, count, description, order):
    """Corner numbers of the triangles, or None when the faces are not all triangles."""
    if not count:
        return None
    if not order:
        table = np.loadtxt(file, max_rows=count, ndmin=2, dtype=np.int64)
        return table[:, 1:] if table.shape[1] == 4 and (table[:, 0] == 3).all() else None
    _, many, number, _ = description
    table = np.fromfile(file, np.dtype([("n", order + PLY_TYPES[many]), ("corners", order + PLY_TYPES[number], (3,))]), count)
    return table["corners"].astype(np.int64) if len(table) == count and (table["n"] == 3).all() else None


GLB_NUMBERS = {5120: "i1", 5121: "u1", 5122: "<i2", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
GLB_WIDTHS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
GLB_KNOWN = {"KHR_mesh_quantization", "KHR_materials_unlit", "KHR_texture_transform", "KHR_materials_specular"}  # change nothing here


def _glb(path):
    """The points or triangles of a GLB file (binary glTF 2.0), with every part put in its place. Textures are not read."""
    try:
        with open(path, "rb") as file:
            _, version, _ = struct.unpack("<4sII", file.read(12))
            if version != 2:
                raise FileError("Only version 2 of GLB can be read.")
            size, kind = struct.unpack("<I4s", file.read(8))
            if kind != b"JSON" or size > os.path.getsize(path):
                raise FileError("The GLB file is damaged.")
            about = json.loads(file.read(size))
            size, _ = struct.unpack("<I4s", file.read(8))
            data = file.read(size)
        packed = set(about.get("extensionsRequired", [])) - GLB_KNOWN
        if packed:
            raise FileError(f"This GLB file is packed in a way that is not supported ({', '.join(sorted(packed))}). Export it without compression.")
        return _glb_scene(about, data)
    except (KeyError, IndexError, ValueError, TypeError, struct.error, RecursionError) as error:
        raise FileError(f"The GLB file is damaged or incomplete ({type(error).__name__}).") from error


def _glb_scene(about, data):
    def numbers(index):
        one = about["accessors"][index]
        view = about["bufferViews"][one["bufferView"]]
        if "sparse" in one or view.get("buffer", 0) != 0 or "uri" in about["buffers"][0]:
            raise FileError("This GLB file keeps its points in a way that is not supported.")
        kind, wide, count = np.dtype(GLB_NUMBERS[one["componentType"]]), GLB_WIDTHS[one["type"]], one["count"]
        step = view.get("byteStride", kind.itemsize * wide)
        start = view.get("byteOffset", 0) + one.get("byteOffset", 0)
        if count < 1 or start < 0 or step < kind.itemsize * wide or start + (count - 1) * step + kind.itemsize * wide > len(data):
            raise ValueError("points outside the file")
        table = np.ndarray((count, wide), kind, data, start, (step, kind.itemsize))
        if one.get("normalized") and kind.kind != "f":
            return np.maximum(table / float(np.iinfo(kind).max), -1)
        return table

    corners, colours, faces, loose, seen = [], [], [], False, 0

    def add(index, above):
        nonlocal loose, seen
        node = about["nodes"][index]
        here = above @ _glb_place(node)
        if "mesh" in node:
            for part in about["meshes"][node["mesh"]]["primitives"]:
                mode = part.get("mode", 4)
                if mode not in (0, 4):
                    continue  # lines, strips and fans, which scanning apps do not write
                points = numbers(part["attributes"]["POSITION"]).astype(float) @ here[:3, :3].T + here[:3, 3]
                colour = part["attributes"].get("COLOR_0")
                colours.append(None if colour is None else numbers(colour)[:, :3])
                corners.append(points)
                if mode == 4:
                    order = numbers(part["indices"]).ravel().astype(np.int64) if "indices" in part else np.arange(len(points))
                    if order.max(initial=0) >= len(points):
                        raise ValueError("a corner that is not there")
                    faces.append(order[:len(order) // 3 * 3].reshape(-1, 3) + seen)
                else:
                    loose = True
                seen += len(points)
        for child in node.get("children", []):
            add(child, here)

    scenes = about.get("scenes")
    roots = scenes[about.get("scene", 0)].get("nodes", []) if scenes else range(len(about.get("nodes", [])))
    for root in roots:
        add(root, np.eye(4))
    if not corners:
        raise FileError("The GLB file has no points or triangles.")
    whole = all(colour is not None and colour.dtype == colours[0].dtype for colour in colours)
    return _filled(np.concatenate(corners), _bytes(np.concatenate(colours)) if whole else None,
                   np.concatenate(faces) if faces and not loose else None)


def _glb_place(node):
    """Where a part of the model goes, relative to the part it belongs to."""
    if "matrix" in node:
        return np.array(node["matrix"], float).reshape(4, 4).T  # column after column
    x, y, z, w = node.get("rotation", (0, 0, 0, 1))
    turn = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    place = np.eye(4)
    place[:3, :3] = turn * np.array(node.get("scale", (1, 1, 1)), float)
    place[:3, 3] = node.get("translation", (0, 0, 0))
    return place


def _obj(path):
    """The corners and triangles of an OBJ file. Colours only when they stand behind each corner."""
    corners, faces = [], []
    with open(path, encoding="utf-8", errors="replace") as file:
        try:
            for line in file:
                if line.startswith("v "):
                    corners.append([float(word) for word in line.split()[1:7]])
                elif line.startswith("f "):
                    numbers = [int(word.split("/", 1)[0]) for word in line.split()[1:]]
                    numbers = [one - 1 if one > 0 else len(corners) + one for one in numbers]
                    faces += [(numbers[0], a, b) for a, b in zip(numbers[1:], numbers[2:])]
        except ValueError as error:
            raise FileError(f"The OBJ file cannot be read ({error}).") from error
    if not corners:
        raise FileError("This is not a scan or a model that can be read here. Use LAS, LAZ, PLY, OBJ or GLB.")
    least = min(map(len, corners))
    if least < 3:
        raise FileError("The OBJ file is damaged: a corner has no position.")
    table = np.array([corner[:6] if least == 6 else corner[:3] for corner in corners])
    return _filled(table[:, :3], _bytes(table[:, 3:]) if least == 6 else None, np.array(faces) if faces else None)


def _filled(points, rgb, faces):
    """Adds points evenly over the triangles, so that a large flat one counts as ground."""
    if faces is None or not len(faces):
        step = thinning(len(points))
        return points[::step], None if rgb is None else rgb[::step]
    if faces.min() < 0 or faces.max() >= len(points):
        raise FileError("The model is damaged: a triangle uses a corner that is not there.")
    a, b, c = (points[faces[:, i]] for i in range(3))
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2
    area = np.where(np.isfinite(area), area, 0)
    count = int(min(area.sum() / FACE_POINT_M**2, MAX_POINTS // 2))
    if count < 1:
        return points, rgb
    rng = np.random.default_rng(1)
    chosen = rng.choice(len(faces), count, p=area / area.sum())
    one, two = rng.random((2, count))
    over = one + two > 1
    one[over], two[over] = 1 - one[over], 1 - two[over]
    added = a[chosen] + one[:, None] * (b - a)[chosen] + two[:, None] * (c - a)[chosen]
    if rgb is not None:
        rgb = rgb[faces[chosen]].mean(axis=1).astype(np.uint8)
    return added, rgb


def find_place(model: Model, baseline: Surface, on_progress=lambda fraction: None):
    """Tries each way up. Returns the points in the baseline's frame, and how the scan was placed."""
    found, problems = [], []
    # Ground is wider than it is high, so the flattest way up is the most likely. If all are refused, its reason is given.
    sample = model.points[::max(len(model.points) // 100_000, 1)]
    turns = sorted(model.turns, key=lambda turn: np.ptp(np.quantile(sample @ turn[2], [0.01, 0.99])))
    for i, turn in enumerate(turns):
        turned = model.points @ turn.T
        try:
            placed = place(turned, baseline, lambda f: on_progress((i + f) / len(turns)))
            found.append((placed.rms_m, placed, turned))
        except AlignmentError as error:
            problems.append(error)
    if not found:
        raise problems[0]
    found.sort(key=lambda one: one[0])
    if len(found) > 1 and found[1][0] < 1.5 * found[0][0]:
        raise AlignmentError("The model fits in more than one way up, so its place cannot be trusted.")
    _, placed, turned = found[0]
    return placed.apply(turned), placed


def write_placed(path, points, rgb, frame):
    """Saves a placed scan as an ordinary LAS file with coordinates, so that everything else can treat it as one."""
    header = laspy.LasHeader(point_format=7, version="1.4")
    header.add_crs(CRS.from_wkt(frame.crs))
    header.offsets = [frame.origin_east, frame.origin_north, 0]
    header.scales = [0.001] * 3
    scan = laspy.LasData(header)
    scan.x, scan.y, scan.z = points[:, 0] + frame.origin_east, points[:, 1] + frame.origin_north, points[:, 2]
    if rgb is not None:
        scan.red, scan.green, scan.blue = (rgb.T.astype(np.uint16) * 257)
    scan.write(path)
