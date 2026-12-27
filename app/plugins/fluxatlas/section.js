// Draws the ground along a line on both dates, with a readout under the pointer.
const [WIDTH, HEIGHT, LEFT, RIGHT, TOP, BOTTOM] = [340, 170, 40, 8, 8, 32];

function element(name, attributes = {}, text) {
  const made = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) made.setAttribute(key, value);
  if (text !== undefined) made.textContent = text;
  return made;
}

// Round tick positions between low and high.
function ticks(low, high, about) {
  const rough = (high - low) / about;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= rough);
  const found = [];
  for (let i = Math.ceil(low / step); i * step <= high + 1e-9; i++) found.push(Number((i * step).toFixed(6)));
  return found;
}

// before and after are heights in metres, undefined where unknown. names are what to call the two.
export function drawSection(container, { distance_m, before_m, after_m }, names = ["Baseline", "Scan"]) {
  const known = [...before_m, ...after_m].filter((h) => h !== undefined);
  container.replaceChildren();
  if (!known.length) return;
  const length = distance_m.at(-1);
  const padding = Math.max(0.1, (Math.max(...known) - Math.min(...known)) * 0.08);
  const [low, high] = [Math.min(...known) - padding, Math.max(...known) + padding];
  const x = (d) => LEFT + (d / length) * (WIDTH - LEFT - RIGHT);
  const y = (h) => TOP + ((high - h) / (high - low)) * (HEIGHT - TOP - BOTTOM);

  const svg = element("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, role: "img",
    "aria-label": `Ground height along the line, ${names.join(" and ")}` });
  for (const h of ticks(low, high, 4)) {
    svg.append(element("line", { class: "grid", x1: LEFT, x2: WIDTH - RIGHT, y1: y(h), y2: y(h) }),
      element("text", { x: LEFT - 5, y: y(h) + 4, "text-anchor": "end" }, String(h)));
  }
  for (const d of ticks(0, length, 5)) {
    svg.append(element("text", { x: x(d), y: HEIGHT - BOTTOM + 14, "text-anchor": "middle" }, String(d)));
  }
  svg.append(element("text", { x: (LEFT + WIDTH - RIGHT) / 2, y: HEIGHT - 3, "text-anchor": "middle" },
    "Metres along the line"));
  for (const [name, heights] of [["before", before_m], ["after", after_m]]) {
    const path = heights.map((h, i) => (h === undefined ? ""
      : `${i && heights[i - 1] !== undefined ? "L" : "M"}${x(distance_m[i]).toFixed(1)} ${y(h).toFixed(1)}`)).join("");
    svg.append(element("path", { class: name, d: path }));
  }
  const hair = element("line", { class: "hair", y1: TOP, y2: HEIGHT - BOTTOM, visibility: "hidden" });
  svg.append(hair);

  const legend = document.createElement("p");
  legend.className = "fluxatlas-legend";
  const readings = [["before", names[0]], ["after", names[1]]].map(([name, label]) => {
    const item = document.createElement("span");
    item.className = name;
    legend.append(item);
    return { item, label, heights: { before: before_m, after: after_m }[name] };
  });
  const readout = document.createElement("p");
  readout.className = "fluxatlas-small";
  const show = (i) => {
    for (const { item, label, heights } of readings) {
      item.textContent = i === null ? label : `${label} ${heights[i] === undefined ? "unknown" : `${heights[i].toFixed(2)} m`}`;
    }
    readout.textContent = i === null ? "Heights in metres, stretched to fit. Point at the chart to read values."
      : `At ${distance_m[i].toFixed(1)} m along the line`;
    hair.setAttribute("visibility", i === null ? "hidden" : "visible");
    if (i !== null) for (const end of ["x1", "x2"]) hair.setAttribute(end, x(distance_m[i]));
  };
  svg.addEventListener("pointermove", (event) => {
    const box = svg.getBoundingClientRect();
    const d = (((event.clientX - box.left) / box.width) * WIDTH - LEFT) / (WIDTH - LEFT - RIGHT);
    show(Math.round(Math.min(1, Math.max(0, d)) * (distance_m.length - 1)));
  });
  svg.addEventListener("pointerleave", () => show(null));
  show(null);
  container.append(legend, svg, readout);
}

// Movement at each place along a bank, with its 95% range. Red clearly moved back, blue clearly forward, grey neither.
export const FOOT_KEY = "Hollow circles show the foot of the bank, where it was cut back further than the top.";

