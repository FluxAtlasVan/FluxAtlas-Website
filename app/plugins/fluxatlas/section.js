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

// before and after are heights in metres, undefined where unknown.
export function drawSection(container, { distance_m, before_m, after_m }) {
  const known = [...before_m, ...after_m].filter((h) => h !== undefined);
  container.replaceChildren();
  if (!known.length) return;
  const length = distance_m.at(-1);
  const padding = Math.max(0.1, (Math.max(...known) - Math.min(...known)) * 0.08);
  const [low, high] = [Math.min(...known) - padding, Math.max(...known) + padding];
  const x = (d) => LEFT + (d / length) * (WIDTH - LEFT - RIGHT);
  const y = (h) => TOP + ((high - h) / (high - low)) * (HEIGHT - TOP - BOTTOM);

  const svg = element("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, role: "img",
    "aria-label": "Ground height along the line, baseline and scan" });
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
  const readings = [["before", "Baseline"], ["after", "Scan"]].map(([name, label]) => {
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
