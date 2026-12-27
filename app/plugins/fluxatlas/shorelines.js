// Lines of where the shore or cliff edge was in different years: opened from a file, traced on a photo, or taken
// from the yearly satellite lines in satellite-shores.js. Also how far apart they are along a line drawn across them.
// Nothing here touches the page, so it can be tested without a browser. shore-panel.js has the buttons.

const YEAR_MS = 365.2425 * 86_400_000;
const LARGEST_GAP_M = 60; // between points that belong to one line. CoastSat works from 10 to 30 m pixels.
const SLANTED = 30; // degrees. At this slant a movement looks 15% larger than it is, and beyond it much more.
const UNCLEAR_M = 5; // a line that crosses more than once within this distance still has one clear position

// Metres per degree of longitude and latitude on the WGS 84 ellipsoid. Right to 0.1% within a few kilometres.
export function metresPerDegree(latitude) {
  const [a, e2, rad] = [6_378_137, 0.00669437999, Math.PI / 180];
  const w = 1 - e2 * Math.sin(latitude * rad) ** 2;
  return [(a / Math.sqrt(w)) * Math.cos(latitude * rad) * rad, ((a * (1 - e2)) / w ** 1.5) * rad];
}

// Years and parts of years, such as 2015.5, from "2015", 2015 or "2015-07-02 10:30:00".
export function decimalYear(value) {
  if (/^\d{4}(\.\d+)?$/.test(String(value))) return Number(value) + (String(value).includes(".") ? 0 : 0.5); // the middle of it
  const time = Date.parse(String(value).trim().replace(" ", "T").replace(/^(\d{4}-\d\d-\d\d)$/, "$1T00:00"));
  if (!Number.isFinite(time)) return null;
  const year = new Date(time).getFullYear();
  return year + (time - new Date(year, 0, 1)) / YEAR_MS;
}

const DATE_NAMES = ["date", "dates", "datetime", "acquired", "timestamp", "year"];
const refuse = (refused) => ({ refused });

// Reads GeoJSON. Returns { epsg, lines: [{ date, when, parts }] } with coordinates as they are in the file.
// Dates come from a field named like those above, which is how CoastSat and most mapping programs write them.
export function readLines(text) {
  let data;
  try { data = JSON.parse(text); } catch { return refuse("This is not a GeoJSON file."); }
  const features = data?.type === "FeatureCollection" ? data.features : data?.type === "Feature" ? [data] : null;
  if (!Array.isArray(features)) return refuse("This is not a GeoJSON file of lines.");
  const system = String(data.crs?.properties?.name ?? "");
  const epsg = /CRS84|^$/.test(system) ? 4326 : Number(system.match(/(\d{4,6})$/)?.[1]);
  if (!epsg) return refuse(`The file uses a coordinate system we do not know: ${system.slice(0, 60)}.`);
  const lines = [];
  let undated = 0;
  for (const { geometry, properties } of features) {
    const parts = { LineString: (c) => [c], MultiLineString: (c) => c, MultiPoint: (c) => [c],
      Polygon: (c) => c, MultiPolygon: (c) => c.flat() }[geometry?.type]?.(geometry.coordinates);
    if (!parts) continue;
    const field = Object.keys(properties ?? {}).find((name) => DATE_NAMES.includes(name.toLowerCase()));
    const when = field ? decimalYear(properties[field]) : null;
    if (when === null) { undated++; continue; }
    lines.push({ date: String(properties[field]).slice(0, 10), when, points: geometry.type === "MultiPoint",
      parts: parts.map((part) => part.map(([x, y]) => [x, y])) });
  }
  if (!lines.length) return refuse(undated ? "None of the lines has a date. Each needs a field named date or year." : "There are no lines in this file.");
  return { epsg, lines, undated };
}

// Joins loose points, in order, into lines. A jump starts a new one.
export function joinPoints(points) {
  const parts = [];
  for (const point of points) {
    const last = parts.at(-1)?.at(-1);
    const [east, north] = metresPerDegree(point[1]);
    if (last && Math.hypot((point[0] - last[0]) * east, (point[1] - last[1]) * north) <= LARGEST_GAP_M) parts.at(-1).push(point);
    else parts.push([point]);
  }
  return parts.filter(({ length }) => length > 1);
}

// Where parts cross the line from start to end: { metres } from its start, and { slant }, the angle in degrees
// away from crossing squarely.
export function crossings(parts, [start, end]) {
  const [east, north] = metresPerDegree(start[1]);
  const flat = ([x, y]) => [(x - start[0]) * east, (y - start[1]) * north];
  const [ex, ey] = flat(end);
  const length = Math.hypot(ex, ey);
  const found = [];
  for (const part of parts) {
    let before;
    for (const point of part) {
      const [x, y] = flat(point);
      // Distance along the drawn line, and to its left.
      const now = [(x * ex + y * ey) / length, (y * ex - x * ey) / length];
      if (before && (before[1] <= 0) !== (now[1] <= 0)) {
        const along = before[0] + ((now[0] - before[0]) * before[1]) / (before[1] - now[1]);
        const slant = (Math.atan2(Math.abs(now[0] - before[0]), Math.abs(now[1] - before[1])) * 180) / Math.PI;
        if (along >= 0 && along <= length) found.push({ metres: along, slant });
      }
      before = now;
    }
  }
  return found.sort((a, b) => a.metres - b.metres);
}

