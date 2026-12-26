"""One client's work: a scan, a baseline, and the result. The browser's worker calls this.

Everything crossing to the page is plain values, plus pictures as RGBA arrays.
Map positions are always (longitude, latitude).
"""
import hashlib
import io
from dataclasses import asdict
from pathlib import Path

import laspy
import numpy as np
from fluxatlas_core import (AlignmentError, Project, ProjectError, Surface, align_and_check, change_map, compare_3d,
                            cross_section, edge_retreat, example, open_project, prepare, save_project, slice_3d,
                            surface_from_scan, volume_change)
from fluxatlas_web import (FileError, any_crs, degrees, picture_for_map, read_baseline, read_scan, scan_frame, terrain_crs,
                           terrain_surface, thinning)
from pyproj import CRS, Transformer
from scipy.ndimage import distance_transform_edt

SEARCH_MARGIN_M = 20.0  # the alignment looks up to 12 m away, and turns the scan
MAX_PICTURE = 1500  # pixels
LOSS, NO_CHANGE, GAIN = (0xD0, 0x2F, 0x30), (0xEF, 0xEF, 0xEF), (0x23, 0x70, 0xCD)


def shaded(heights, cell):
    """Relief shading from the northwest, 0 to 1."""
    # Holes take the nearest height, so their edges do not show as cliffs.
    nearest = distance_transform_edt(~np.isfinite(heights), return_distances=False, return_indices=True)
    down, right = np.gradient(heights[tuple(nearest)], cell)
    light = (-right * -0.5 + down * 0.5 + 0.7) / np.sqrt(1 + right**2 + down**2)
    return np.clip(light, 0, 1)


