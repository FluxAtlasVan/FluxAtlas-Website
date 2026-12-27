// One bank in every public survey of the place, or in all scans of a site: where it was on each date, as a sentence, a chart,
// a table and a file.
import { inYears, rateWords, surveyName } from "./survey-pair.js";
import { csv, rounded } from "./words.js";

export const [WIDTH, HEIGHT, LEFT, RIGHT, TOP, BOTTOM] = [340, 170, 40, 14, 10, 24];
export const COLOURS = { back: "#d02f30", forward: "#2370cd", unclear: "#8a9299" };

const clear = ({ mean_m, range_m }) => Math.abs(mean_m) > range_m;
const way = (metres) => (metres > 0 ? "back" : "forward");
export const sized = (mean, range) => { const { value, range: about } = rounded(Math.abs(mean), range); return `${value} ± ${about} m`; };

// One answer per year, in order of time. When a year has several surveys, the first that could be measured counts.
export function perYear(answers) {
  const years = new Map();
  for (const answer of answers) {
    const { year } = answer.source;
    if (!years.has(year) || (years.get(year).refused && !answer.refused)) years.set(year, answer);
  }
  return [...years.values()].sort((a, b) => a.source.year.localeCompare(b.source.year));
}

// The baseline that all scans of a site were compared with. Public surveys start their name with the year.
export const siteBaseline = ({ baseline_name, baseline_date }) =>
  ({ label: baseline_name, year: baseline_date || baseline_name.match(/^(\d{4}) · /)?.[1] || "" });

const start = (first) => first.year || "the baseline";

// history is { first, years, step, scans }: the first survey, what perYear gave, and the clearest step among the measured
// years. scans is true for scans of one site: first is then their baseline, and each year a day such as "2026-07-01".
export function historyWords({ first, years, step, scans }) {
  const [bank, survey] = scans ? ["edge", "scan"] : ["bank", "survey"];
  const measured = years.filter(({ refused }) => !refused);
  const left = years.filter(({ refused }) => refused);
  const without = (scans && measured.length ? ` Every day is measured at the same ${measured[0].profiles} places along 10 m of edge.` : "") + (left.length ? ` Not measured: ${left.map(({ source }) => source.year).join(", ")}. The table says why.` : "");
  if (!measured.length) return (scans ? `The edge could not be measured on any day.${without}`
    : `No other survey could be compared with ${first.year} here. Another earlier survey may work.${without}`);
  const last = measured.at(-1);
  const total = clear(last) ? `From ${start(first)} to ${last.source.year} the ${bank} moved ${way(last.mean_m)} ${sized(last.mean_m, last.range_m)}.`
    : `From ${start(first)} to ${last.source.year} the ${bank} did not clearly move.`;
  if (measured.length < 2) return total + without;
  // When all later surveys agree with each other, the first one may be what is wrong.
  const [next] = measured;
  const early = clear(last) && Math.abs(last.mean_m - next.mean_m) < Math.abs(last.mean_m) / 2;
  if (early && !step?.index) {
    const soFar = `${total} Most of that shows between ${start(first)} and ${next.source.year}, so it rests on `;
    return soFar + (scans ? `the baseline alone. The movement between scans is surer.${without}`
      : `the survey of ${first.year} alone. Try a later one as the earlier survey.${without}`);
  }
  const rate = rateWords(last, { earlier: first, later: last.source });
  if (!step) return total + rate + without;
  const since = step.index ? measured[step.index - 1].source.year : start(first);
  const until = measured[step.index].source.year;
  // No other survey can confirm a step next to the first or the last one.
  const alone = !step.index ? ` It rests on ${scans ? "the baseline" : `the survey of ${first.year}`} alone.`
    : step.index === measured.length - 1 ? ` It rests on the ${survey} of ${until} alone.` : "";
  return `${total}${rate} The clearest step was ${sized(step.mean_m, step.range_m)} ${way(step.mean_m)}, between ${since} and ${until}.${alone}${without}`;
}

const says = (answer) => (answer.refused ? answer.refused : `${way(answer.mean_m)} ${sized(answer.mean_m, answer.range_m)}${clear(answer) ? "" : ", too close to tell"}`);

// A whole year is a number in the file, and a day is text.
const cell = (when) => (/^\d{4}$/.test(when) ? Number(when) : when);
const comparedWith = (scans) => (scans ? "the baseline that the scans are compared with" : "the survey that the others are compared with");

