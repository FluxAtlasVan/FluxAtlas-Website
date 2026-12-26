"""Reads scans and terrain, and converts their coordinates.

File formats and coordinate conversion live here so that fluxatlas_core stays free of them.
"""
import re
from dataclasses import replace

import laspy
import numpy as np
from fluxatlas_core import Frame, Sampler, Scan, Surface
from pyproj import CRS, Proj, Transformer
from pyproj.crs import ProjectedCRS
from pyproj.crs.coordinate_operation import UTMConversion
from scipy.ndimage import map_coordinates

MAX_POINTS = 8_000_000
CHUNK_POINTS = 1_000_000


class FileError(Exception):
    """A file cannot be used. The message says why, in plain language."""


def _horizontal(crs: CRS) -> CRS:
    return crs.sub_crs_list[0] if crs.is_compound else crs


def _in_metres(crs: CRS) -> bool:
    return crs.is_projected and all(axis.unit_name in ("metre", "meter") for axis in crs.axis_info)


def local_utm(geodetic: CRS, longitude: float) -> CRS:
    """The UTM zone for this longitude, on the same datum, so nothing shifts between datums."""
    zone = int((longitude + 180) // 6) % 60 + 1
    return ProjectedCRS(UTMConversion(zone), name=f"UTM zone {zone}N", geodetic_crs=geodetic)


def degrees(crs: CRS) -> Transformer:
    """Converts east, north in crs to longitude, latitude (WGS 84)."""
    return Transformer.from_crs(crs, 4326, always_xy=True)


def frame_near(crs: CRS, east: float, north: float) -> Frame:
    """A frame with a round origin, so local coordinates stay small and exact."""
    return Frame(crs.to_wkt(), float(round(east, -2)), float(round(north, -2)))


def terrain_crs(epsg) -> CRS:
    """The horizontal system of a GeoTIFF, from its EPSG code."""
    try:
        crs = _horizontal(CRS.from_epsg(int(epsg)))
    except Exception as error:
        raise FileError("The terrain file does not name a standard coordinate system (EPSG code).") from error
    if not _in_metres(crs):
        raise FileError("The terrain must use a projected coordinate system in metres.")
    return crs


# Versions of the North American datum. They sit centimetres to decimetres apart, by the same amount all over a site.
# The comparison of two surveys measures such an offset on the ground and removes it, so there they count as one.
SAME_DATUM = {"NAD83", "NAD83(NSRS2007)", "NAD83(2011)"}
METRES_PER_DEGREE = 111_195


def survey_crs(epsg) -> CRS:
    """The horizontal system of a public survey, which may also be in degrees."""
    crs = any_crs(epsg)
    if not crs.is_geographic:
        crs = terrain_crs(epsg)
    if crs.geodetic_crs.name not in SAME_DATUM:
        return crs
    nad83 = CRS.from_epsg(4269)
    return nad83 if crs.is_geographic else ProjectedCRS(crs.coordinate_operation, name=crs.name, geodetic_crs=nad83)


def any_crs(epsg) -> CRS:
    """The horizontal system of a picture or of lines, which may also be in degrees."""
    try:
        return _horizontal(CRS.from_epsg(int(epsg)))
    except Exception as error:
        raise FileError("The file does not name a standard coordinate system (EPSG code).") from error


def picture_for_map(pixels, west, north, across, down, crs: CRS):
    """Redraws a picture so that it fits the map, which stretches the ground towards the poles.

    pixels is rows x columns x 4, and west, north, across and down place it in crs. Returns the new
    pixels, and their west, south, east and north edges as longitude and latitude.
    """
    rows, columns = pixels.shape[:2]
    to_map = Transformer.from_crs(crs, 3857, always_xy=True)
    left, bottom, right, top = to_map.transform_bounds(west, north - rows * down, west + columns * across, north, densify_pts=41)
    cell = max((right - left) / columns, (top - bottom) / rows)
    wide, high = max(1, round((right - left) / cell)), max(1, round((top - bottom) / cell))
    # Exact positions on a coarse net, and straight lines between: far faster, and right to a fraction of a pixel.
    net_x, net_y = np.linspace(left, right, 65), np.linspace(top, bottom, 65)
    e, n = Transformer.from_crs(3857, crs, always_xy=True).transform(*np.meshgrid(net_x, net_y))
    x, y = left + (np.arange(wide) + 0.5) * (right - left) / wide, top - (np.arange(high) + 0.5) * (top - bottom) / high
    where = np.meshgrid((top - y) / (top - bottom) * 64, (x - left) / (right - left) * 64, indexing="ij")
    column = np.floor((map_coordinates(e, where, order=1) - west) / across).astype(np.int64)
    row = np.floor((north - map_coordinates(n, where, order=1)) / down).astype(np.int64)
    inside = (row >= 0) & (row < rows) & (column >= 0) & (column < columns)
    result = np.zeros((high, wide, 4), np.uint8)
    result[inside] = pixels[row[inside], column[inside]]
    west, south = degrees(CRS.from_epsg(3857)).transform(left, bottom)
    east, north = degrees(CRS.from_epsg(3857)).transform(right, top)
    return result, (west, south, east, north)


def terrain_surface(heights, west, north, cell, crs: CRS, height_reference, bounds) -> Surface:
    """Build a baseline from a grid of terrain heights.

    west and north are the outer edges of the grid. bounds is the area needed, as longitude and
    latitude (west, south, east, north). National grids such as NRCan's stretch and turn the
    ground (2.6% and 34 degrees in the western Arctic), which a rigid alignment cannot absorb.
    Those are resampled to UTM first.
    """
    heights = np.asarray(heights, np.float32).copy()
    heights[~np.isfinite(heights) | (np.abs(heights) > 9000)] = np.nan
    if not np.isfinite(heights).any():
        raise FileError("This terrain source has no data where the scan is.")
    rows, columns = heights.shape
    source_frame = frame_near(crs, west + columns * cell / 2, north - rows * cell / 2)
    source = Surface(heights, west - source_frame.origin_east, north - source_frame.origin_north,
                     cell, source_frame, height_reference)
    middle = (bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2
    scale = Proj(crs).get_factors(*middle)
    stretch = max(abs(scale.meridional_scale - 1), abs(scale.parallel_scale - 1))
    # UTM itself stretches by up to 0.001 and turns by a few degrees. Beyond that, "east" in the
    # result would not mean east.
    if stretch < 0.001 and abs(scale.meridian_convergence) < 5:
        return source

    # Finer than the source, because resampling at the same size blurs the ground.
    return _in_utm(source, crs, bounds, cell / 2)


def survey_surface(heights, west, north, cell, crs: CRS, height_reference, bounds, to_cell) -> Surface:
    """One of two surveys to compare. Always redrawn in UTM, so that both land on exactly the same grid."""
    heights = np.asarray(heights, np.float32).copy()
    heights[~np.isfinite(heights) | (np.abs(heights) > 9000)] = np.nan
    if not np.isfinite(heights).any():
        raise FileError("This survey has no heights here.")
    # Heights are read between cell centres, so half a cell would be lost all around, and a gap would open where two files
    # meet. One more row and column on each side, continuing the slope, closes it.
    heights = np.pad(heights, 1, mode="reflect", reflect_type="odd")
    west, north = west - cell, north + cell
    rows, columns = heights.shape
    frame = frame_near(crs, west + columns * cell / 2, north - rows * cell / 2)
    source = Surface(heights, west - frame.origin_east, north - frame.origin_north, cell, frame, height_reference)
    return _in_utm(source, crs, bounds, to_cell)


def joined(tiles) -> Surface:
    """One survey that came as several files. Where two overlap, the first counts."""
    heights = tiles[0].heights
    for tile in tiles[1:]:
        heights = np.where(np.isfinite(heights), heights, tile.heights)
    return replace(tiles[0], heights=heights)


def _in_utm(source: Surface, crs: CRS, bounds, cell) -> Surface:
    source_frame = source.frame
    middle = (bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2
    utm = local_utm(crs.geodetic_crs, middle[0])
    to_utm = Transformer.from_crs(4326, utm, always_xy=True)
    corner_e, corner_n = to_utm.transform([bounds[0], bounds[0], bounds[2], bounds[2]],
                                          [bounds[1], bounds[3], bounds[1], bounds[3]])
    left, top = np.floor(min(corner_e)), np.ceil(max(corner_n))
    across = int(np.ceil((max(corner_e) - left) / cell))
    down = int(np.ceil((top - min(corner_n)) / cell))
    east, north_ = np.meshgrid(left + (np.arange(across) + 0.5) * cell, top - (np.arange(down) + 0.5) * cell)
    to_source = Transformer.from_crs(utm, crs, always_xy=True)
    e, n = to_source.transform(east.ravel(), north_.ravel())
    sampled = Sampler(source).heights_at(e - source_frame.origin_east, n - source_frame.origin_north)
    if not np.isfinite(sampled).any():
        raise FileError("This terrain source has no data where the scan is.")
    frame = frame_near(utm, left + across * cell / 2, top - down * cell / 2)
    return Surface(sampled.reshape(down, across).astype(np.float32), left - frame.origin_east,
                   top - frame.origin_north, cell, frame, source.height_reference)


def read_baseline(grid_path, header_path) -> Surface:
    """Read an ENVI grid (.bin with .hdr) of heights in metres, as used for the drone surface."""
    header = open(header_path, encoding="utf-8", errors="replace").read()

    def field(name, pattern=r"([^\n]+)"):
        found = re.search(rf"^{name}\s*=\s*{pattern}", header, re.MULTILINE)
        if not found:
            raise FileError(f'The baseline header has no "{name}".')
        return found[1].strip()

    kinds = {"4": "f4", "5": "f8"}
    kind, order = field("data type"), field("byte order")
    if kind not in kinds or order not in "01" or field("bands") != "1" or field("header offset") != "0":
        raise FileError("The baseline must be a single band of decimal heights with no extra header.")
    rows, columns = int(field("lines")), int(field("samples"))
    heights = np.fromfile(grid_path, ("<" if order == "0" else ">") + kinds[kind])
    if heights.size != rows * columns:
        raise FileError("The baseline grid and its header do not belong together: the sizes differ.")
    heights = heights.reshape(rows, columns).astype(np.float32)
    missing = re.search(r"^data ignore value\s*=\s*(\S+)", header, re.MULTILINE)
    if missing:
        heights[heights == np.float32(missing[1])] = np.nan
    heights[heights < -1000] = np.nan

    info = [part.strip() for part in field("map info", r"\{([^}]*)\}").split(",")]
    first_column, first_row, west, north, cell, cell_north = map(float, info[1:7])
    if (first_column, first_row) != (1, 1) or cell != cell_north or "rotation" in " ".join(info).lower():
        raise FileError("The baseline must have square, unrotated cells placed by the top-left corner.")
    crs = CRS.from_wkt(field("coordinate system string", r"\{(.*)\}"))
    horizontal = _horizontal(crs)
    if not _in_metres(horizontal):
        raise FileError("The baseline must use a projected coordinate system in metres.")
    vertical = crs.sub_crs_list[1].name if crs.is_compound else "not stated in the baseline file"

    frame = frame_near(horizontal, west + columns * cell / 2, north - rows * cell / 2)
    return Surface(heights, west - frame.origin_east, north - frame.origin_north, cell, frame, vertical)


def _open_scan(path):
    """Opens a LAS file and returns the reader with its horizontal system."""
    reader = laspy.open(path)
    crs = reader.header.parse_crs()
    if crs is None:
        raise FileError(
            "The scan does not say where it is: it has no coordinate system. "
            "Export it again from the scanning app as a georeferenced LAS file."
        )
    crs = _horizontal(crs)
    if not crs.is_geographic and not _in_metres(crs):
        raise FileError("The scan must use longitude and latitude, or projected metres.")
    return reader, crs


def thinning(points: int) -> int:
    """1 to use every point, 2 for every 2nd, and so on."""
    return max(1, -(-points // MAX_POINTS))


def scan_frame(path) -> Frame:
    """A true-scale frame around the scan, for showing it before a baseline is chosen."""
    try:
        reader, crs = _open_scan(path)
    except laspy.errors.LaspyException as error:
        raise FileError(f"The scan is not a readable LAS file ({error}).") from error
    with reader:
        middle = (np.asarray(reader.header.mins) + np.asarray(reader.header.maxs))[:2] / 2
    if not np.any(middle):
        raise FileError("The scan has no real coordinates: they are all zero.")
    if crs.is_projected:
        return frame_near(crs, *middle)
    utm = local_utm(crs, middle[0])
    return frame_near(utm, *Transformer.from_crs(crs, utm, always_xy=True).transform(*middle))


def read_scan(path, frame: Frame, colours=False):
    """Read a LAS file into the given frame. With colours, also returns (n, 3) bytes, or None.

    Of a very large file only every 2nd, 3rd... point is kept, so that it fits in memory.
    """
    try:
        reader, source = _open_scan(path)
        with reader:
            # always_xy: longitude or east first, whatever order the systems declare.
            convert = Transformer.from_crs(source, CRS.from_wkt(frame.crs), always_xy=True)
            total = reader.header.point_count
            step = thinning(total)
            count = len(range(0, total, step))
            points = np.empty((count, 3), np.float32)
            has_colour = colours and "red" in reader.header.point_format.dimension_names
            rgb = np.empty((count, 3), np.uint16) if has_colour else None
            start = seen = 0
            for chunk in reader.chunk_iterator(CHUNK_POINTS):
                read = len(chunk)
                chunk = chunk[-seen % step::step]
                seen += read
                east, north = convert.transform(np.asarray(chunk.x), np.asarray(chunk.y))
                part = slice(start, start + len(chunk))
                points[part, 0] = east - frame.origin_east
                points[part, 1] = north - frame.origin_north
                points[part, 2] = chunk.z
                if has_colour:
                    rgb[part] = np.column_stack([chunk.red, chunk.green, chunk.blue])
                start += len(chunk)
    except laspy.errors.LaspyException as error:
        raise FileError(f"The scan is not a readable LAS file ({error}).") from error
    if seen != total:
        raise FileError(f"The scan is incomplete: {seen:,} of {total:,} points were found.")
    try:
        # LAS files from phones do not say which height reference they use.
        scan = Scan(points, frame, "unknown")
    except ValueError as error:
        raise FileError(f"The scan cannot be used here. {error}") from error
    if not colours:
        return scan
    if rgb is not None:
        rgb = (rgb // 257 if rgb.max() > 255 else rgb).astype(np.uint8)
        rgb = rgb if rgb.any() else None
    return scan, rgb