// 97.5% points of Student's t for 1 to 10 degrees of freedom. Beyond that, a formula right to 0.01.
const T = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228];
const spread = (freedom) => T[freedom - 1] ?? 1.96 + 2.4 / freedom + 3 / freedom ** 2;

// The straight line through positions over time, in metres a year. Its range needs three dates or more.
export function trend(rows) {
  const [when, where] = [mean(rows, "when"), mean(rows, "metres")];
  const across = rows.reduce((sum, r) => sum + (r.when - when) ** 2, 0);
  if (!across) return null; // all on one date
  const rate = rows.reduce((sum, r) => sum + (r.when - when) * (r.metres - where), 0) / across;
  if (rows.length < 3) return { rate, range: null };
  const left = rows.reduce((sum, r) => sum + (r.metres - where - rate * (r.when - when)) ** 2, 0);
  return { rate, range: spread(rows.length - 2) * Math.sqrt(left / (rows.length - 2) / across) };
}

const mean = (items, name) => items.reduce((sum, item) => sum + item[name], 0) / items.length;

// How the lines moved along one drawn across them, from land towards water: back is towards the land.
// Returns { rows, unclear, change, years, rate, range }, or { refused }.
export function movement(lines, across) {
  const [rows, unclear] = [[], []];
  for (const date of new Set(lines.map((line) => line.date))) {
    const group = lines.filter((line) => line.date === date);
    const found = crossings(group.flatMap(({ parts }) => parts), across);
    if (!found.length) continue;
    // Which of several crossings is the shore cannot be known, so that date is left out.
    if (found.at(-1).metres - found[0].metres > UNCLEAR_M) unclear.push(date);
    else rows.push({ date, when: group[0].when, metres: mean(found, "metres"), slant: mean(found, "slant") });
  }
  rows.sort((a, b) => a.when - b.when);
  const left = unclear.length ? ` ${unclear.length} crossed it more than once, so ${unclear.length === 1 ? "it was" : "they were"} left out.` : "";
  if (rows.length < 2) return refuse(`The line you drew must cross lines from at least two dates.${left}`);
  const fit = trend(rows);
  if (!fit) return refuse("The lines it crosses are all from the same date.");
  const [first, last] = [rows[0], rows.at(-1)];
  const slants = rows.map(({ slant }) => slant).sort((a, b) => a - b);
  const slant = slants[Math.floor(slants.length / 2)];
  if (slant > SLANTED) {
    return refuse(`The line you drew meets the shore at a slant (${slant.toFixed(0)}° from square), which makes any movement look larger. Draw it square to the shore.`);
  }
  return { rows, unclear, change: last.metres - first.metres, years: last.when - first.when, ...fit };
}

// A line put back where it belongs, when its photo is out of place by { east, north } metres. See photo-match.js.
// A drone photo can also be turned and of the wrong size: first the line is turned clockwise by turn degrees and enlarged about
// point. See photo-fit.js.
export function putBack(line, { east, north, turn = 0, larger = 1, point = [0, 0] }) {
  const [c, s] = [Math.cos, Math.sin].map((f) => larger * f((turn * Math.PI) / 180));
  return { ...line, movedEast: -east, movedNorth: -north, ...(turn && { turned: turn }), parts: line.parts.map((part) => part.map(([lng, lat]) => {
    if (!turn && larger === 1) {
      const [perLng, perLat] = metresPerDegree(lat);
      return [lng - east / perLng, lat - north / perLat];
    }
    const [perLng, perLat] = metresPerDegree(point[1]);
    const [e, n] = [(lng - point[0]) * perLng, (lat - point[1]) * perLat];
    return [point[0] + (c * e + s * n - east) / perLng, point[1] + (c * n - s * e - north) / perLat];
  })) };
}

// The client's own lines, in the plain form that CoastSat, QGIS and others read.
export function linesFile(lines) {
  return JSON.stringify({ type: "FeatureCollection", features: lines.map(({ date, name, parts, movedEast, movedNorth }) =>
    ({ type: "Feature", properties: { date, source: name,
      ...(movedEast !== undefined && { moved_east_m: Number(movedEast.toFixed(2)), moved_north_m: Number(movedNorth.toFixed(2)) }) },
    geometry: { type: "MultiLineString", coordinates: parts } })) });
}

export const say = (metres) => (Math.abs(metres) < 10 ? metres.toFixed(1) : metres.toFixed(0));

// One sentence about a movement.
export function movementWords({ rows, change, years, rate, range }) {
  const way = (metres) => (metres < 0 ? "back towards the land" : "out towards the water");
  const from = `From ${rows[0].date} to ${rows.at(-1).date}`;
  if (range === null) {
    return `${from} the line moved ${say(Math.abs(change))} m ${way(change)}, ${Math.abs(rate).toFixed(2)} m a year. ` +
      "Two dates cannot show how certain that is.";
  }
  const dates = `${rows.length} dates over ${years.toFixed(0)} years`;
  if (Math.abs(rate) <= range) return `${from}: no steady movement that these lines can show (${dates}, ${rate.toFixed(2)} ± ${range.toFixed(2)} m a year).`;
  return `${from} the line moved ${way(rate)} by ${Math.abs(rate).toFixed(2)} ± ${range.toFixed(2)} m a year (${dates}).`;
}