export const historyFile = ({ first, scans }) => `${scans ? "edge-on-every-day" : `bank-since-${first.year}`}.csv`;
export const historyCsv = ({ first, years, scans }) => csv([[scans ? "day" : "year", "survey", "moved_back_m", "low_95", "high_95", "note"],
  [cell(first.year), surveyName(first), 0, "", "", comparedWith(scans)],
  ...years.map(({ source, refused, mean_m, range_m }) => [cell(source.year), surveyName(source),
    ...(refused ? ["", "", "", refused] : [mean_m, mean_m - range_m, mean_m + range_m, ""])])]);

export function drawn(name, attributes = {}, text) {
  const made = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) made.setAttribute(key, value);
  if (text !== undefined) made.textContent = text;
  return made;
}

function chart({ first, years, scans }) {
  const measured = years.filter(({ refused }) => !refused);
  // The baseline of scans may have no known date, or be so old that the days would be squeezed together.
  const [oldest, newest] = [measured[0], measured.at(-1)].map(({ source }) => inYears(source.year));
  const dated = scans ? oldest - inYears(first.year) <= 1.5 * (newest - oldest) : true;
  const from = dated ? first : measured[0].source;
  const [since, until] = [from, measured.at(-1).source].map(({ year }) => inYears(year));
  const [low, high] = [Math.min(-0.5, ...measured.map((m) => m.mean_m - m.range_m)), Math.max(0.5, ...measured.map((m) => m.mean_m + m.range_m))];
  const x = (year) => LEFT + 8 + ((year - since) / (until - since || 1)) * (WIDTH - LEFT - RIGHT - 8);
  const y = (metres) => TOP + ((high - metres) / (high - low)) * (HEIGHT - TOP - BOTTOM);
  const svg = drawn("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, role: "img", "aria-label": "How far it had moved back on each date. The table has the same numbers." });
  const step = [0.5, 1, 2, 5, 10, 20, 50, 100].find((size) => (high - low) / size <= 5) ?? 200;
  for (let m = Math.ceil(low / step) * step; m <= high; m += step) {
    svg.append(drawn("line", { class: m === 0 ? "hair" : "grid", x1: LEFT, x2: WIDTH - RIGHT, y1: y(m), y2: y(m) }),
      drawn("text", { x: LEFT - 5, y: y(m) + 4, "text-anchor": "end" }, String(m)));
  }
  if (dated) svg.append(drawn("circle", { cx: x(since), cy: y(0), r: 4, fill: "none", stroke: COLOURS.unclear, "stroke-width": 2 }));
  for (const answer of measured) {
    const colour = COLOURS[clear(answer) ? way(answer.mean_m) : "unclear"];
    const at = x(inYears(answer.source.year));
    const mark = drawn("g");
    mark.append(drawn("title", {}, `${answer.source.year}: ${says(answer)}`),
      drawn("rect", { x: at - 10, y: TOP, width: 20, height: HEIGHT - TOP - BOTTOM, fill: "transparent" }),
      drawn("line", { x1: at, x2: at, y1: y(answer.mean_m - answer.range_m), y2: y(answer.mean_m + answer.range_m), stroke: colour, "stroke-width": 2, "stroke-opacity": 0.6 }),
      drawn("circle", { cx: at, cy: y(answer.mean_m), r: 4, fill: colour }));
    svg.append(mark);
  }
  // Years closer than their labels are wide share one.
  let right = -Infinity;
  for (const { year } of [from, ...measured.map(({ source }) => source)]) {
    const at = Math.min(x(inYears(year)), scans ? WIDTH - 24 : WIDTH);
    if (at - right < (scans ? 54 : 30)) continue;
    svg.append(drawn("text", { x: at, y: HEIGHT - 6, "text-anchor": "middle" }, year.slice(0, 7)));
    right = at;
  }
  return svg;
}

function table({ first, years, scans }) {
  const made = document.createElement("table");
  const row = (year, text) => {
    const line = made.insertRow();
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = year;
    line.append(name);
    line.insertCell().textContent = text;
  };
  row(first.year || "Baseline", comparedWith(scans));
  for (const answer of years) row(answer.source.year, says(answer));
  return made;
}

export const historyKey = (scans) => `Metres moved back since the ${scans ? "baseline" : "first survey"}, with 95% ranges. Red clearly moved back, blue clearly forward, grey is too close to tell.`;

export function drawHistory(container, history) {
  container.replaceChildren();
  if (history.years.some(({ refused }) => !refused)) {
    const help = document.createElement("p");
    help.className = "fluxatlas-small";
    help.textContent = historyKey(history.scans);
    container.append(chart(history), help);
  }
  container.append(table(history));
}
