// The report: results in plain words first, then the numbers an engineer will ask for. The browser prints it or
// saves it as a PDF. Nothing leaves this computer.
import { arrowHead, wayMoved } from "./arrow.js";
import { historyKey, drawHistory, historyCsv, historyFile, historyWords } from "./history.js";
import { FOOT_KEY, drawSection, drawStretch } from "./section.js";
import { rateWords, yearly } from "./survey-pair.js";
import { bankWords, movedCsv, movedInReport, numbersCsv, retreatWords, rounded, sectionCsv, stretchCsv, stretchWords,
  undercutFinding, volumeWords, waterWords, whichWorst } from "./words.js";

const SVG = "http://www.w3.org/2000/svg";
const PURPLE = "#7c3aed";
const MOST_BANKS = 10; // stretches in the list and with a number on the map

function make(tag, text = "", properties = {}) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(text);
  return element;
}

export function download(name, content) {
  const link = make("a", "", { href: URL.createObjectURL(new Blob([content])), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

// Longitude and latitude to metres east and south of the first corner.
export function flat([[west, north]]) {
  const across = 111_320 * Math.cos((north * Math.PI) / 180);
  return ([longitude, latitude]) => [(longitude - west) * across, (north - latitude) * 111_195];
}

// The part of the map to draw, in metres: all of it, or only the measured shapes with ground around them.
export function mapWindow(corners, measured) {
  const box = (points) => [0, 1].flatMap((axis) => [Math.min(...points.map((p) => p[axis])), Math.max(...points.map((p) => p[axis]))]);
  const [left, right, top, bottom] = box(corners);
  if (!measured?.length) return { left, top, width: right - left, height: bottom - top };
  const [l, r, t, b] = box(measured);
  const half = [Math.max(75, (r - l) * 0.75), Math.max(50, (b - t) * 0.75)];
  const [x, y] = [(l + r) / 2, (t + b) / 2];
  const near = { left: Math.max(left, x - half[0]), top: Math.max(top, y - half[1]) };
  return { ...near, width: Math.min(right, x + half[0]) - near.left, height: Math.min(bottom, y + half[1]) - near.top };
}

// Where the number of a stretch goes: beside its middle, on the high side of the bank, further out if another number is there,
// and never outside the map. lines: the lines across the stretch, high end first.
export function labelSpot(lines, size, taken, { left, top, width, height }) {
  const middle = [0, 1].map((axis) => lines.reduce((sum, [start]) => sum + start[axis], 0) / lines.length);
  const away = ([start]) => Math.hypot(start[0] - middle[0], start[1] - middle[1]);
  const [start, end] = lines.reduce((best, line) => (away(line) < away(best) ? line : best));
  const long = Math.hypot(end[0] - start[0], end[1] - start[1]) || 1;
  const inside = (value, low, span) => Math.min(low + span - size * 2, Math.max(low + size * 2, value));
  let spot;
  for (let step = 1; step < 8; step++) {
    const [x, y] = [0, 1].map((axis) => start[axis] - ((end[axis] - start[axis]) / long) * size * 2.4 * step);
    spot = [inside(x, left, width), inside(y, top, height)];
    if (taken.every((other) => Math.hypot(other[0] - spot[0], other[1] - spot[1]) > size * 2.8)) break;
  }
  return spot;
}

// The change map, drawn from the same pictures as the map in the app. North is up. close: only around the shapes. banks: the
// stretches that the search found, largest first. across: metres that the bank moved back on the line someone drew, or 0.
function drawMap(pictures, shapes, urls, close, banks, across) {
  const place = flat(pictures.change.corners);
  const { left, top, width, height } = mapWindow(pictures.change.corners.map(place),
    close && [...Object.values(shapes).filter(Boolean).flat(), ...banks.flatMap(({ lines }) => lines.flat())].map(place));
  const size = Math.max(width, height * 1.6) / 100; // one hundredth of the drawn width
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `${left} ${top} ${width} ${height}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Map of height change. North is up.");
  const add = (name, attributes, text) => {
    const element = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    if (text) element.textContent = text;
    svg.append(element);
  };
  for (const [name, opacity] of [["baseline", 1], ["change", 0.6]]) {
    if (!pictures[name]) continue;
    const [nw, ne, , sw] = pictures[name].corners.map(place);
    const url = URL.createObjectURL(pictures[name].png);
    urls.push(url);
    add("image", { href: url, width: 1, height: 1, preserveAspectRatio: "none", opacity,
      transform: `matrix(${ne[0] - nw[0]} ${ne[1] - nw[1]} ${sw[0] - nw[0]} ${sw[1] - nw[1]} ${nw[0]} ${nw[1]})` });
  }
  const path = (shape) => shape.map((point) => place(point).join(",")).join(" ");
  const line = { fill: "none", stroke: PURPLE, "stroke-width": size * 0.35 };
  if (shapes.volume) add("polygon", { points: path(shapes.volume), ...line });
  if (shapes.stretch) add("polyline", { points: path(shapes.stretch), ...line });
  const text = { "font-size": size * 2.4, "font-weight": 600, fill: "#14171a", stroke: "#fff", "stroke-width": size * 0.5, "paint-order": "stroke" };
  // Black, because red and blue already mean height here.
  const arrow = (ends, moved_m, colour, big) => {
    const way = wayMoved(ends.map(place), moved_m);
    const { neck, corners } = arrowHead(way, size * 0.85 * big, size * 0.6 * big);
    add("path", { d: `M${way[0]}L${neck}`, fill: "none", stroke: colour, "stroke-width": size * 0.12 * big });
    add("path", { class: "way", d: `M${corners.join("L")}Z`, fill: colour });
  };
  const labels = [];
  const chosen = whichWorst(banks, shapes.retreat);
  banks.forEach(({ lines, moved_m, most_m }, i) => {
    lines.forEach((ends, k) => { if (!(across && i === chosen && moved_m[k] === most_m)) arrow(ends, moved_m[k], "#000", 1); });
    if (banks.length > 1 && i < MOST_BANKS) labels.push(labelSpot(lines.map((ends) => ends.map(place)), size, labels, { left, top, width, height }));
  });
  // Last, so that nothing hides it.
  if (shapes.retreat && across) arrow(shapes.retreat, across, PURPLE, 1.7);
  else if (shapes.retreat) add("polyline", { points: path(shapes.retreat), ...line });
  labels.forEach(([x, y], i) => add("text", { x, y: y + size * 0.8, "text-anchor": "middle", ...text }, `${i + 1}`));
  const bar = [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1].find((metres) => metres <= width * 0.25) ?? 0.5;
  const [x, y] = [left + size * 2, top + height - size * 2];
  add("path", { d: `M${x} ${y - size}v${size}h${bar}v${-size}`, fill: "none", stroke: "#fff", "stroke-width": size * 0.8 });
  add("path", { d: `M${x} ${y - size}v${size}h${bar}v${-size}`, fill: "none", stroke: "#14171a", "stroke-width": size * 0.35 });
  add("text", { x: x + bar / 2, y: y - size * 0.8, "text-anchor": "middle", ...text }, `${bar} m`);
  const corner = [...labels, ...banks.flatMap(({ lines }) => lines.flat()).map(place)].some(([x, y]) => x > left + width - size * 9 && y < top + size * 7) ? "start" : "end"; // away from the marks
  add("text", { x: corner === "end" ? left + width - size * 2 : left + size * 2, y: top + size * 3.4, "text-anchor": corner, ...text }, "N ↑");
  return svg;
}

const cm = (metres) => (metres < 0.01 ? "less than 1 cm" : metres < 1 ? `${(100 * metres).toFixed(0)} cm` : `${metres.toFixed(1)} m`);

// work: day, baseline, baselineDay, checked (what align returned), results, shapes, pictures, sources, and surveys
// ({ earlier, later }) when two public surveys were compared instead of a scan
export function openReport(work) {
  const { day, baseline, baselineDay, checked, results: { volume, retreat, stretch, history, moved }, shapes, pictures, sources, surveys } = work;
  const urls = [];
  const dialog = make("dialog", "", { className: "fluxatlas-report" });
  dialog.setAttribute("aria-label", "Report");
  const tools = make("div", "", { className: "report-tools" });
  const name = make("input", "", { type: "text", maxLength: 80, placeholder: "Name of the place" });
  const where = make("input", "", { type: "checkbox", name: "where" });
  const tool = (text, action, act) => {
    const button = make("button", text, { type: "button", onclick: act });
    button.dataset.action = action;
    return button;
  };
  const labelled = (...parts) => { const label = make("label"); label.append(...parts); return label; };
  tools.append(labelled("Title ", name), labelled(where, " Show coordinates"),
    tool("Print or save as PDF", "print", () => {
      const before = document.title;
      document.title = `FluxAtlas report ${day}`; // the browser suggests this as the file name
      window.print();
      document.title = before;
    }));
  const files = [tool("Numbers", "csv", () => download(`change-${day}.csv`, numbersCsv(work)))];
  if (retreat?.section) files.push(tool("Cross-section", "section-csv", () => download(`cross-section-${day}.csv`, sectionCsv(retreat.section))));
  if (stretch) files.push(tool("Places along the bank", "report-stretch-csv", () => download(`bank-${baselineDay}-to-${day}.csv`, stretchCsv(stretch))));
  if (moved?.banks.length) files.push(tool("Banks that moved", "report-moved-csv", () => download(`banks-${baselineDay}-to-${day}.csv`, movedCsv(moved.banks))));
  if (history) files.push(tool(history.scans ? "Every day" : "Every year", "report-history-csv", () => download(historyFile(history), historyCsv(history))));
  const data = make("details", "", { className: "report-data" });
  const choices = make("div");
  choices.append(...files);
  data.append(make("summary", "Download data ▾", { title: "CSV files" }), choices);
  data.addEventListener("click", ({ target }) => { if (target.closest("button")) data.open = false; });
  tools.append(data);
  tools.append(tool("Close", "close-report", () => dialog.close()));

  const page = make("article");
  const title = make("h1", "How the ground changed");
  name.addEventListener("input", () => { title.textContent = name.value.trim() || "How the ground changed"; });
  const from = `${baseline}${baselineDay ? ` (${baselineDay})` : ""}`;
  page.append(title, make("p", surveys ? `Public surveys of ${baselineDay} and ${day}.` : `Scan of ${day}, compared with ${from}.`, { className: "report-when" }));

  const withRate = (result) => {
    const { detail, ...words } = retreatWords(result, surveys ? "bank" : "edge");
    return { ...words, detail: detail + (surveys ? `${rateWords(result, surveys)} Measured half way up the face of the bank.` : "") };
  };
  const findings = make("div", "", { className: "report-findings" });
  const along = stretch && stretchWords(stretch);
  const banks = moved?.banks ?? [];
  const search = moved && movedInReport(moved, banks.length === 1 && yearly(banks[0].whole, surveys));
  const across = retreat && !retreat.no_edge && Math.abs(retreat.mean_m) > retreat.range_m ? retreat.mean_m : 0; // 0 when not clear
  const worst = across ? whichWorst(banks, shapes.retreat) : -1;
  const atWorst = () => {
    const { value, range } = rounded(Math.abs(across), retreat.range_m);
    return { headline: banks.length > 1 ? `${across > 0 ? "Back" : "Forward"} ${value} ± ${range} m where stretch ${worst + 1} moved most` : `${value} ± ${range} m where it moved most`,
      detail: "Measured over 10 m of bank, at the purple arrow." };
  };
  const measured = [along && { ...along, detail: `${along.detail}${rateWords(stretch.whole, surveys)} ${along.more}` }, ...undercutFinding(retreat?.parts), banks.length > 0 && search,
    retreat && !retreat.no_edge && (worst >= 0 ? atWorst() : withRate(retreat)), volume && volumeWords(volume), !banks.length && search].filter(Boolean);
  for (const { headline, detail } of measured) {
    const box = make("div");
    box.append(make("h2", headline), make("p", detail));
    findings.append(box);
  }
  page.append(findings);

  const figure = make("figure");
  const legend = make("div", "", { className: "report-legend" });
  legend.append(make("b", "Height change"), make("span", `${checked.change_scale_m} m lower`), make("i"), make("span", `${checked.change_scale_m} m higher`));
  const arrows = banks.length > 0 || across !== 0;
  if (arrows) {
    const key = document.createElementNS(SVG, "svg");
    key.setAttribute("viewBox", "0 0 34 12");
    const { neck, corners } = arrowHead([[0, 6], [34, 6]], 11, 9);
    for (const [d, stroke] of [[`M0 6L${neck}`, "#000"], [`M${corners.join("L")}Z`, "none"]]) {
      const part = document.createElementNS(SVG, "path");
      for (const [name, value] of Object.entries({ d, stroke, "stroke-width": 1.6 })) part.setAttribute(name, value);
      key.append(part);
    }
    const box = make("span", "", { className: "report-way" });
    box.append(key, `Way the ${surveys ? "bank" : "edge"} moved`);
    legend.append(box);
  }
  const marks = [arrows && "Arrows show direction, not distance.",
    stretch && "The purple line follows the bank that was measured.", volume && shapes.volume && "The purple outline is the area measured for volume.",
    surveys && waterWords(checked.water)].filter(Boolean).join(" ");
  figure.append(drawMap(pictures, shapes, urls, Boolean(surveys), banks, across), legend, make("figcaption", marks));
  page.append(figure);

  if (stretch) {
    const chart = make("figure", "", { className: "fluxatlas-section report-section" });
    drawStretch(chart, stretch);
    chart.lastElementChild?.remove(); // how to read values with a pointer
    chart.append(make("figcaption", "Metres the bank moved back at each place along the purple line, with its 95% range. Red clearly moved back, " +
      "blue clearly forward, grey is too close to tell." + (stretch.parts?.some((one) => one?.undercut) ? ` ${FOOT_KEY}` : "")));
    page.append(chart);
  }
  if (history) {
    const chart = make("figure", "", { className: "fluxatlas-section fluxatlas-history report-section" });
    drawHistory(chart, history);
    chart.querySelector("p")?.remove();
    chart.append(make("figcaption", `${historyWords(history)} ${historyKey(history.scans)} ${history.scans ? "Every scan is compared with the same baseline." : `Each survey is compared with the one of ${history.first.year}.`}`));
    page.append(chart);
  }
  if (retreat?.section) {
    const chart = make("figure", "", { className: "fluxatlas-section report-section" });
    drawSection(chart, retreat.section, surveys ? [surveys.earlier.year, surveys.later.year] : undefined);
    chart.lastElementChild?.remove(); // how to read values with a pointer
    chart.append(make("figcaption", `Height in metres along the purple ${across ? "arrow" : "line"}. Heights are stretched to show detail.`));
    page.append(chart);
  }

  const list = (heading, items, kind = "ul") => {
    const box = make("section");
    const ul = make(kind);
    ul.append(...items.filter(Boolean).map((item) => make("li", item)));
    box.append(make("h3", heading), ul);
    page.append(box);
  };
  if (banks.length > 1) {
    list(`Banks that clearly moved within about 500 m, ${baselineDay} to ${day}`, banks.slice(0, MOST_BANKS).map((bank) => {
      const speed = yearly(bank.whole, surveys);
      return `${bankWords(bank)}${speed ? `, about ${speed.rate} m a year` : ""}.`;
    }), "ol");
    const speed = yearly(banks[0].whole, surveys);
    const after = [speed && `The yearly figures are averages over ${speed.years} years.`, speed && !findings.textContent.includes(speed.care) && speed.care,
      banks.length > MOST_BANKS && `${banks.length - MOST_BANKS} smaller stretches are on the map without a number, and in the CSV file.`].filter(Boolean).join(" ");
    if (after) page.append(make("p", after, { className: "report-after-list" }));
  }
  list("How sure this is", surveys ? [
    "The two surveys line up on ground that did not change.",
    "± and “most likely between” are a 95% range: about 19 times in 20, the true value should be inside it.",
  ] : [
    `The scan passed every alignment check. It was lined up on ${Math.round(checked.stable_m2).toLocaleString("en-CA")} m² of ground that the person who made this report marked as unmoved.`,
    `On ground kept out of the fit as a test, the two dates typically agree to within ${cm(checked.held_out_rms_m)}.`,
    measured.length && "“Most likely between” is a 95% range: about 19 times in 20, the true value should be inside it. In trials on real " +
      "sea cliffs, the range for an edge held only 83 to 91 times in 100, so allow a little more.",
  ]);
  list("What this report cannot tell you", [
    ...checked.cautions,
    "Whether the whole area sank or rose evenly. Lining up the two dates hides that.",
    "Whether plants, snow or an overhang hid the real ground.",
    banks.length && "Whether it was erosion. Building work, vehicles and moving dunes look the same, so check photos.",
    moved && "Whether banks under 2.5 m high moved, or any bank moved less than 1 m. The search leaves those out.",
    "When the change happened, why, or whether it will continue.",
    checked.relative_only && "The exact position on Earth. Both dates are phone scans, so this shows change between them only.",
    volume?.covered < 0.95 && `The whole outline. Only ${(100 * volume.covered).toFixed(0)}% of it could be measured, and the rest is not included.`,
    volume?.steep > 0.2 && `Volume as surely as usual: ${(100 * volume.steep).toFixed(0)}% of the area is steeper than 45°.`,
  ]);

  const details = make("section", "", { className: "report-details" });
  const table = make("table");
  const row = (label, value) => { const tr = make("tr"); tr.append(make("th", label), make("td", value)); table.append(tr); return tr; };
  const m = (value, digits = 3) => `${value.toFixed(digits)} m`;
  if (retreat && !retreat.no_edge) {
    const back = ({ mean_m, range_m }) => `${m(mean_m, 2)} ± ${m(range_m, 2)}`;
    row(`${surveys ? "Bank" : "Edge"} moved back${surveys ? ", half way up" : ""} (95%)`, back(retreat));
    if (retreat.parts) row("The same, a fifth and four fifths of the way up", `${back(retreat.parts.foot)}, and ${back(retreat.parts.top)}`);
    row("Single profiles", `${m(retreat.least_m, 2)} to ${m(retreat.most_m, 2)}, on ${retreat.profiles} profiles over 10 m${retreat.missed ? `. Not found on ${retreat.missed} more` : ""}`);
  }
  if (moved) row("Steep places searched", `${moved.looked}, within about 500 m`);
  if (volume) {
    row("Net volume change", `${volume.net_m3.toFixed(1)} ± ${volume.range_m3.toFixed(1)} m³ (95%)`);
    row("Area measured", `${volume.area_m2.toFixed(0)} m², ${(100 * volume.covered).toFixed(0)}% of the outline`);
    row("Steeper than 45°", `${(100 * volume.steep).toFixed(0)}%`);
  }
  row(surveys ? "Shift applied to the later survey" : "Shift applied to the scan", `east ${m(checked.d_east)}, north ${m(checked.d_north)}, up ${m(checked.d_up)}`);
  if (!surveys) row("Turn applied", `${checked.yaw_deg.toFixed(3)}° counterclockwise`);
  row("Misfit (RMS, best 60% of cells)", m(checked.rms_m));
  row(surveys ? "Difference between two halves of the area" : "Misfit on ground left out of the fit", m(checked.held_out_rms_m));
  row(surveys ? "How much the sideways fit differs from place to place" : "Likely sideways error at the scan's edge", `${m(checked.position_uncertainty_m, 2)} (one standard deviation)`);
  row("Stable ground used", `${Math.round(checked.stable_m2).toLocaleString("en-CA")} m²${surveys ? ` (${Math.round(checked.stable_m2 / 10_000)} squares of 100 m)` : ""}`);
  row("Height reference", checked.height_reference);
  if (surveys) {
    row("Surveys", `${surveys.earlier.label}, and ${surveys.later.label}`);
    row("Source", [...new Set([surveys.earlier.credit, surveys.later.credit])].join(". "));
  }
  for (const { role, name: file } of sources) row(role === "scan" ? "Scan" : "Baseline file", file);
  const [[west, north], , [east, south]] = pictures.change.corners;
  const centre = row("Centre of the map", `${((north + south) / 2).toFixed(5)}, ${((west + east) / 2).toFixed(5)} (latitude, longitude)`);
  centre.hidden = true;
  where.addEventListener("change", () => { centre.hidden = !where.checked; });
  details.append(make("h3", "Technical details"), table, make("p", surveys
    ? "Method: the offset between the surveys is measured on each 100 m square of uneven ground, and the later survey is moved by the middle " +
      "value. Movement is measured where each profile crosses half the height of the bank. The ranges come from how much the squares and the " +
      "profiles differ, and from the cell size. On inland banks that should not have moved, they held at least 93 times in 100."
    : "Method: the scan is shifted and turned about the vertical to fit the baseline on stable ground, never tilted or stretched. The ranges " +
      "come from repeating the fit on 24 random redraws of that ground, and from how much unmoved ground still differs. They leave out errors " +
      "in the baseline and plants."));
  page.append(details, make("footer", `Made with FluxAtlas on ${new Date().toLocaleDateString("en-CA")}. A prototype, with provisional limits. ` +
    "Not an engineering assessment or advice about safety."));

  dialog.append(tools, page);
  dialog.addEventListener("close", () => {
    for (const url of urls) URL.revokeObjectURL(url);
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
}