export function drawStretch(container, { distance_m, places, length_m, parts = [] }) {
  const cut = parts.map((one) => (one?.undercut ? one.foot : undefined));
  const measured = [...places, ...cut].filter(Boolean);
  const [low, high] = [Math.min(0, ...measured.map((p) => p.mean_m - p.range_m)), Math.max(0.5, ...measured.map((p) => p.mean_m + p.range_m))];
  const x = (d) => LEFT + (d / length_m) * (WIDTH - LEFT - RIGHT);
  const y = (m) => TOP + ((high - m) / (high - low)) * (HEIGHT - TOP - BOTTOM);
  const svg = element("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, role: "img",
    "aria-label": "How far the bank moved back at each place along the line, with 95% ranges" });
  for (const m of ticks(low, high, 4)) {
    svg.append(element("line", { class: m === 0 ? "hair" : "grid", x1: LEFT, x2: WIDTH - RIGHT, y1: y(m), y2: y(m) }),
      element("text", { x: LEFT - 5, y: y(m) + 4, "text-anchor": "end" }, String(m)));
  }
  for (const d of ticks(0, length_m, 5)) {
    svg.append(element("text", { x: x(d), y: HEIGHT - BOTTOM + 14, "text-anchor": "middle" }, String(d)));
  }
  svg.append(element("text", { x: (LEFT + WIDTH - RIGHT) / 2, y: HEIGHT - 3, "text-anchor": "middle" }, "Metres along the bank"));
  const words = (i) => `At ${Math.round(distance_m[i])} m: ` + (places[i]
    ? `moved ${places[i].mean_m < 0 ? "forward" : "back"} ${Math.abs(places[i].mean_m).toFixed(2)} ± ${places[i].range_m.toFixed(2)} m` : "no bank found on both dates") +
    (cut[i] ? `, and its foot back ${cut[i].mean_m.toFixed(1)} ± ${cut[i].range_m.toFixed(1)} m` : "");
  places.forEach((place, i) => {
    if (!place) return;
    const colour = stretchColour(place);
    svg.append(element("line", { x1: x(distance_m[i]), x2: x(distance_m[i]), y1: y(place.mean_m - place.range_m), y2: y(place.mean_m + place.range_m),
      stroke: colour, "stroke-width": 1.5, "stroke-opacity": 0.6 }),
    element("circle", { cx: x(distance_m[i]), cy: y(place.mean_m), r: Math.min(4, 120 / places.length + 1.5), fill: colour }));
    if (cut[i]) {
      svg.append(element("circle", { class: "foot", cx: x(distance_m[i]), cy: y(cut[i].mean_m), r: Math.min(4, 120 / places.length + 1.5), fill: "none",
        stroke: "#d02f30", "stroke-width": 1.5 }));
    }
  });
  const hair = element("line", { class: "hair", y1: TOP, y2: HEIGHT - BOTTOM, visibility: "hidden" });
  svg.append(hair);
  const readout = document.createElement("p");
  readout.className = "fluxatlas-small";
  const rest = "Metres moved back. Red clearly moved back, blue clearly forward, grey is too close to tell. Point at the chart to read values." +
    (cut.some(Boolean) ? ` ${FOOT_KEY}` : "");
  readout.textContent = rest;
  svg.addEventListener("pointermove", (event) => {
    const box = svg.getBoundingClientRect();
    const d = ((((event.clientX - box.left) / box.width) * WIDTH - LEFT) / (WIDTH - LEFT - RIGHT)) * length_m;
    const i = distance_m.reduce((best, at, k) => (Math.abs(at - d) < Math.abs(distance_m[best] - d) ? k : best), 0);
    readout.textContent = words(i);
    hair.setAttribute("visibility", "visible");
    for (const end of ["x1", "x2"]) hair.setAttribute(end, x(distance_m[i]));
  });
  svg.addEventListener("pointerleave", () => { readout.textContent = rest; hair.setAttribute("visibility", "hidden"); });
  container.replaceChildren(svg, readout);
}

export const stretchColour = ({ mean_m, range_m }) => (Math.abs(mean_m) <= range_m ? "#8a9299" : mean_m > 0 ? "#d02f30" : "#2370cd");

// Both dates' own points near a line, at the same scale across and up, so that an undercut keeps its shape.
// first and later are flat pairs of distance along the line and height, in metres.
export function drawSlice(container, { first, later }) {
  const [distances, heights] = [0, 1].map((k) => [first, later].flatMap((list) => [...list].filter((_, i) => i % 2 === k)));
  const least = (list) => list.reduce((a, b) => Math.min(a, b));
  const most = (list) => list.reduce((a, b) => Math.max(a, b));
  const [left, right, low, high] = [least(distances), most(distances), least(heights) - 0.1, most(heights) + 0.1];
  const scale = (WIDTH - LEFT - RIGHT) / Math.max(right - left, (high - low) / 1.2); // pixels in a metre
  const bottom = TOP + (high - low) * scale;
  const x = (d) => LEFT + (d - left) * scale;
  const y = (h) => TOP + (high - h) * scale;
  const svg = element("svg", { viewBox: `0 0 ${WIDTH} ${bottom + BOTTOM}`, role: "img",
    "aria-label": "True cross-section along the line, first scan and later scan" });
  for (const h of ticks(low, high, 4)) {
    svg.append(element("line", { class: "grid", x1: LEFT, x2: WIDTH - RIGHT, y1: y(h), y2: y(h) }),
      element("text", { x: LEFT - 5, y: y(h) + 4, "text-anchor": "end" }, String(h)));
  }
  for (const d of ticks(left, right, 5)) {
    svg.append(element("text", { x: x(d), y: bottom + 14, "text-anchor": "middle" }, String(d)));
  }
  svg.append(element("text", { x: (LEFT + WIDTH - RIGHT) / 2, y: bottom + BOTTOM - 3, "text-anchor": "middle" },
    "Metres along the line"));
  const legend = document.createElement("p");
  legend.className = "fluxatlas-legend";
  for (const [name, label, list] of [["before", "First scan", first], ["after", "Later scan", later]]) {
    let dots = "";
    for (let i = 0; i < list.length; i += 2) dots += `M${x(list[i]).toFixed(1)} ${y(list[i + 1]).toFixed(1)}h0`;
    svg.append(element("path", { class: `${name} dots`, d: dots }));
    const item = document.createElement("span");
    item.className = name;
    item.textContent = label;
    legend.append(item);
  }
  container.replaceChildren(legend, svg);
}
