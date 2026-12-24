// The report: results in plain words first, then the numbers an engineer will ask for. The browser prints it or
// saves it as a PDF. Nothing leaves this computer.
import { drawSection } from "./section.js";
import { numbersCsv, retreatWords, sectionCsv, volumeWords } from "./words.js";

const SVG = "http://www.w3.org/2000/svg";
const PURPLE = "#7c3aed";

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

// The change map, drawn from the same pictures as the map in the app. North is up.
function drawMap(pictures, shapes, urls) {
  const place = flat(pictures.change.corners);
  const corners = pictures.change.corners.map(place);
  const [xs, ys] = [0, 1].map((axis) => corners.map((corner) => corner[axis]));
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const [width, height] = [Math.max(...xs) - left, Math.max(...ys) - top];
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
  if (shapes.retreat) add("polyline", { points: path(shapes.retreat), ...line });
  const bar = [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1].find((metres) => metres <= width * 0.25) ?? 0.5;
  const [x, y] = [left + size * 2, top + height - size * 2];
  const text = { "font-size": size * 2.4, "font-weight": 600, fill: "#14171a", stroke: "#fff", "stroke-width": size * 0.5, "paint-order": "stroke" };
  add("path", { d: `M${x} ${y - size}v${size}h${bar}v${-size}`, fill: "none", stroke: "#fff", "stroke-width": size * 0.8 });
  add("path", { d: `M${x} ${y - size}v${size}h${bar}v${-size}`, fill: "none", stroke: "#14171a", "stroke-width": size * 0.35 });
  add("text", { x: x + bar / 2, y: y - size * 0.8, "text-anchor": "middle", ...text }, `${bar} m`);
  add("text", { x: left + width - size * 2, y: top + size * 3.4, "text-anchor": "end", ...text }, "N ↑");
  return svg;
}

const cm = (metres) => (metres < 0.01 ? "less than 1 cm" : metres < 1 ? `${(100 * metres).toFixed(0)} cm` : `${metres.toFixed(1)} m`);

