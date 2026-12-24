"""Save a finished comparison in one file, and open it again with the same numbers.

The format is described in docs/project-file.md. Files may come from other people, so everything
is checked before it is used, and nothing in a file is ever run.
"""
import hashlib
import io
import json
import zipfile
import zlib
from dataclasses import asdict, dataclass, field

import numpy as np

from .align import Fit
from .check import CheckedFit
from .geometry import Frame, Pose, Surface

FORMAT, VERSION = "fluxatlas-project", 1
MAX_CELLS = 25_000_000  # per surface, so that a small file cannot unpack into something huge
MAX_JSON_BYTES = 5_000_000
UNKNOWN = -(2**31)
DAMAGED = "This project file is damaged or incomplete. Ask for it again, or use another copy."


class ProjectError(ValueError):
    """The file cannot be opened. The message can be shown to a client."""


@dataclass(frozen=True)
class Project:
    scan: Surface  # from measure.prepare: before alignment
    baseline: Surface  # from measure.prepare
    checked: CheckedFit
    scan_date: str  # YYYY-MM-DD
    baseline_name: str
    baseline_date: str = ""  # empty when not known
    sources: list = field(default_factory=list)  # [{role, name, sha256, bytes}]; sha256 "" if streamed
    measurements: list = field(default_factory=list)  # [{kind, shape, result}], as shown to the client


def _pack(surface: Surface) -> bytes:
    """Whole millimetres, each stored as the difference from its western neighbour."""
    mm = np.where(np.isfinite(surface.heights), np.round(surface.heights.astype(float) * 1000), UNKNOWN)
    return np.diff(mm.astype(np.int64), axis=1, prepend=0).astype("<i8").tobytes()


def _unpack(data: bytes, rows: int, columns: int) -> np.ndarray:
    mm = np.cumsum(np.frombuffer(data, "<i8").reshape(rows, columns), axis=1)
    return np.where(mm == UNKNOWN, np.nan, mm / 1000).astype(np.float32)


def save_project(project: Project) -> bytes:
    if not project.checked.passed:
        raise ProjectError("Only a scan that passed the check can be saved.")
    parts, surfaces = {}, {}
    for name, surface in (("scan", project.scan), ("baseline", project.baseline)):
        if surface.heights.size > MAX_CELLS:
            raise ProjectError("The area is too large to save.")
        data = parts[f"{name}.bin"] = _pack(surface)
        surfaces[name] = dict(rows=surface.heights.shape[0], columns=surface.heights.shape[1], west=surface.west,
                              north=surface.north, cell_size=surface.cell_size, frame=asdict(surface.frame),
                              height_reference=surface.height_reference, sha256=hashlib.sha256(data).hexdigest())
        restored = _unpack(data, *surface.heights.shape)
        if not np.array_equal(restored, surface.heights, equal_nan=True):
            raise ProjectError("The surfaces must be rounded to 1 mm first. Use measure.prepare.")
    contents = dict(surfaces=surfaces, checked=asdict(project.checked), scan_date=project.scan_date,
                    baseline_name=project.baseline_name, baseline_date=project.baseline_date,
                    sources=project.sources, measurements=project.measurements)
    text = json.dumps(contents)
    header = dict(format=FORMAT, version=VERSION, sha256=hashlib.sha256(text.encode()).hexdigest())
    file = io.BytesIO()
    with zipfile.ZipFile(file, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        archive.writestr("format.json", json.dumps(header))
        archive.writestr("project.json", text)
        for name, data in parts.items():
            archive.writestr(name, data)
    return file.getvalue()


def _read(archive, name, limit) -> bytes:
    if archive.getinfo(name).file_size > limit:
        raise ProjectError(DAMAGED)
    with archive.open(name) as part:
        data = part.read(limit + 1)
    if len(data) > limit:
        raise ProjectError(DAMAGED)
    return data


def _surface(archive, name, about) -> Surface:
    rows, columns = int(about["rows"]), int(about["columns"])
    if not (0 < rows and 0 < columns and rows * columns <= MAX_CELLS):
        raise ProjectError(DAMAGED)
    data = _read(archive, f"{name}.bin", rows * columns * 8)
    if hashlib.sha256(data).hexdigest() != about["sha256"]:
        raise ProjectError(DAMAGED)
    return Surface(_unpack(data, rows, columns), float(about["west"]), float(about["north"]),
                   float(about["cell_size"]), Frame(**about["frame"]), about["height_reference"])


def open_project(data: bytes) -> Project:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if "format.json" not in archive.namelist():
                raise ProjectError("This is not a FluxAtlas project file.")
            header = json.loads(_read(archive, "format.json", 10_000))
            if header["format"] != FORMAT:
                raise ProjectError("This is not a FluxAtlas project file.")
            if header["version"] > VERSION:
                raise ProjectError("This project was saved by a newer version of FluxAtlas. Reload the page to "
                                   "update, then open it again.")
            text = _read(archive, "project.json", MAX_JSON_BYTES)
            if hashlib.sha256(text).hexdigest() != header["sha256"]:
                raise ProjectError(DAMAGED)
            contents = json.loads(text)
            checked = contents["checked"]
            fit = checked["fit"]
            project = Project(
                scan=_surface(archive, "scan", contents["surfaces"]["scan"]),
                baseline=_surface(archive, "baseline", contents["surfaces"]["baseline"]),
                checked=CheckedFit(**{**checked, "fit": Fit(**{**fit, "pose": Pose(**fit["pose"])}),
                                      "reasons": tuple(checked["reasons"]),
                                      "redrawn_poses": tuple(Pose(**p) for p in checked["redrawn_poses"])}),
                **{key: contents[key] for key in ("scan_date", "baseline_name", "baseline_date", "sources",
                                                  "measurements")})
    except ProjectError:
        raise
    except (zipfile.BadZipFile, zlib.error, KeyError, TypeError, ValueError, EOFError, OSError,
            NotImplementedError, RuntimeError, AttributeError, OverflowError) as error:
        raise ProjectError(DAMAGED) from error
    if not project.checked.passed:
        raise ProjectError(DAMAGED)  # such a file is never saved
    return project
