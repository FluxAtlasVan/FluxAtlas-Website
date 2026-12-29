// "How fast does a bluff move?" for the Arctic: a drawn line, and the trend through all satellite surveys of it.
// The measuring is in core/src/fluxatlas_core/bluff.py, and the surveys come from arctic-strips.js.
import { CREDIT, SOUTHERNMOST } from "./arctic-strips.js";
import { BOTTOM, COLOURS, HEIGHT, LEFT, RIGHT, TOP, WIDTH, drawn, sized } from "./history.js";
import { Drawer } from "./map.js";
import { inYears } from "./survey-pair.js";
import { csv } from "./words.js";

export const BLUFF_PANEL = `
    <section data-part="bluff" data-for="surveys">
      <h3>How fast does an Arctic bluff move? <span class="fluxatlas-tag">Experimental</span></h3>
      <p>Finds the yearly rate of a bluff from all satellite height surveys since about 2010.</p>
      <button type="button" data-action="bluff">Follow a bluff</button>
      <p class="fluxatlas-small">Click along the edge for 50 m to 1 km, then press Enter. It needs a bluff at least 2.5 m high with hills behind it.
        On flat tundra it refuses. Downloads up to 200 MB, and can take several minutes.</p>
      <p data-part="bluff-answer" role="status"></p>
      <p class="fluxatlas-small" data-part="bluff-notes"></p>
      <div class="fluxatlas-section fluxatlas-history" data-part="bluff-chart"></div>
      <button type="button" data-action="bluff-csv" hidden>Save the dates (CSV)</button>
      <button type="button" data-action="bluff-places-csv" hidden>Save the places (CSV)</button>
    </section>
`;

const clear = ({ rate_m, range_m }) => Math.abs(rate_m) > range_m;
// Each line runs from 45 m inland of the bluff to 40 m out.
const along = ([start, end], share) => [0, 1].map((i) => start[i] + share * (end[i] - start[i]));
const years = ({ days }) => [days[0], days.at(-1)].map((day) => day.slice(0, 4));

export function bluffWords(found) {
  const [first, last] = years(found);
  const { rate_m, range_m } = found;
  if (clear(found)) return `From ${first} to ${last} the bluff moved ${rate_m > 0 ? "back" : "forward"} about ${sized(rate_m, range_m)} a year.`;
  return `From ${first} to ${last} the bluff did not clearly move. If it moves, it is by less than about ${(Math.abs(rate_m) + range_m).toFixed(1)} m a year.`;
}

// The bluff's parts, when they clearly differ. A slump can move metres a year between parts that stand still.
export function partsWords({ speeds_m, range_m }) {
  const known = speeds_m.filter((speed) => speed !== null).sort((a, b) => a - b);
  const [slow, fast] = [0.1, 0.9].map((share) => known[Math.round(share * (known.length - 1))]);
  if (fast - slow < Math.max(1, 3 * range_m)) return "";
  return `Its parts differ a lot, so this average describes no single part: most 10 m pieces lie between ${slow.toFixed(1)} and ${fast.toFixed(1)} m a year. ` +
    "The colours on the map show which. ";
}

export const bluffNotes = ({ days, surveys, places, scatter_m, ...parts }) =>
  `${partsWords(parts)}From ${days.length} of ${surveys} satellite surveys, at ${places} places along the line. One survey alone is often ${Math.max(1, Math.round(2 * scatter_m))} m ` +
  "off, so only the rate means something, not the step between two dates. The range is 95% and assumes a steady rate. Bluffs often " +
  "move in jumps. Each survey is lined up on the ground around the bluff, so this cannot see the whole area sinking or rising. " +
  `${CREDIT}.`;

// Longitude and latitude of the middle of each 10 m piece. An empty speed means that too few surveys show it.
export const placesCsv = ({ lines, speeds_m }) => csv([["piece", "longitude", "latitude", "moved_back_m_a_year"],
  ...lines.map((line, i) => [i + 1, ...along(line, 45 / 85).map((v) => v.toFixed(6)), speeds_m[i] === null ? "" : speeds_m[i].toFixed(2)])]);

export const bluffCsv = ({ days, moved_m }) => csv([["day", "moved_back_m"], ...days.map((day, i) => [day, moved_m[i]])]);

