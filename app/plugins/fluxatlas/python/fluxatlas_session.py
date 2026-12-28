"""One client's work: a scan, a baseline, and the result. The browser's worker calls this.

Everything crossing to the page is plain values, plus pictures as RGBA arrays.
Map positions are always (longitude, latitude).
"""
import hashlib
import io
import tempfile
from dataclasses import asdict, replace
from datetime import date
from pathlib import Path

import laspy
import numpy as np
from fluxatlas_core import (AlignmentError, CheckedSurveys, Frame, Project, ProjectError, Retreat, Surface, align_and_check, along_bank,
                            bluff_trend, change_map, check_surveys, clearest_step, compare_3d, cross_section, drawn_twice, edge_history, edge_retreat, example,
                            face_parts, face_retreat, in_millimetres, metres_into_water, moved_banks, open_project, prepare, same_baseline, save_project, slice_3d, surface_from_scan, volume_change,
                            without_drawn_twice)
from fluxatlas_core.placing import UPRIGHT_DEG
from fluxatlas_models import find_place, has_position, read_model, write_placed
from fluxatlas_web import (METRES_PER_DEGREE, FileError, any_crs, degrees, joined, picture_for_map, read_baseline, read_scan,
                           scan_frame, survey_crs, survey_surface, terrain_crs, terrain_surface, thinning)
from pyproj import CRS, Proj, Transformer
from scipy.ndimage import distance_transform_edt

SEARCH_MARGIN_M = 20.0  # the alignment looks up to 12 m away, and turns the scan
LOOK_AROUND_M = 400.0  # each way from the middle of the map, for a scan that does not say where it is
MAX_PICTURE = 1500  # pixels
SHORE_FADE_M = 10.0  # the change colours fade out over this distance from the shore
LEAST_CELL_M = 1.0  # two surveys are compared as if their cells were at least this large. Smaller ones take four times the memory
# Satellite surveys of the Arctic (ArcticDEM strips) all lie on one grid. In a smaller square than this, too few line up.
STRIPS_EPSG, STRIPS_CELL_M, STRIPS_HALF_M = 3413, 2.0, 1500.0
LEAST_SEEN = 0.12  # of the square
DRAWN_TWICE_COLOUR = 0xF4, 0x72, 0x30
LOSS, NO_CHANGE, GAIN = (0xD0, 0x2F, 0x30), (0xEF, 0xEF, 0xEF), (0x23, 0x70, 0xCD)


def _same_level(one, other):
    """Whether two surveys measure height from levels that may be compared. NOAA's name covers the Great Lakes too, where the
    level differs from NAVD88 by the same amount all over a site. That is measured and removed."""
    return one == other or (one.startswith("NAVD88") and other.startswith("NAVD88"))


