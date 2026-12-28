// Results in plain words, for the report, the numbers file and the email about a refused scan. No page needed.

export const EMAIL = "hello@fluxatlas.ca";

const commas = (value, digits) => value.toLocaleString("en-CA", { minimumFractionDigits: digits, maximumFractionDigits: digits });

// A value and its 95% range, rounded no finer than the range deserves: 31776 ± 597 becomes 31,800, 31,200 to 32,400.
// A range that starts with a 1 keeps one more digit, because 2.7 ± 1.0 rounded to 3 would lose too much.
export function rounded(value, range) {
  const step = 10 ** Math.floor(Math.log10(Math.max(range / 2, 0.01)));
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

export const retreatWords = ({ mean_m, range_m }, thing = "edge") => finding(mean_m, range_m, "m", [
  (size) => `The ${thing} moved back ${size} m`, (size) => `The ${thing} moved forward ${size} m`, `No clear movement ${thing === "bank" ? "half way up the bank" : `of the ${thing}`}`]);

// How the foot and the top of a high bank moved between two surveys: { foot, top, height_m, undercut }, or nothing.
export function partsWords(parts) {
  if (!parts) return "";
  const part = ({ mean_m, range_m }) => `${mean_m < 0 ? "forward" : "back"} ${Math.abs(mean_m).toFixed(1)} ± ${range_m.toFixed(1)} m`;
  return `Near the foot, a fifth of the way up, it moved ${part(parts.foot)}. Near the top, four fifths of the way up, ${part(parts.top)}.` +
    (parts.undercut ? ` ${UNDERCUT}` : "");
}
const UNDERCUT = "The foot was cut back further than the top, so the bank is steeper now. The top may follow.";

// The same for the report, as a finding of its own. Only when the foot was cut back.
export const undercutFinding = (parts) => (parts?.undercut
  ? [{ headline: `The foot of the bank moved back ${rounded(parts.foot.mean_m, parts.foot.range_m).value} m, further than the top`, detail: partsWords(parts) }] : []);

// Now and then one place looks like this by chance, on 2 in 100 banks that never moved. So three are needed.
const LEAST_UNDERCUT = 3;
export function undercutPlaces({ parts = [], distance_m }) {
  const cut = parts.flatMap((one, i) => (one?.undercut ? [i] : []));
  if (cut.length < LEAST_UNDERCUT) return "";
  const most = cut.reduce((best, i) => (parts[i].foot.mean_m > parts[best].foot.mean_m ? i : best));
  const { mean_m, range_m } = parts[most].foot;
  return ` At ${cut.length} of ${parts.filter(Boolean).length} places the foot was cut back further than the top, by up to ${mean_m.toFixed(1)} ± ${range_m.toFixed(1)} m, ` +
    `${Math.round(distance_m[most])} m along the line. The bank is steeper there now, and the top may follow.`;
}

export const volumeWords = ({ net_m3, range_m3 }) => finding(net_m3, range_m3, "m³", [
  (size) => `${size} m³ of ground was gained`, (size) => `${size} m³ of ground was lost`, "No clear change in the amount of ground"]);

// A length of bank measured every 10 m: { whole, length_m, distance_m, places, lines }. A place is missing where no bank was found.
export function stretchWords({ whole, length_m, distance_m, places, parts }) {
  const clear = (place) => place && Math.abs(place.mean_m) > place.range_m;
  const { headline, detail } = retreatWords(whole, "bank");
  const measured = places.filter(Boolean);
  const back = measured.filter((place) => clear(place) && place.mean_m > 0).length;
  const forward = measured.filter((place) => clear(place) && place.mean_m < 0).length;
  const most = places.reduce((best, place, i) => (clear(place) && place.mean_m > (places[best]?.mean_m ?? 0) ? i : best), -1);
  const missing = places.length - measured.length;
  return {
    headline: `${headline}${clear(whole) ? " on average" : ""}, along ${Math.round(length_m)} m`, detail,
    more: `It clearly moved back at ${back} of ${measured.length} places${forward ? `, and forward at ${forward}` : ""}.` +
      (most >= 0 ? ` The most was ${places[most].mean_m.toFixed(1)} ± ${places[most].range_m.toFixed(1)} m, ${Math.round(distance_m[most])} m along the line.` : "") +
      (missing ? ` No bank was found on both dates at ${missing} more.` : "") + undercutPlaces({ parts, distance_m }),
  };
}

// water: whether water was found in both surveys. Some is missed, so the warning stays.
export const waterWords = (water) => (water ? "Water that both surveys show is left uncoloured. Any colour still on water means nothing." : "Colours over water mean nothing.");

export const patchyWords = (alone) => `Be careful: ${alone} other places look moved on their own, with no neighbours that did. ` +
  "Real retreat is mostly continuous, so this often means plants mistaken for ground, digging, or one poor survey.";

// Stretches of bank that the search found: { banks, looked, gone, alone, patchy }.
// headline and more are for the report.
export function movedFinding({ banks, looked, gone, alone, patchy }) {
  const feet = banks.filter(({ foot }) => foot).length;
  return {
    headline: banks.length ? `${banks.length === 1 ? "One stretch of bank" : `${banks.length} stretches of bank`} clearly moved` : "No stretch of bank clearly moved",
    detail: `${looked} steep places within about 500 m were measured.`,
    more: [feet && `At ${feet === 1 ? "one of them" : `${feet} of them`} it is the foot that was cut back, further than the top.`, gone >= 3 && `At ${gone} more places the later survey has no bank within reach. It may have moved over 15 m, or been dug away.`,
      patchy && patchyWords(alone)].filter(Boolean).join(" "),
  };
}

// The same for the report. speed is what yearly() says about the only stretch. With more than one, the report lists them.
export function movedInReport(found, speed) {
  const { headline, detail, more } = movedFinding(found);
  const [bank, another] = found.banks;
  if (!bank || another) return { headline, detail: [another ? "They are numbered on the map and listed below, the largest first." : detail, more].filter(Boolean).join(" ") };
  const { value, range } = rounded(Math.abs(bank.whole.mean_m), bank.whole.range_m);
  return {
    headline: `The ${bank.foot ? "foot of the bank was cut" : "bank moved"} ${bank.whole.mean_m > 0 ? "back" : "forward"} ${value} ± ${range} m`,
    detail: [`Average along about ${bank.length_m} m${speed ? `, or about ${speed.rate} m a year over ${speed.years} years. ${speed.care}` : "."}`, more].filter(Boolean).join(" "),
  };
}

// Choosing a stretch in the list measures across the place that moved most. The number of that stretch, or -1 for any other line.
export const whichWorst = (banks, line) => (line ? banks.findIndex(({ lines, moved_m, most_m }) =>
  lines[moved_m.indexOf(most_m)]?.flat().every((value, i) => Math.abs(value - line.flat()[i]) < 1e-7)) : -1);

export function movedWords(found) {
  const { headline, more } = movedFinding(found);
  const some = found.banks.length ? `${headline}. ${found.banks.length > 1 ? "The largest is first. " : ""}Choose one to see and measure it.`
    : `${headline}, among ${found.looked} steep places.`;
  return more ? `${some} ${more}` : some;
}

export const bankWords = ({ whole, most_m, length_m, foot }) => {
  const { value, range } = rounded(Math.abs(whole.mean_m), whole.range_m);
  return `${foot ? "Foot cut back" : whole.mean_m > 0 ? "Back" : "Forward"} ${value} ± ${range} m along about ${length_m} m, up to ${Math.abs(most_m).toFixed(1)} m`;
};

export const movedCsv = (banks) => csv([["bank", "latitude", "longitude", "moved_back_m", "bank_average_m", "low_95", "high_95", "measured"],
  ...banks.flatMap(({ whole, lines, moved_m, foot }, i) => lines.map(([start, end], k) => {
    const [longitude, latitude] = [0, 1].map((axis) => Number(((start[axis] + end[axis]) / 2).toFixed(7)));
    return [i + 1, latitude, longitude, moved_m[k], whole.mean_m, whole.mean_m - whole.range_m, whole.mean_m + whole.range_m, foot ? "a fifth of the way up" : "half way up"];
  }))]);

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
    const { mean_m, range_m, least_m, most_m, profiles, missed, parts } = retreat;
    rows.push(["edge_moved_back", mean_m, mean_m - range_m, mean_m + range_m, "m", `average of ${profiles} profiles; ${missed} more had no edge`],
      ...(parts ? [["foot", "a fifth of the way up"], ["top", "four fifths of the way up"]].map(([name, note]) =>
        [`${name}_moved_back`, parts[name].mean_m, parts[name].mean_m - parts[name].range_m, parts[name].mean_m + parts[name].range_m, "m", note]) : []),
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

export const stretchCsv = ({ distance_m, places, lines, parts = [] }) => csv([
  ["distance_along_m", "latitude", "longitude", "moved_back_m", "low_95", "high_95", "note",
    "foot_moved_back_m", "foot_low_95", "foot_high_95", "top_moved_back_m", "top_low_95", "top_high_95"],
  ...places.map((place, i) => {
    const [longitude, latitude] = [0, 1].map((axis) => Number(((lines[i][0][axis] + lines[i][1][axis]) / 2).toFixed(7)));
    return [distance_m[i], latitude, longitude, ...(place ? [place.mean_m, place.mean_m - place.range_m, place.mean_m + place.range_m, ""]
      : ["", "", "", "no bank found on both dates"]),
    ...["foot", "top"].flatMap((name) => { const one = parts[i]?.[name]; return one ? [one.mean_m, one.mean_m - one.range_m, one.mean_m + one.range_m] : ["", "", ""]; })];
  })]);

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
