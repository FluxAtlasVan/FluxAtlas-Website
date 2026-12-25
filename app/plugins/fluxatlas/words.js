// Results in plain words, for the report, the numbers file and the email about a refused scan. No page needed.

export const EMAIL = "hello@fluxatlas.ca";

const commas = (value, digits) => value.toLocaleString("en-CA", { minimumFractionDigits: digits, maximumFractionDigits: digits });

// A value and its 95% range, rounded no finer than the range deserves: 31776 ± 597 becomes 31,800, 31,200 to 32,400.
export function rounded(value, range) {
  const step = 10 ** Math.floor(Math.log10(Math.max(range, 0.01)));
  const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  const say = (v) => commas(Math.round(v / step) * step + 0, digits);
  return { value: say(value), low: say(value - range), high: say(value + range), range: say(range) };
}

// One sentence of result and one of certainty. clear is false when the change could be nothing.
function finding(value, range, unit, [up, down, nothing]) {
  const clear = Math.abs(value) > range;
  const size = rounded(Math.abs(value), range);
  return clear
    ? { clear, headline: (value > 0 ? up : down)(size.value), detail: `Most likely between ${size.low} and ${size.high} ${unit}.` }
    : { clear, headline: nothing, detail: `Any change is too small to tell from the margin of error, which is ${size.range} ${unit}.` };
}

export const retreatWords = ({ mean_m, range_m }) => finding(mean_m, range_m, "m", [
  (size) => `The edge moved back ${size} m`, (size) => `The edge moved forward ${size} m`, "No clear movement of the edge"]);

export const volumeWords = ({ net_m3, range_m3 }) => finding(net_m3, range_m3, "m³", [
  (size) => `${size} m³ of ground was gained`, (size) => `${size} m³ of ground was lost`, "No clear change in the amount of ground"]);

// Spreadsheets run text that starts with these, so it is quoted. Numbers are left alone.
function cell(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "number") return String(value);
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
export const csv = (rows) => `\ufeff${rows.map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`; // the mark keeps ² and ³ readable in Excel

export function numbersCsv({ day, baseline, baselineDay, checked, results: { volume, retreat } }) {
  const rows = [["item", "value", "low_95", "high_95", "unit", "note"],
    ["scan_date", day], ["baseline", baseline], ["baseline_date", baselineDay]];
  if (retreat && !retreat.no_edge) {
    const { mean_m, range_m, least_m, most_m, profiles, missed } = retreat;
    rows.push(["edge_moved_back", mean_m, mean_m - range_m, mean_m + range_m, "m", `average of ${profiles} profiles; ${missed} more had no edge`],
      ["edge_moved_back_least", least_m, , , "m", "smallest single profile"], ["edge_moved_back_most", most_m, , , "m", "largest single profile"]);
  }
  if (volume) {
    const { net_m3, range_m3, area_m2, covered, steep } = volume;
    rows.push(["volume_change", net_m3, net_m3 - range_m3, net_m3 + range_m3, "m³", "negative means ground was lost"],
      ["volume_area", area_m2, , , "m²"], ["volume_outline_measured", covered, , , "share of 1"],
      ["volume_steeper_than_45_degrees", steep, , , "share of 1"]);
  }
  rows.push(["check", "passed", , , , "limits are provisional"],
    ["alignment_east", checked.d_east, , , "m"], ["alignment_north", checked.d_north, , , "m"],
    ["alignment_up", checked.d_up, , , "m", checked.note], ["alignment_turn", checked.yaw_deg, , , "degrees", "counterclockwise"],
    ["misfit_best_60_percent", checked.rms_m, , , "m"], ["misfit_on_ground_left_out", checked.held_out_rms_m, , , "m"],
    ["likely_sideways_error_at_edge", checked.position_uncertainty_m, , , "m", "one standard deviation"],
    ["stable_ground_used", checked.stable_m2, , , "m²"], ["height_reference", checked.height_reference]);
  return csv(rows);
}

export const sectionCsv = ({ distance_m, before_m, after_m }) => csv([["distance_m", "baseline_height_m", "scan_height_m"],
  ...distance_m.map((d, i) => [d, before_m[i], after_m[i]])]);

// An email the client can read before sending. It must not hold names, places or positions.
export function refusalEmail(result) {
  const body = ["What were you trying to measure?", "", "", "---- From FluxAtlas. Delete anything you do not want to share. ----",
    "Refused because:", ...result.reasons.map((reason) => `- ${reason}`),
    `Misfit: ${result.rms_m.toFixed(3)} m. On ground left out: ${result.held_out_rms_m.toFixed(3)} m.`,
    `Position uncertainty: ${result.position_uncertainty_m.toFixed(2)} m. Stable ground: ${result.stable_m2.toFixed(0)} m².`,
    `Baseline was a phone scan: ${result.relative_only ? "yes" : "no"}.`,
    "No scan, file name or location is included."].join("\r\n");
  return `mailto:${EMAIL}?subject=${encodeURIComponent("A scan that was refused")}&body=${encodeURIComponent(body)}`;
}

// What the 3D comparison found, in one or two sentences.
export function comparisonWords({ compared, changed, most_lost_m, most_gained_m }) {
  const percent = (share) => (share > 0 && share < 0.01 ? "under 1%" : `${Math.round(100 * share)}%`);
  const most = [most_lost_m && `${(100 * most_lost_m).toFixed(0)} cm lost`, most_gained_m && `${(100 * most_gained_m).toFixed(0)} cm gained`]
    .filter(Boolean).join(", and ");
  return (changed ? `Clear change on ${percent(changed)} of the surface. At most about ${most}.` : "No clear change.") +
    (compared < 0.95 ? ` ${percent(1 - compared)} of the first scan could not be compared, because the later scan has no matching surface within 2 m.` : "");
}

// For someone who came from a place on the globe: a warning when the scan is somewhere else, or "".
export function distanceWords([longitude, latitude], [west, south, east, north]) {
  const rad = Math.PI / 180;
  const [lng, lat] = [(west + east) / 2, (south + north) / 2];
  const half = Math.sin((lat - latitude) * rad / 2) ** 2 +
    Math.cos(lat * rad) * Math.cos(latitude * rad) * Math.sin((lng - longitude) * rad / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.sqrt(half));
  if (km < 2) return "";
  return ` This scan is ${km < 10 ? km.toFixed(1) : Math.round(km).toLocaleString("en-CA")} km from the place you were viewing.`;
}