// work: day, baseline, baselineDay, checked (what align returned), results, shapes, pictures, sources
export function openReport(work) {
  const { day, baseline, baselineDay, checked, results: { volume, retreat }, shapes, pictures, sources } = work;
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
    }),
    tool("Numbers (CSV)", "csv", () => download(`change-${day}.csv`, numbersCsv(work))));
  if (retreat?.section) tools.append(tool("Cross-section (CSV)", "section-csv", () => download(`cross-section-${day}.csv`, sectionCsv(retreat.section))));
  tools.append(tool("Close", "close-report", () => dialog.close()));

  const page = make("article");
  const title = make("h1", "How the ground changed");
  name.addEventListener("input", () => { title.textContent = name.value.trim() || "How the ground changed"; });
  const from = `${baseline}${baselineDay ? ` (${baselineDay})` : ""}`;
  page.append(title, make("p", `Scan of ${day}, compared with ${from}.`, { className: "report-when" }));

  const findings = make("div", "", { className: "report-findings" });
  const measured = [retreat && !retreat.no_edge && retreatWords(retreat), volume && volumeWords(volume)].filter(Boolean);
  for (const { headline, detail } of measured) {
    const box = make("div");
    box.append(make("h2", headline), make("p", detail));
    findings.append(box);
  }
  page.append(findings);

  const figure = make("figure");
  const legend = make("div", "", { className: "report-legend" });
  legend.append(make("span", `${checked.change_scale_m} m lost`), make("i"), make("span", `${checked.change_scale_m} m gained`));
  const marks = [volume && shapes.volume && "The purple outline is the area measured for volume.",
    retreat && shapes.retreat && "The purple line crosses the edge that was measured."].filter(Boolean).join(" ");
  figure.append(drawMap(pictures, shapes, urls), legend, make("figcaption",
    `Height change since the baseline. Red ground is lower now and blue ground is higher. ${marks}`));
  page.append(figure);

  if (retreat?.section) {
    const chart = make("figure", "", { className: "fluxatlas-section report-section" });
    drawSection(chart, retreat.section);
    chart.lastElementChild?.remove(); // how to read values with a pointer
    chart.append(make("figcaption", "The ground along the purple line on both dates. Heights are stretched to show detail."));
    page.append(chart);
  }

  const list = (heading, items) => {
    const box = make("section");
    const ul = make("ul");
    ul.append(...items.filter(Boolean).map((item) => make("li", item)));
    box.append(make("h3", heading), ul);
    page.append(box);
  };
  list("Why these numbers can be used", [
    "The scan passed every alignment check. A scan that fails gets no numbers and no report.",
    `It was lined up using ${Math.round(checked.stable_m2).toLocaleString("en-CA")} m² of ground that the person who made this report marked as unmoved.`,
    `On ground kept out of the fit as a test, the two dates typically agree to within ${cm(checked.held_out_rms_m)}.`,
    measured.length && "“Most likely between” means a 95% range: about 19 times in 20, the true value should be inside it.",
  ]);
  list("What this report cannot tell you", [
    "Whether the whole area sank or rose evenly. Lining up the two dates removes that.",
    "Whether ground was lost from under an overhang, or is hidden by plants or snow.",
    "When the change happened, why, or how fast it will continue.",
    checked.relative_only && "The exact position on Earth. Both dates are phone scans, so this shows change between them only.",
    volume?.covered < 0.95 && `The whole outline. Only ${(100 * volume.covered).toFixed(0)}% of it could be measured, and the rest is not included.`,
    volume?.steep > 0.2 && `Volume as surely as usual: ${(100 * volume.steep).toFixed(0)}% of the area is steeper than 45°.`,
  ]);

  const details = make("section", "", { className: "report-details" });
  const table = make("table");
  const row = (label, value) => { const tr = make("tr"); tr.append(make("th", label), make("td", value)); table.append(tr); return tr; };
  const m = (value, digits = 3) => `${value.toFixed(digits)} m`;
  if (retreat && !retreat.no_edge) {
    row("Edge moved back", `${m(retreat.mean_m, 2)} ± ${m(retreat.range_m, 2)} (95%)`);
    row("Smallest and largest single profile", `${m(retreat.least_m, 2)} and ${m(retreat.most_m, 2)}`);
    row("Profiles, over 10 m of edge", `${retreat.profiles}${retreat.missed ? `. The edge was not found on ${retreat.missed} more` : ""}`);
  }
  if (volume) {
    row("Net volume change", `${volume.net_m3.toFixed(1)} ± ${volume.range_m3.toFixed(1)} m³ (95%)`);
    row("Area measured", `${volume.area_m2.toFixed(0)} m², ${(100 * volume.covered).toFixed(0)}% of the outline`);
    row("Steeper than 45°", `${(100 * volume.steep).toFixed(0)}%`);
  }
  row("Shift applied to the scan", `east ${m(checked.d_east)}, north ${m(checked.d_north)}, up ${m(checked.d_up)}`);
  row("Turn applied", `${checked.yaw_deg.toFixed(3)}° counterclockwise`);
  row("Misfit (RMS, best 60% of cells)", m(checked.rms_m));
  row("Misfit on ground left out of the fit", m(checked.held_out_rms_m));
  row("Likely sideways error at the scan's edge", `${m(checked.position_uncertainty_m, 2)} (one standard deviation)`);
  row("Stable ground used", `${checked.stable_m2.toFixed(0)} m²`);
  row("Height reference", checked.height_reference);
  for (const { role, name: file } of sources) row(role === "scan" ? "Scan" : "Baseline file", file);
  const [[west, north], , [east, south]] = pictures.change.corners;
  const centre = row("Centre of the map", `${((north + south) / 2).toFixed(5)}, ${((west + east) / 2).toFixed(5)} (latitude, longitude)`);
  centre.hidden = true;
  where.addEventListener("change", () => { centre.hidden = !where.checked; });
  details.append(make("h3", "Details for an engineer"), table, make("p",
    "Method: the scan is shifted and turned (east, north, up and about the vertical) to fit the baseline on stable ground. It is " +
    "never tilted or stretched. The ranges come from repeating the fit on 24 random redraws of that ground, and from how much " +
    "unmoved ground still differs. They were tested on made-up banks only, and leave out errors in the baseline and plants."));
  page.append(details, make("footer", `Made with FluxAtlas on ${new Date().toLocaleDateString("en-CA")}. This is a prototype and its ` +
    "limits are provisional. It is a measurement, not an engineering assessment or advice about safety."));

  dialog.append(tools, page);
  dialog.addEventListener("close", () => {
    for (const url of urls) URL.revokeObjectURL(url);
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
}