// Every date as a dot, and the rate as a line through them. Up is back, as in the history of a bank.
function chart({ days, moved_m, rate_m }) {
  const when = days.map(inYears);
  const [since, until] = [when[0], when.at(-1)];
  const [low, high] = [Math.min(...moved_m), Math.max(...moved_m)];
  const x = (year) => LEFT + 8 + ((year - since) / (until - since)) * (WIDTH - LEFT - RIGHT - 16);
  const y = (metres) => TOP + 4 + ((high - metres) / (high - low || 1)) * (HEIGHT - TOP - BOTTOM - 8);
  const svg = drawn("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, role: "img", "aria-label": "How far back the bluff was in each survey. The table has the same numbers." });
  const step = [1, 2, 5, 10, 20, 50, 100].find((size) => (high - low) / size <= 5) ?? 200;
  for (let m = Math.ceil(low / step) * step; m <= high; m += step) {
    svg.append(drawn("line", { class: "grid", x1: LEFT, x2: WIDTH - RIGHT, y1: y(m), y2: y(m) }),
      drawn("text", { x: LEFT - 5, y: y(m) + 4, "text-anchor": "end" }, String(m)));
  }
  // The line passes through the middle of the dots, as the rate was found.
  const left = moved_m.map((metres, i) => metres - rate_m * (when[i] - since)).sort((a, b) => a - b);
  const start = (left[Math.floor((left.length - 1) / 2)] + left[Math.ceil((left.length - 1) / 2)]) / 2;
  svg.append(drawn("line", { "data-trend": "", x1: x(since), x2: x(until), y1: y(start), y2: y(start + rate_m * (until - since)),
    stroke: COLOURS.unclear, "stroke-width": 2 }));
  days.forEach((day, i) => {
    const dot = drawn("circle", { cx: x(when[i]), cy: y(moved_m[i]), r: 4, fill: COLOURS.forward });
    dot.append(drawn("title", {}, `${day}: ${moved_m[i].toFixed(1)} m`));
    svg.append(dot);
  });
  for (const [at, anchor] of [[0, "start"], [days.length - 1, "end"]]) {
    svg.append(drawn("text", { x: x(when[at]), y: HEIGHT - 6, "text-anchor": anchor }, days[at].slice(0, 7)));
  }
  return svg;
}

function table({ days, moved_m, left_out }) {
  const box = document.createElement("details");
  const made = document.createElement("table");
  const row = (day, text) => {
    const line = made.insertRow();
    line.append(Object.assign(document.createElement("th"), { scope: "row", textContent: day }));
    line.insertCell().textContent = text;
  };
  days.forEach((day, i) => row(day, `${moved_m[i].toFixed(1)} m`));
  for (const [day, why] of left_out) row(day, `not used: ${why}`);
  box.append(Object.assign(document.createElement("summary"), { textContent: "All surveys" }), made);
  return box;
}

export class BluffPanel {
  // on.step runs something in the worker, like step() in panel.js. on.changed is called while a line is drawn.
  constructor(app, site, container, on) {
    Object.assign(this, { app, container, on, found: null });
    this.drawer = new Drawer(site, "bluff", { colour: "#7c3aed", path: true, single: true, onChange: () => this.followed() });
    this.button("bluff").addEventListener("click", () => this.press());
    this.button("bluff-csv").addEventListener("click", () => on.download("bluff-dates.csv", bluffCsv(this.found)));
    this.button("bluff-places-csv").addEventListener("click", () => on.download("bluff-places.csv", placesCsv(this.found)));
  }

  part(name) { return this.container.querySelector(`[data-part="${name}"]`); }
  button(name) { return this.container.querySelector(`[data-action="${name}"]`); }
  get drawing() { return this.drawer.corners !== null; }

  refresh(busy) {
    this.button("bluff").disabled = busy;
    this.button("bluff").textContent = this.drawing ? "Finish the line" : "Follow a bluff";
  }

  forget() {
    this.found = null;
    this.drawer.marks = [];
    for (const name of ["bluff-answer", "bluff-notes", "bluff-chart"]) this.part(name).replaceChildren();
    this.button("bluff-csv").hidden = this.button("bluff-places-csv").hidden = true;
  }

  get holds() { return Boolean(this.found || this.drawer.shapes.length); }

  clear() {
    this.forget();
    this.drawer.remove();
    this.path = null;
  }

  press() {
    if (this.drawing) return this.drawer.finish();
    this.forget();
    if (this.app.getMap().getCenter().lat < SOUTHERNMOST) {
      this.part("bluff-answer").textContent = "These satellite surveys cover only the far north. Move the map there first.";
      return undefined;
    }
    return this.drawer.start();
  }

  followed() {
    this.on.changed();
    const [path] = this.drawer.shapes;
    if (this.drawing || !path || path === this.path) return;
    this.path = path;
    this.on.step("bluff", "Reading the satellite surveys", { path }, (found) => {
      this.found = found;
      this.part("bluff-answer").textContent = bluffWords(found);
      this.part("bluff-notes").textContent = bluffNotes(found);
      const key = Object.assign(document.createElement("p"), { className: "fluxatlas-small",
        textContent: "Metres that the bluff was further back, in each survey. The line is the rate. On the map, red pieces clearly moved back, blue ones forward, and grey is too close to tell." });
      this.part("bluff-chart").replaceChildren(chart(found), key, table(found));
      this.button("bluff-csv").hidden = this.button("bluff-places-csv").hidden = false;
      // The part around the bluff is enough to see. One piece is less certain than the whole, so it takes twice the range.
      const colour = (speed) => COLOURS[speed === null || Math.abs(speed) < 2 * found.range_m ? "unclear" : speed > 0 ? "back" : "forward"];
      this.drawer.marks = found.lines.map((line, i) => ({ from: along(line, 0.4), to: along(line, 0.66), colour: colour(found.speeds_m[i]) }));
      this.drawer.draw();
    });
  }
}