class Session:
    def __init__(self):
        self.scan_path = None
        self.first_path = None  # the baseline's own file, when it is a phone scan
        self.pair = None  # both scans in full, for the 3D comparison
        self.baseline = None
        self.baseline_is_scan = False
        self.aligned = None  # (scan, baseline, checked fit) from measure.prepare, once the check has passed
        self.sources = None  # from an opened project, whose original files are not here
        self.pictures = {}

    # Scan ---------------------------------------------------------------------------------

    def load_scan(self, path) -> dict:
        self.scan_path = self.first_path = self.aligned = self.pair = None
        frame = scan_frame(path)
        with laspy.open(path) as reader:
            total = reader.header.point_count
        scan, rgb = read_scan(path, frame, colours=True)
        size = np.ptp(scan.points[:, :2], axis=0)
        surface = surface_from_scan(scan)
        cell = surface.cell_size
        if size.max() / cell > MAX_PICTURE:
            cell = float(size.max()) / MAX_PICTURE
            surface = surface_from_scan(scan, cell)
        light = 0.35 + 0.65 * shaded(surface.heights, cell)
        colour = self._mean_colour(scan, rgb, surface) if rgb is not None else 200.0
        shown = np.isfinite(surface.heights)
        picture = np.dstack([np.broadcast_to(colour, (*shown.shape, 3)) * light[..., None], shown * 255])
        self.scan_path = path
        self.bounds = self._degrees_around(scan, 0)
        self.wide_bounds = self._degrees_around(scan, SEARCH_MARGIN_M)
        return dict(points=total, thinning=thinning(total), width_m=float(size[0]), height_m=float(size[1]),
                    area_m2=float(shown.sum() * cell**2),
                    bounds=self.bounds, picture=self._picture("scan", picture, surface))

    @staticmethod
    def _mean_colour(scan, rgb, surface):
        rows, columns = surface.heights.shape
        row = ((surface.north - scan.points[:, 1].astype(float)) / surface.cell_size).astype(np.int64)
        column = ((scan.points[:, 0].astype(float) - surface.west) / surface.cell_size).astype(np.int64)
        flat = row * columns + column
        count = np.maximum(np.bincount(flat, minlength=rows * columns), 1)
        return np.dstack([(np.bincount(flat, weights=rgb[:, i], minlength=rows * columns) / count)
                          .reshape(rows, columns) for i in range(3)])

    @staticmethod
    def _degrees_around(thing, margin=0):
        """West, south, east, north around a scan or a surface."""
        if isinstance(thing, Surface):
            rows, columns = thing.heights.shape
            low = np.array([thing.west, thing.north - rows * thing.cell_size])
            high = np.array([thing.west + columns * thing.cell_size, thing.north])
        else:
            low, high = thing.points[:, :2].min(axis=0) - margin, thing.points[:, :2].max(axis=0) + margin
        origin = thing.frame.origin_east, thing.frame.origin_north
        convert = degrees(CRS.from_wkt(thing.frame.crs))
        return [float(v) for v in convert.transform_bounds(*(low + origin), *(high + origin))]

    # The client's own picture, only for looking at ---------------------------------------

    def image_window(self, epsg, bounds) -> list:
        """A part of the map, in a picture's own coordinates (west, south, east, north)."""
        return [float(v) for v in Transformer.from_crs(4326, any_crs(epsg), always_xy=True).transform_bounds(*bounds)]

    def to_degrees(self, epsg, places) -> dict:
        east, north = np.asarray(places, float).T
        longitude, latitude = degrees(any_crs(epsg)).transform(east, north)
        if not np.isfinite(longitude).all() or not np.isfinite(latitude).all():
            raise FileError("Some places in this file are outside its coordinate system.")
        return dict(places=np.column_stack([longitude, latitude]).tolist())

    def show_image(self, pixels, rows, columns, west, north, across, down, epsg) -> dict:
        pixels = np.asarray(pixels, np.uint8).reshape(rows, columns, 4)
        self.pictures["image"], (west, south, east, north) = picture_for_map(pixels, west, north, across, down, any_crs(epsg))
        height, width = self.pictures["image"].shape[:2]
        corners = [(west, north), (east, north), (east, south), (west, south)]
        cell = 111_195 * (north - south) / height  # metres of latitude per pixel
        return dict(bounds=[west, south, east, north], cell_m=float(cell),
                    picture=dict(name="image", width=width, height=height, corners=corners))

    # Baseline -----------------------------------------------------------------------------

    def terrain_window(self, epsg) -> list:
        """The area to read from a terrain file, in its own coordinates (west, south, east, north)."""
        self._need_scan()
        convert = Transformer.from_crs(4326, terrain_crs(epsg), always_xy=True)
        west, south, east, north = convert.transform_bounds(*self.wide_bounds)
        return [float(west - 3), float(south - 3), float(east + 3), float(north + 3)]

    def use_terrain(self, heights, rows, columns, west, north, cell, epsg, height_reference) -> dict:
        self._need_scan()
        grid = np.asarray(heights, np.float32).reshape(rows, columns)
        return self._set_baseline(terrain_surface(grid, west, north, cell, terrain_crs(epsg),
                                                  height_reference, self.wide_bounds))

    def use_grid_files(self, grid_path, header_path) -> dict:
        self._need_scan()
        return self._set_baseline(read_baseline(grid_path, header_path))

    def use_first_scan(self, path) -> dict:
        self._need_scan()
        result = self._set_baseline(surface_from_scan(read_scan(path, scan_frame(path))), is_scan=True)
        self.first_path = path
        return result

    def _set_baseline(self, surface, is_scan=False) -> dict:
        self.baseline, self.baseline_is_scan = surface, is_scan
        self.first_path = self.aligned = self.pair = None
        return dict(cell_m=surface.cell_size, height_reference=surface.height_reference,
                    relative_only=is_scan, picture=self._baseline_picture(surface))

    def _baseline_picture(self, surface) -> dict:
        step = max(1, int(np.ceil(max(surface.heights.shape) / MAX_PICTURE)))
        seen = surface.heights[::step, ::step]
        known = np.isfinite(seen)
        grey = 60 + 190 * shaded(seen, surface.cell_size * step)
        picture = np.dstack([grey, grey, grey, known * 255])
        return self._picture("baseline", picture, surface)

    # Alignment ----------------------------------------------------------------------------

    def align(self, areas, on_progress=lambda fraction: None) -> dict:
        """areas: outlines of stable ground drawn over the scan, or None for all of it."""
        self._need_scan()
        if self.baseline is None:
            raise FileError("Choose a baseline first.")
        self.aligned = self.pair = None
        scan = read_scan(self.scan_path, self.baseline.frame)
        stable = None if areas is None else [self._local(area) for area in areas]
        self.sources = None
        checked = align_and_check(scan, self.baseline, stable, self.baseline_is_scan, on_progress)
        result = self._describe(checked)
        if checked.passed:
            self.aligned = *prepare(scan, self.baseline, checked), checked
            result |= self._change_picture()
        return result

    @staticmethod
    def _describe(checked) -> dict:
        fit = checked.fit
        return dict(
            passed=checked.passed, reasons=list(checked.reasons), relative_only=checked.relative_only,
            d_east=fit.pose.d_east, d_north=fit.pose.d_north, d_up=fit.pose.d_up, yaw_deg=fit.pose.yaw_deg,
            rms_m=fit.rms_m, held_out_rms_m=checked.held_out_rms_m,
            position_uncertainty_m=checked.position_uncertainty_m, stable_m2=checked.stable_m2,
            overlap=checked.overlap, height_reference=fit.height_reference, note=fit.note,
        )

    # Measuring ----------------------------------------------------------------------------

    def _change_picture(self) -> dict:
        change = change_map(*self.aligned)
        rows, columns = (np.flatnonzero(np.isfinite(change.heights).any(axis=axis)) for axis in (1, 0))
        top, left, cell = rows[0], columns[0], change.cell_size
        heights = change.heights[top:rows[-1] + 1, left:columns[-1] + 1]
        step = max(1, int(np.ceil(max(heights.shape) / MAX_PICTURE)))
        shown = heights[::step, ::step]
        known = np.isfinite(shown)
        # Full colour at a round number that covers nearly all of the change.
        scale = self._scale(shown[known])
        part = np.clip(np.nan_to_num(shown) / scale, -1, 1)[..., None]
        colour = np.array(NO_CHANGE) + np.abs(part) * (np.where(part < 0, LOSS, GAIN) - np.array(NO_CHANGE))
        area = Surface(heights, change.west + left * cell, change.north - top * cell, cell, change.frame,
                       change.height_reference)
        return dict(change_scale_m=float(scale),
                    picture=self._picture("change", np.dstack([colour, known * 255]), area))

    @staticmethod
    def _scale(change) -> float:
        most = np.quantile(np.abs(change), 0.98)
        return next((s for s in (0.1, 0.25, 0.5, 1, 2, 5, 10) if 1.1 * s >= most), 20)

    def volume(self, area) -> dict:
        """Net volume change inside an outline drawn over the change map."""
        self._need_alignment()
        return asdict(volume_change(*self.aligned, self._local(area)))

    def retreat(self, line) -> dict:
        """Heights along a drawn line from firm ground over the edge, and how far the edge moved."""
        self._need_alignment()
        start, end = self._local(line)
        try:
            result = asdict(edge_retreat(*self.aligned, start, end))
        except AlignmentError as error:
            result = dict(no_edge=str(error))  # the heights are still worth showing
        return dict(section=self._section(start, end), **result)

    def _section(self, start, end) -> dict:
        section = asdict(cross_section(*self.aligned, start, end))
        return {key: [float(v) if np.isfinite(v) else None for v in values] for key, values in section.items()}

    # Two phone scans in 3D (experimental) -----------------------------------------------------

    def _scans(self) -> tuple:
        """The first scan and the later scan in full. A project file does not hold them."""
        self._need_alignment()
        if self.first_path is None or self.scan_path is None:
            raise FileError("A 3D comparison needs two phone scans: choose your first scan as the baseline.")
        if self.pair is None:
            frame = self.baseline.frame
            self.pair = read_scan(self.first_path, frame), read_scan(self.scan_path, frame)
        return self.pair

    def compare_3d(self, on_progress=lambda fraction: None) -> dict:
        """Change across the surface at points on the first scan, as flat arrays for the 3D view."""
        found = compare_3d(*self._scans(), self.aligned[2], on_progress)
        known, clear = np.isfinite(found.change_m), found.clear
        middle = (found.points.min(axis=0) + found.points.max(axis=0)) / 2
        lost, gained = (-found.change_m[clear & (found.change_m < 0)], found.change_m[clear & (found.change_m > 0)])
        flat = lambda values: np.ascontiguousarray(values, np.float32).ravel()  # noqa: E731
        return dict(
            points=flat(found.points - middle), facing=flat(found.facing), change=flat(found.change_m),
            range=flat(found.range_m), clear=clear.astype(np.uint8), later_points=flat(found.later_points - middle),
            later_facing=flat(found.later_facing), spacing_m=found.spacing_m,
            # Full colour covers nearly all of the clear change.
            scale_m=float(self._scale(found.change_m[clear])) if clear.any() else 0.1,
            compared=float(known.mean()), changed=float(clear.sum() / known.sum()),
            # Nearly the largest, so that a few stray points do not decide it.
            most_lost_m=float(np.quantile(lost, 0.98)) if len(lost) else 0.0,
            most_gained_m=float(np.quantile(gained, 0.98)) if len(gained) else 0.0)

    def slice_3d(self, line) -> dict:
        """Both dates' own points along a drawn line, as flat pairs of distance and height."""
        first, later = slice_3d(*self._scans(), self.aligned[2], *self._local(line))
        return dict(first=np.ascontiguousarray(first, np.float32).ravel(),
                    later=np.ascontiguousarray(later, np.float32).ravel())

    @staticmethod
    def example_3d() -> dict:
        """Two scans of the made-up undercut bank as LAS files, and its stable ground as drawn on the later one."""
        crs, east, north = CRS.from_epsg(32607), 500_000.0, 4_983_000.0  # open ocean, so nobody takes it for a site
        colours = np.array([(190, 175, 145), (150, 130, 105), (140, 115, 90), (120, 100, 80), (165, 135, 100), (110, 140, 85)])
        files = {}
        for name, seed, deeper in (("first", 1, 0.0), ("later", 2, 1.0)):
            points, part = example.bank(250_000, seed, deeper)
            header = laspy.LasHeader(point_format=2, version="1.4")
            header.scales, header.offsets = [0.001] * 3, [east, north, 0]
            header.add_crs(crs)
            las = laspy.LasData(header)
            las.x, las.y, las.z = ((example.misplaced(points) if deeper else points) + [east, north, 0]).T
            las.red, las.green, las.blue = colours[part].T.astype(np.uint16) * 257
            out = io.BytesIO()
            las.write(out)
            files[name] = np.frombuffer(out.getvalue(), np.uint8)
        corners = example.misplaced(np.column_stack([example.STABLE, np.zeros(len(example.STABLE))]))
        lon, lat = degrees(crs).transform(corners[:, 0] + east, corners[:, 1] + north)
        return dict(**files, stable=[[float(x), float(y)] for x, y in zip(lon, lat)], deeper_m=example.DEEPER_M)

    # Project files ------------------------------------------------------------------------

    def save(self, details, files) -> dict:
        """The project file's bytes.

        details: scan_date, baseline_name, baseline_date, and measurements as [{kind, shape, result}].
        files: [{role, name, path}] of the originals, which are fingerprinted, not included. A
        streamed source has no path.
        """
        self._need_alignment()
        sources = self.sources if self.sources is not None else [self._fingerprint(**file) for file in files]
        scan, baseline, checked = self.aligned
        data = save_project(Project(scan, baseline, checked, sources=sources, **details))
        return dict(file=np.frombuffer(data, np.uint8))

    @staticmethod
    def _fingerprint(role, name, path=None) -> dict:
        if path is None:
            return dict(role=role, name=name, sha256="", bytes=0)
        with open(path, "rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        return dict(role=role, name=name, sha256=digest, bytes=Path(path).stat().st_size)

    def open(self, path) -> dict:
        project = open_project(Path(path).read_bytes())
        self.scan_path = self.first_path = self.baseline = self.pair = None
        self.aligned = project.scan, project.baseline, project.checked
        self.sources = project.sources
        measurements = []
        for item in project.measurements:
            if item["kind"] == "retreat":
                item = {**item, "result": {**item["result"], "section": self._section(*self._local(item["shape"]))}}
            measurements.append(item)
        return dict(
            **self._describe(project.checked), **self._change_picture(), measurements=measurements,
            bounds=self._degrees_around(project.baseline), baseline_picture=self._baseline_picture(project.baseline),
            scan_date=project.scan_date, baseline_name=project.baseline_name, baseline_date=project.baseline_date,
            sources=[dict(role=str(s["role"]), name=str(s["name"])) for s in project.sources])

    # Shared -------------------------------------------------------------------------------

    def _need_scan(self):
        if self.scan_path is None:
            raise FileError("Choose a scan first.")

    def _need_alignment(self):
        if self.aligned is None:
            raise FileError("Align the scan first. Change can only be measured after it passes.")

    def _local(self, positions) -> np.ndarray:
        """Longitudes and latitudes as east and north in the baseline's local coordinates."""
        frame = self.baseline.frame if self.baseline is not None else self.aligned[1].frame
        convert = Transformer.from_crs(4326, CRS.from_wkt(frame.crs), always_xy=True)
        east, north = convert.transform(*np.asarray(positions, float).T)
        return np.column_stack([east - frame.origin_east, north - frame.origin_north])

    def _picture(self, name, rgba, surface) -> dict:
        """Keeps the pixels for the page to collect, and returns where the four corners go."""
        self.pictures[name] = np.ascontiguousarray(rgba.astype(np.uint8))
        rows, columns = surface.heights.shape
        west = surface.west + surface.frame.origin_east
        north = surface.north + surface.frame.origin_north
        east, south = west + columns * surface.cell_size, north - rows * surface.cell_size
        convert = degrees(CRS.from_wkt(surface.frame.crs))
        corners = [convert.transform(*corner) for corner in
                   ((west, north), (east, north), (east, south), (west, south))]
        height, width = rgba.shape[:2]
        return dict(name=name, width=width, height=height, corners=corners)


def attempt(action, *arguments) -> dict:
    """Runs one step. An expected problem becomes {"refused": reason} instead of an error."""
    try:
        return action(*arguments)
    except (FileError, AlignmentError, ProjectError) as error:
        return {"refused": str(error)}