def in_years(day) -> float:
    """"2017-07-02" as 2017.5."""
    day = date.fromisoformat(day)
    return day.year + (day.timetuple().tm_yday - 1) / 365.25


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
        self.folder = tempfile.TemporaryDirectory()  # for the placed scan. In the browser it is in memory
        self.model = self.placed_words = None  # a scan that does not say where it is, and later how its place was found
        self.first_path = None  # the baseline's own file, when it is a phone scan
        self.pair = None  # both scans in full, for the 3D comparison
        self.baseline = None
        self.baseline_is_scan = False
        self.scan_twice = self.first_twice = None  # ground that a phone drew twice
        self.aligned = None  # (scan, baseline, checked fit) from measure.prepare, once the check has passed
        self.new_surveys()
        self.site = []  # projects of one site that were opened together, in order of time
        self.sources = None  # from an opened project, whose original files are not here
        self.pictures = {}
        self.strips = None  # satellite surveys around a bluff, kept for the next line there

    # Scan ---------------------------------------------------------------------------------

    def load_scan(self, path) -> dict:
        self.scan_path = self.first_path = self.aligned = self.pair = self.model = self.placed_words = None
        self.site = []
        if not has_position(path):
            self.model = read_model(path)
            self.wide_bounds = None
            return dict(unplaced=True, points=len(self.model.points))
        return self._show_scan(path)

    def look_near(self, longitude, latitude) -> dict:
        """Where on the map to look for a scan that does not say where it is."""
        up = LOOK_AROUND_M / 111_195
        across = up / np.cos(np.radians(latitude))
        self.wide_bounds = [longitude - across, latitude - up, longitude + across, latitude + up]
        return {}

    def place_scan(self, on_progress=lambda fraction: None) -> dict:
        """Finds where the scan belongs on the baseline, from the shape of the ground. It is then a scan like any other."""
        if self.model is None or self.baseline is None:
            raise FileError("Choose a scan and a baseline first.")
        model = self.model
        points, placed = find_place(model, self.baseline, on_progress)
        path = str(Path(self.folder.name) / "placed.las")
        write_placed(path, points, model.rgb, self.baseline.frame)
        shown = self._show_scan(path)
        self.model = None
        self.placed_words = ("The scan's file did not say where it was made. Its place was found from the shape of the ground. "
                             "Make sure on the map that it is the right place.")
        if placed.lean_deg > UPRIGHT_DEG:
            self.placed_words += (f" It was also levelled by {placed.lean_deg:.1f}° to match the baseline, so ground that tilted would not show.")
        return shown | dict(unique=float(placed.unique) if np.isfinite(placed.unique) else None, lean_deg=placed.lean_deg if placed.lean_deg > UPRIGHT_DEG else 0.0)

    def _show_scan(self, path) -> dict:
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
        colour = np.broadcast_to(colour, (*shown.shape, 3)) * light[..., None]
        twice = drawn_twice(scan.points)
        self.scan_twice = twice
        if twice:
            row = ((surface.north - twice.places[:, 1]) / cell).astype(np.int64)
            column = ((twice.places[:, 0] - surface.west) / cell).astype(np.int64)
            colour[row, column] = DRAWN_TWICE_COLOUR
        picture = np.dstack([colour, shown * 255])
        self.scan_path = path
        self.bounds = self._degrees_around(scan, 0)
        self.wide_bounds = self._degrees_around(scan, SEARCH_MARGIN_M)
        return dict(points=total, thinning=thinning(total), width_m=float(size[0]), height_m=float(size[1]),
                    area_m2=float(shown.sum() * cell**2),
                    bounds=self.bounds, picture=self._picture("scan", picture, surface), twice=twice.words() if twice else None)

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
        self._need_area()
        convert = Transformer.from_crs(4326, terrain_crs(epsg), always_xy=True)
        west, south, east, north = convert.transform_bounds(*self.wide_bounds)
        return [float(west - 3), float(south - 3), float(east + 3), float(north + 3)]

    def use_terrain(self, heights, rows, columns, west, north, cell, epsg, height_reference) -> dict:
        self._need_area()
        grid = np.asarray(heights, np.float32).reshape(rows, columns)
        return self._set_baseline(terrain_surface(grid, west, north, cell, terrain_crs(epsg),
                                                  height_reference, self.wide_bounds))

    def scan_area(self) -> list:
        """The area that a public survey must cover: the scan, and the ground around it that the alignment looks at."""
        self._need_area()
        return [float(v) for v in self.wide_bounds]

    def use_survey(self) -> dict:
        """A public survey that may be in degrees or in several files, just loaded as "later"."""
        self._need_area()
        files = self.surveys["later"]
        self.new_surveys()
        self.datum = files[0]["crs"].geodetic_crs, files[0]["height_reference"]
        # Redrawn in UTM at half the size of its cells, because resampling at the same size blurs the ground.
        return self._set_baseline(self._one_survey(files, self.wide_bounds, self._check_files(files) / 2))

    def use_grid_files(self, grid_path, header_path) -> dict:
        if self.model is None:
            self._need_scan()
        return self._set_baseline(read_baseline(grid_path, header_path))

    def use_first_scan(self, path) -> dict:
        if self.model is None:
            self._need_scan()
        scan = read_scan(path, scan_frame(path))
        result = self._set_baseline(surface_from_scan(scan), is_scan=True)
        self.first_path = path
        twice = drawn_twice(scan.points)
        self.first_twice = twice
        return result | dict(twice=twice.words("the first scan") if twice else None)

    def _set_baseline(self, surface, is_scan=False) -> dict:
        self.baseline, self.baseline_is_scan, self.first_twice = surface, is_scan, None
        self.first_path = self.aligned = self.pair = None
        return dict(cell_m=surface.cell_size, height_reference=surface.height_reference,
                    relative_only=is_scan, picture=self._baseline_picture(surface))

    def _baseline_picture(self, surface, name="baseline") -> dict:
        step = max(1, int(np.ceil(max(surface.heights.shape) / MAX_PICTURE)))
        seen = surface.heights[::step, ::step]
        known = np.isfinite(seen)
        grey = 60 + 190 * shaded(seen, surface.cell_size * step)
        picture = np.dstack([grey, grey, grey, known * 255])
        return self._picture(name, picture, surface)

    # Two public surveys, and no scan ----------------------------------------------------------

    def place(self, epsg, longitude, latitude) -> list:
        """A place in a terrain file's own coordinates."""
        return [float(v) for v in Transformer.from_crs(4326, survey_crs(epsg), always_xy=True).transform(longitude, latitude)]

    def survey_window(self, epsg, bounds) -> list:
        """The area to read from a survey, in its own coordinates (west, south, east, north)."""
        crs = survey_crs(epsg)
        west, south, east, north = Transformer.from_crs(4326, crs, always_xy=True).transform_bounds(*bounds)
        more = 5 / METRES_PER_DEGREE if crs.is_geographic else 5
        return [float(west - more), float(south - more), float(east + more), float(north + more)]

    def new_surveys(self) -> dict:
        """Forgets the files of the last two surveys. They are kept as they came, until all are here."""
        self.surveys = {"earlier": [], "later": []}
        return {}

    def load_survey(self, which, heights, rows, columns, west, north, cell, epsg, height_reference) -> dict:
        """One file of a survey. which is "earlier" or "later"."""
        grid = np.array(heights, np.float32).reshape(rows, columns)
        self.surveys[which].append(dict(heights=grid, west=west, north=north, cell=cell, crs=survey_crs(epsg),
                                        height_reference=height_reference))
        return {}

    def _one_survey(self, files, bounds, cell):
        tiles, problem = [], None
        for one in files:
            try:
                tiles.append(survey_surface(**one, bounds=bounds, to_cell=cell))
            except FileError as nothing_here:  # a file may be empty where it reaches into the area
                problem = nothing_here
        if not tiles:
            raise problem
        return joined(tiles)

    def _check_files(self, files) -> float:
        """Files must share a coordinate system. Returns the size of their coarsest cells, in metres."""
        if any(one["crs"].geodetic_crs != self.datum[0] for one in files):
            raise FileError("These surveys use different versions of the coordinate system, so they may not line up.")
        for one in files:
            if _same_level(one["height_reference"], self.datum[1]):
                one["height_reference"] = self.datum[1]
        return max(one["cell"] * (METRES_PER_DEGREE if one["crs"].is_geographic else 1) for one in files)

    def compare_surveys(self, bounds) -> dict:
        """Lines up the two surveys and, if they agree well enough, shows the change between them."""
        self.scan_path = self.first_path = self.baseline = self.aligned = self.pair = None
        self.model = self.placed_words = None
        self.site = []
        surveys = self.surveys
        self.new_surveys()
        files = surveys["earlier"] + surveys["later"]
        self.datum = files[0]["crs"].geodetic_crs, files[0]["height_reference"]
        coarser = max(self._check_files(files), LEAST_CELL_M)
        # In whole millimetres, as a project file keeps them, so that a saved comparison gives the same numbers.
        before, after = (in_millimetres(self._one_survey(surveys[which], bounds, coarser / 2)) for which in ("earlier", "later"))
        checked = check_surveys(before, after, coarser)
        self.sources = []
        result = self._describe(checked) | dict(bounds=self._degrees_around(before), baseline_picture=self._baseline_picture(before),
                                               cell_m=round(float(coarser), 2))
        if checked.passed:
            self.aligned = after, before, checked
            result |= self._change_picture()
        return result

    # Satellite surveys of an Arctic bluff -------------------------------------------------------

    def start_bluff(self, path) -> dict:
        """The square to download around a drawn line, on the grid that all strips share. ready: it is here already."""
        ends = np.array(Transformer.from_crs(4326, STRIPS_EPSG, always_xy=True).transform(*np.array(path, float).T)).T
        if self.strips and np.abs(ends - self.strips["middle"]).max() <= STRIPS_HALF_M / 2:
            return dict(ready=True, window=None)
        middle = np.round((ends.min(axis=0) + ends.max(axis=0)) / 2 / STRIPS_CELL_M) * STRIPS_CELL_M
        self.strips = dict(middle=middle, days=[], surfaces=[], known={})
        west, south = middle - STRIPS_HALF_M
        return dict(ready=False, window=[float(v) for v in (west, south, west + 2 * STRIPS_HALF_M, south + 2 * STRIPS_HALF_M)])

    def forget_strips(self) -> dict:
        self.strips = None
        return {}

    def add_strip(self, day, heights, rows, columns, west, north, cell) -> dict:
        """One strip, cut to the square. day is such as "2017-08-02". Strips that show almost nothing are left out."""
        middle_east, middle_north = self.strips["middle"]
        right, down = ((west - middle_east + STRIPS_HALF_M) / STRIPS_CELL_M, (middle_north + STRIPS_HALF_M - north) / STRIPS_CELL_M)
        size = round(2 * STRIPS_HALF_M / STRIPS_CELL_M)
        if cell != STRIPS_CELL_M or right != round(right) or down != round(down) or min(right, down) < 0 or max(right + columns, down + rows) > size:
            raise FileError("This strip is on another grid.")
        whole = np.full((size, size), np.nan, np.float32)
        whole[round(down):round(down) + rows, round(right):round(right) + columns] = np.array(heights, np.float32).reshape(rows, columns)
        whole[np.abs(whole) > 9000] = np.nan
        if np.isfinite(whole).mean() >= LEAST_SEEN:
            frame = Frame(CRS.from_epsg(STRIPS_EPSG).to_wkt(), float(middle_east), float(middle_north))
            self.strips["surfaces"].append(Surface(whole, -STRIPS_HALF_M, STRIPS_HALF_M, STRIPS_CELL_M, frame, "WGS84 ellipsoid"))
            self.strips["days"].append(day)
        return {}

    def bluff_trend(self, path, on_progress=lambda fraction: None) -> dict:
        """How fast the bluff along a drawn line moved, in true metres."""
        surfaces, days, middle = self.strips["surfaces"], self.strips["days"], self.strips["middle"]
        longitude, latitude = Transformer.from_crs(STRIPS_EPSG, 4326, always_xy=True).transform(*middle)
        stretch = Proj(CRS.from_epsg(STRIPS_EPSG)).get_factors(longitude, latitude).meridional_scale
        local = np.array(Transformer.from_crs(4326, STRIPS_EPSG, always_xy=True).transform(*np.array(path, float).T)).T - middle
        found = bluff_trend(surfaces, [in_years(day) for day in days], local, 1 / stretch, self.strips["known"], on_progress)
        frame = surfaces[0].frame
        ends = np.array(found.lines).reshape(-1, 2) + (frame.origin_east, frame.origin_north)
        back = np.column_stack(Transformer.from_crs(STRIPS_EPSG, 4326, always_xy=True).transform(*ends.T))
        return dict(rate_m=found.rate_m, range_m=found.range_m, scatter_m=found.scatter_m, places=found.places, speeds_m=list(found.speeds_m),
                    days=[days[i] for i in found.used], moved_m=list(found.moved_m), surveys=len(days),
                    lines=back.reshape(-1, 2, 2).tolist(), left_out=[[days[i], why] for i, why in found.left_out])

    # Alignment ----------------------------------------------------------------------------

    def align(self, areas, on_progress=lambda fraction: None, undercut=False) -> dict:
        """areas: outlines of stable ground drawn over the scan, or None for all of it.
        undercut: a person says that ground which seems to be drawn twice is an undercut bank. It only counts between two scans,
        because only those can be compared in 3D."""
        self._need_scan()
        if self.baseline is None:
            raise FileError("Choose a baseline first.")
        self.aligned = self.pair = None
        scan = read_scan(self.scan_path, self.baseline.frame)
        stable = None if areas is None else [self._local(area) for area in areas]
        self.sources = None
        checked = align_and_check(scan, self.baseline, stable, self.baseline_is_scan, on_progress)
        # The report and a saved project carry these too.
        undercut = bool(undercut and self.baseline_is_scan)
        checked = without_drawn_twice(checked, self.scan_twice, undercut=undercut)
        checked = without_drawn_twice(checked, self.first_twice, "the first scan", undercut)
        checked = replace(checked, cautions=(*checked.cautions, *filter(None, (self.placed_words,))))
        result = self._describe(checked)
        if checked.passed:
            self.aligned = *prepare(scan, self.baseline, checked), checked
            result |= self._change_picture()
        return result

    @staticmethod
    def _describe(checked) -> dict:
        fit = checked.fit
        return dict(
            passed=checked.passed, reasons=list(checked.reasons), cautions=list(checked.cautions), relative_only=checked.relative_only,
            d_east=fit.pose.d_east, d_north=fit.pose.d_north, d_up=fit.pose.d_up, yaw_deg=fit.pose.yaw_deg,
            rms_m=fit.rms_m, held_out_rms_m=checked.held_out_rms_m,
            position_uncertainty_m=checked.position_uncertainty_m, stable_m2=checked.stable_m2,
            surveys=isinstance(checked, CheckedSurveys), overlap=checked.overlap, height_reference=fit.height_reference, note=fit.note,
        )

    # Measuring ----------------------------------------------------------------------------

    def _change_picture(self) -> dict:
        change = change_map(*self.aligned)
        later, baseline, checked = self.aligned
        surveys = isinstance(checked, CheckedSurveys)
        # Phone scans are small and hold hardly any water.
        water = metres_into_water(baseline, change) if surveys else np.zeros(change.heights.shape, np.float32)
        rows, columns = (np.flatnonzero(np.isfinite(change.heights).any(axis=axis)) for axis in (1, 0))
        top, left, cell = rows[0], columns[0], change.cell_size
        heights = change.heights[top:rows[-1] + 1, left:columns[-1] + 1]
        step = max(1, int(np.ceil(max(heights.shape) / MAX_PICTURE)))
        shown = heights[::step, ::step]
        known = np.isfinite(shown)
        wet = water[top:rows[-1] + 1, left:columns[-1] + 1][::step, ::step]
        dry = known & (wet == 0)
        # Full colour at a round number that covers nearly all of the change.
        scale = self._scale(shown[dry if dry.any() else known])
        part = np.clip(np.nan_to_num(shown) / scale, -1, 1)[..., None]
        colour = np.array(NO_CHANGE) + np.abs(part) * (np.where(part < 0, LOSS, GAIN) - np.array(NO_CHANGE))
        area = Surface(heights, change.west + left * cell, change.north - top * cell, cell, change.frame,
                       change.height_reference)
        seen = known * 255 * (1 - np.clip(wet / SHORE_FADE_M, 0, 1))
        result = dict(change_scale_m=float(scale), water=bool((known & (wet > 0)).any()),
                      picture=self._picture("change", np.dstack([colour, seen]), area))
        if surveys:
            # Drawn where it was lined up to, so that ground that did not move stays still when the two are faded.
            pose = checked.fit.pose
            lined_up = replace(later, west=later.west + pose.d_east, north=later.north + pose.d_north)
            result["later_picture"] = self._baseline_picture(lined_up, "later")
        else:
            # The aligned scan, on the baseline's grid and as smooth as the baseline, so the two dates look alike.
            before = baseline.heights[top:rows[-1] + 1, left:columns[-1] + 1]
            result["later_picture"] = self._baseline_picture(replace(area, heights=before + heights), "later")
        return result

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
        if isinstance(self.aligned[2], CheckedSurveys) and "no_edge" not in result:
            try:
                result["parts"] = self._parts(face_parts(*self.aligned, start, end))
            except AlignmentError as error:
                result["no_parts"] = str(error)
        return dict(section=self._section(start, end), **result)

    @staticmethod
    def _parts(parts) -> dict | None:
        return parts and dict(asdict(parts), undercut=bool(parts.undercut))

    def measure_another(self, line, bounds) -> dict:
        """Movement on a drawn line from the earlier survey to one more, whose files were just loaded as "later"."""
        self._need_alignment()
        _, first, checked = self.aligned
        if not isinstance(checked, CheckedSurveys):
            raise FileError("A history needs public surveys.")
        files = self.surveys["later"]
        self.new_surveys()
        coarser = max(self._check_files(files), checked.source_cell_m, LEAST_CELL_M)
        another = self._one_survey(files, bounds, first.cell_size)
        checked = check_surveys(first, another, coarser)
        if not checked.passed:
            raise AlignmentError(" ".join(checked.reasons))
        return asdict(face_retreat(another, first, checked, *self._local(line)))

    @staticmethod
    def clearest_step(history) -> dict:
        """history: what measure_another returned for each survey, in order of time."""
        step = clearest_step([Retreat(**one) for one in history])
        return dict(step=step and dict(zip(("index", "mean_m", "range_m"), step)))

    def find_moved(self) -> dict:
        """Every stretch of bank that clearly moved between two public surveys, with the lines across it."""
        self._need_alignment()
        if not isinstance(self.aligned[2], CheckedSurveys):
            raise FileError("Finding banks needs two public surveys.")
        found = moved_banks(*self.aligned)
        return dict(looked=found.looked, gone=found.gone, alone=found.alone, patchy=found.patchy, banks=[
            dict(foot=bank.foot, whole=asdict(bank.whole), most_m=bank.most_m, length_m=bank.length_m, moved_m=[moved for *_, moved in bank.places],
                 lines=self._lines_in_degrees([ends for *ends, _ in bank.places])) for bank in found.banks])

    def _lines_in_degrees(self, lines) -> list:
        frame = self.aligned[1].frame
        ends = np.array(lines).reshape(-1, 2) + (frame.origin_east, frame.origin_north)
        return np.column_stack(degrees(CRS.from_wkt(frame.crs)).transform(*ends.T)).reshape(-1, 2, 2).tolist()

    def follow_bank(self, path) -> dict:
        """Movement every 10 m along a drawn line. Only for two public surveys."""
        self._need_alignment()
        if not isinstance(self.aligned[2], CheckedSurveys):
            raise FileError("Following a bank needs two public surveys.")
        found = along_bank(*self.aligned, self._local(path))
        return dict(whole=asdict(found.whole), length_m=found.length_m, distance_m=list(found.distance_m),
                    places=[place and asdict(place) for place in found.places], parts=[self._parts(one) for one in found.parts], lines=self._lines_in_degrees(found.lines))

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
        For two public surveys also surveys: {earlier, later}, each with label, year, credit and height_reference.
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

    def open_site(self, paths) -> dict:
        """Several projects of one site, scanned on different days. Shows the newest, and keeps all for site_history."""
        projects = sorted((open_project(Path(path).read_bytes()) for path in paths), key=lambda project: project.scan_date)
        if any(isinstance(project.checked, CheckedSurveys) for project in projects):
            raise FileError("One of these compares two public surveys. Only projects made from scans can be opened together.")
        for before, after in zip(projects, projects[1:]):
            if before.scan_date == after.scan_date:
                raise FileError(f"Two of these projects are from {after.scan_date}. Choose one for each day.")
        newest = projects[-1]
        for project in projects:
            if not same_baseline(newest.baseline, project.baseline):
                raise FileError(f"The scans of {project.scan_date} and {newest.scan_date} were not compared with the same baseline, so "
                                "they cannot be shown together. Align one of them again, with the baseline of the other.")
        result = self._show(newest)
        self.site = projects
        return result | dict(dates=[project.scan_date for project in projects])

    def site_history(self, line) -> dict:
        """How far the edge on a drawn line had moved back on each day, and the clearest step between two of them."""
        if not self.site:
            raise FileError("Open several projects of one site first.")
        dates = edge_history([(p.scan, p.baseline, p.checked) for p in self.site], *self._local(line), self.aligned[1].frame)
        measured = [date for date in dates if not isinstance(date, str)]
        step = clearest_step(measured)
        return dict(years=[dict(source=dict(year=project.scan_date, label="Scan"), **(dict(refused=date) if isinstance(date, str) else asdict(date)))
                           for project, date in zip(self.site, dates)],
                    step=step and dict(zip(("index", "mean_m", "range_m"), step)))

    def open(self, path) -> dict:
        return self._show(open_project(Path(path).read_bytes()))

    def _show(self, project) -> dict:
        self.scan_path = self.first_path = self.baseline = self.pair = None
        self.model = self.placed_words = None
        self.site = []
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
            sources=[dict(role=str(s["role"]), name=str(s["name"])) for s in project.sources],
            about_surveys=project.surveys)

    # Shared -------------------------------------------------------------------------------

    def _need_scan(self):
        if self.scan_path is None:
            raise FileError("Choose a scan first.")

    def _need_area(self):
        """A baseline can be chosen once it is known where to look."""
        if self.model is None:
            self._need_scan()
        elif self.wide_bounds is None:
            raise FileError("Zoom in on the map to where the scan was made first.")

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
