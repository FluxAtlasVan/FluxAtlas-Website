// The "Shoreline history" part of the panel. It needs no scan. The calculations are in shorelines.js.
import { FURTHEST, chanceWords, reach, yearsToShow } from "./reach.js";
import { Drawer } from "./map.js";
import { PHOTOS, photosAt } from "./photos.js";
import { CLOSE, SATELLITE_SHORES, australianShores, byAge, pacificTile, shoreLayers, shoresAt } from "./satellite-shores.js";
import { inYears } from "./survey-pair.js";
import { joinPoints, linesFile, movement, movementWords, putBack, readLines, say } from "./shorelines.js";

export const SHORE_PANEL = `
    <section data-part="shore" data-for="shore">
      <h3>Shoreline history <span class="fluxatlas-tag">Experimental</span></h3>
      <p>See and measure how a shore or cliff edge moved over years or decades. No scan is needed.</p>
      <label class="fluxatlas-inline"><input type="checkbox" name="shore-satellite"> Yearly shorelines from satellites</label>
      <p class="fluxatlas-small" data-part="shore-note"></p>
      <label>Open lines you have, such as a CoastSat result (.geojson)
        <input name="shore-lines" type="file" accept=".geojson,.json"></label>
      <p>Or trace an edge: switch on Aerial and drone photos under Maps, zoom in, and follow the top of the bank.</p>
      <label>Or open drone photos and trace on them (.jpg)
        <input name="shore-photos" type="file" accept=".jpg,.jpeg" multiple></label>
      <p class="fluxatlas-small">Use files straight from the memory card: the drone writes its place, height and direction into them. They are
        opened on this computer and never sent. To place them, public pictures of the area are fetched, so their providers can see which area.</p>
      <div data-part="shore-photos-note" role="status"></div>
      <label>Year of the photo <input name="shore-year" type="number" min="1850" max="2100" step="1"></label>
      <button type="button" data-action="shore-trace">Trace an edge</button>
      <p data-part="shore-message" role="status"></p>
      <ul data-part="shore-list"></ul>
      <div data-part="shore-lineup" hidden>
        <p>Old photos can be 10 m or more out of place, which looks like erosion. This compares roads, buildings and fields in the
          photos you traced, and moves your lines to match one of them.</p>
        <button type="button" data-action="shore-lineup">Line up the photos</button>
        <div data-part="shore-lined" role="status"></div>
      </div>
      <p class="fluxatlas-shore-key" data-part="shore-key" hidden><span>Oldest</span><i></i><span>Newest</span></p>
      <p>Then draw a line square to the shore. Click once on land and once out on the water:</p>
      <button type="button" data-action="shore-measure">Measure across the lines</button>
      <div data-part="shore-result" role="status"></div>
      <button type="button" data-action="shore-save">Save my lines (.geojson)</button>
      <details class="fluxatlas-small"><summary>Give something back</summary>
        <p><a href="https://www.coastsnap.com" target="_blank" rel="noopener">CoastSnap</a> turns phone photos from a fixed spot into
          shorelines. Add photos at a station near you with their app, or
          <a href="https://www.coastsnap.com/contact/contact" target="_blank" rel="noopener">ask them about a new station</a>.</p>
        <p><a href="https://github.com/kvos/CoastSat" target="_blank" rel="noopener">CoastSat</a> maps sandy beaches from satellites. It
          runs on your own computer. Its makers take problems and offers of measured shorelines
          <a href="https://github.com/kvos/CoastSat/issues" target="_blank" rel="noopener">on GitHub</a>. The file saved above has a date on
          every line, so it can be compared with their results.</p>
        <p><a href="https://imagery.hotosm.org" target="_blank" rel="noopener">OpenAerialMap</a> takes drone pictures and lets anyone use
          them. Ask whoever looks after the place first.</p>
        <p>Nothing is sent from here. You choose what to share.</p>
      </details>
    </section>
`;

// What to say about a drone photo that was laid on the map.
export const ownWords = (name, { within_m, placed: { on, not, terrain, water, turn, east, north } }) => (on
  ? `${name}: on the map, lined up with ${on}. That moved it ${Math.hypot(east, north).toFixed(0)} m and turned it ${Math.abs(turn).toFixed(0)}° from what the drone wrote down. ` +
    `Two parts of its land agree to within ${Math.ceil(within_m)} m. The other picture can itself be metres off. ` +
    (water ? "Water, and 30 m of land beside it, was not used. " : "No water was found in it, so a bank that moved may have been used too. Check that roads or rocks line up. ") +
    (terrain ? "Public lidar gave the shape of the ground. " : "")
  : `${name}: on the map, from what the drone wrote down. It can be about ${Math.ceil(within_m)} m off. It was not lined up with another picture, because ${not}. `) +
  `Follow the top of the bank${terrain ? ": the beach below it can be drawn a few metres off" : ": the photo is drawn as if the ground were level, so lower ground is further off"}.`;

// What was found about one photo.
export function shiftWords(label, { failed, refused, within, east, north, turn }) {
  if (failed) return `${label}: not lined up, because ${failed}. Its lines were not moved.`;
  if (refused) {
    return `${label}: not lined up, because ${refused}${within ? ` (${within.toFixed(0)} m)` : ""}. Its lines were not moved. ` +
      `Do not trust a movement since this photo unless it is much larger than ${within ? `${within.toFixed(0)} m` : "10 to 20 m"}.`;
  }
  const way = [[north, "north", "south"], [east, "east", "west"]].filter(([value]) => Math.abs(value) >= 0.1)
    .map(([value, one, other]) => `${Math.abs(value).toFixed(1)} m ${value > 0 ? one : other}`).join(" and ");
  if (turn !== undefined) { // a drone photo, see photo-fit.js
    const turned = Math.abs(turn) >= 0.5 ? `, and turned by ${Math.abs(turn).toFixed(0)}°` : "";
    const place = `${way ? `${way} of where it should be` : "in place"}${turned}`;
    return `${label}: ${place}. ${way || turned ? "Its lines were moved back. " : ""}` +
      `Only land behind your line was compared. Two stretches of it agree to within ${Math.max(1, within).toFixed(0)} m.`;
  }
  return `${label}: ${way ? `${way} of where it should be. Its lines were moved back` : "already in place"}. ` +
    `Checked by holding back parts of the ground: right to within ${Math.max(1, within).toFixed(0)} m.`;
}

export class ShorePanel {
  // find gets an element of the panel or the Maps menu. on.step runs something in the worker, like step() in panel.js.
  // on.changed says that a drawing began or ended.
  // on.shared holds the pictures from OpenAerialMap that were found so far, by id.
  constructor(app, site, find, on) {
    Object.assign(this, { app, site, find, on });
    this.lines = []; // the client's own: { date, when, name, parts }. Replaced, never changed in place, so draw() can tell.
    this.australia = null;
    this.opened = 0; // how many of the client's own photos were opened, for their ids
    this.shifts = {}; // by photo: how far it is out of place against the newest one traced, or why that is not known
    this.tracer = new Drawer(site, "trace", { colour: "#be185d", path: true, onChange: () => this.traced() });
    this.ruler = new Drawer(site, "across", { colour: "#111827", line: true, onChange: () => this.measure() });
    const { map } = this;
    this.moved = () => this.listSatellites();
    this.redraw = () => this.draw();
    map?.on("moveend", this.moved);
    map?.on("styledata", this.redraw);
    this.forget = app.registerMapProtocol("pacific", pacificTile);
    this.input("shore-satellite").addEventListener("change", () => { this.draw(); this.listSatellites(); });
    this.input("shore-lines").addEventListener("change", ({ target }) => this.open(target.files[0]));
    this.input("shore-photos").addEventListener("change", ({ target }) => this.openPhotos([...target.files]));
    this.button("shore-trace").addEventListener("click", () => (this.tracer.corners ? this.tracer.finish() : this.startTrace()));
    this.button("shore-measure").addEventListener("click", () => (this.ruler.corners ? this.ruler.cancel() : this.ruler.start()));
    this.button("shore-save").addEventListener("click", () => this.save());
    this.button("shore-lineup").addEventListener("click", () => (this.liningUp ? this.stopLiningUp() : this.lineUp()));
    this.refresh(false);
    this.listSatellites();
  }

  say(text) { this.part("shore-message").textContent = text; }
  get map() { return this.app.getMap(); }
  get drawing() { return Boolean(this.tracer.corners || this.ruler.corners); }
  part(name) { return this.find(`[data-part="${name}"]`); }
  input(name) { return this.find(`input[name="${name}"]`); }
  button(name) { return this.find(`[data-action="${name}"]`); }

  // busy: another step is running, or another drawing tool is in use.
  refresh(busy) {
    this.button("shore-trace").disabled = busy || Boolean(this.ruler.corners);
    this.button("shore-measure").disabled = busy || Boolean(this.tracer.corners);
    this.button("shore-save").disabled = busy || !this.lines.length;
    this.input("shore-lines").disabled = busy || this.drawing;
    this.button("shore-lineup").disabled = busy || this.drawing;
    this.button("shore-trace").textContent = this.tracer.corners ? "Finish the line" : "Trace an edge";
    this.button("shore-measure").textContent = this.ruler.corners ? "Cancel" : "Measure across the lines";
  }

  // Satellites ------------------------------------------------------------------------------

  covering() {
    if (!this.input("shore-satellite").checked || !this.map) return null;
    const { lng, lat } = this.map.getCenter();
    return shoresAt([((lng + 540) % 360) - 180, lat]);
  }

  listSatellites() {
    const here = this.covering();
    this.tell(!this.input("shore-satellite").checked
      ? `Ready-made for ${SATELLITE_SHORES.map(({ label }) => label).join(", and ")}. Switching it on shows the providers which area you look at.`
      : !here ? "These do not cover the middle of the map. They exist for Australia and the Pacific islands so far."
        : `${here.label}. Average sea level each year, from pixels of 30 m, so a cliff shows its foot, not its top. ` +
          `${this.plain ? "" : "Dots: red where the shore moves back, blue where it moves out. "}${here.credit}.`);
    this.draw();
    if (here?.id === "australia") this.loadAustralia();
  }

  // The same words here and under Maps, which has a switch for these too.
  tell(text) {
    this.told = text;
    for (const note of [this.part("shore-note"), this.find("[data-shore-note]")]) if (note) note.textContent = text;
  }

  // The dots have the colours of a height change, so they are left out while one shows.
  hideRates(value) {
    this.plain = value;
    this.listSatellites();
  }

  async loadAustralia() {
    if (this.map.getZoom() < CLOSE - 1) {
      this.tell(`${this.told} Zoom in to see them.`);
      return;
    }
    const [west, south, east, north] = this.map.getBounds().toArray().flat();
    const [w, s, e, n] = this.australia?.bounds ?? [0, 0, 0, 0];
    if (west >= w && south >= s && east <= e && north <= n) return; // already here
    const [x, y] = [(east - west) / 4, (north - south) / 4];
    const bounds = [west - x, south - y, east + x, north + y];
    this.asking?.abort();
    this.asking = new AbortController();
    try {
      const found = await australianShores(bounds, AbortSignal.any([this.asking.signal, AbortSignal.timeout(40_000)]));
      this.australia = { bounds, ...found };
      this.draw();
    } catch (error) {
      if (error.name !== "AbortError") this.tell(`${this.told} They could not be loaded (${error.message}). Move the map to try again.`);
    }
  }

  // The client's own lines ------------------------------------------------------------------

  async open(file) {
    if (!file) return;
    const read = readLines(await file.text());
    this.input("shore-lines").value = "";
    if (read.refused) return this.say(`Refused: ${read.refused}`);
    const { epsg, lines, undated } = read;
    const add = () => {
      this.lines = [...this.lines, ...lines.map((line) =>
        ({ date: line.date, when: line.when, name: file.name, parts: line.points ? line.parts.flatMap(joinPoints) : line.parts }))];
      this.changed();
      const all = lines.flatMap(({ parts }) => parts.flat());
      const edge = (axis, most) => all.reduce((found, place) => most(found, place[axis]), all[0][axis]);
      this.site.zoomTo([edge(0, Math.min), edge(1, Math.min), edge(0, Math.max), edge(1, Math.max)]);
      this.say(`Opened ${lines.length} dated ${lines.length === 1 ? "line" : "lines"}.${undated ? ` ${undated} without a date were left out.` : ""}`);
    };
    const flat = lines.flatMap(({ parts }) => parts.flat());
    if (epsg === 4326) {
      if (flat.some(([x, y]) => Math.abs(x) > 180 || Math.abs(y) > 90)) {
        return this.say("Refused: the lines are not in longitude and latitude, and the file does not say what they are in.");
      }
      return add();
    }
    return this.on.step("degrees", "Placing the lines", { epsg, places: flat }, ({ places }) => {
      let i = 0;
      for (const line of lines) line.parts = line.parts.map((part) => part.map(() => places[i++]));
      add();
    });
  }

  // The photo on the map now, or undefined.
  photoOn() {
    const id = this.find('[data-map="photos"]')?.checked && this.part("photo").value;
    return id ? this.on.shared.get(id) ?? PHOTOS.find((photo) => photo.id === id) : undefined;
  }

  // Shared pictures have a day, so their year is filled in.
  photoChosen() {
    const { id, day } = this.photoOn() ?? {};
    if (id === this.lastPhoto || this.tracer.corners) return; // the client may have typed a year since
    this.lastPhoto = id;
    if (day) this.input("shore-year").value = day.slice(0, 4);
  }

  // The client's own drone photos join the list of aerial photos. note is where to say how it goes.
  async openPhotos(files, note = this.part("shore-photos-note")) {
    if (!files.length) return;
    this.opening?.terminate();
    for (const name of ["shore-photos-note", "own-note"]) this.part(name)?.replaceChildren(); // what was said about earlier ones
    const add = (text) => note.appendChild(Object.assign(document.createElement("p"), { textContent: text }));
    const worker = this.opening = new Worker(new URL("photo-worker.js", import.meta.url), { type: "module" });
    this.input("shore-photos").value = "";
    let last;
    for (const file of files) {
      const said = add(`Opening ${file.name}…`);
      const laid = await new Promise((resolve) => {
        worker.onmessage = ({ data }) => (data.doing ? said.textContent = `Opening ${file.name}: ${data.doing}. This takes about 10 seconds…` : resolve(data));
        worker.onerror = () => resolve({ failed: "this browser could not open it" });
        worker.postMessage({ open: file });
      });
      if (this.opening !== worker) return; // the panel closed, or other photos were chosen
      if (laid.refused || laid.failed) { said.textContent = `${file.name}: refused. ${laid.refused ?? laid.failed}`; continue; }
      const url = URL.createObjectURL(laid.picture);
      last = { ...laid, id: `own-${++this.opened}`, own: true, url, credit: "Your photo", label: `Yours${laid.day ? `, ${laid.day}` : ""}: ${file.name}`,
        source: { type: "image", url, coordinates: laid.corners } };
      this.on.shared.set(last.id, last);
      said.textContent = ownWords(file.name, laid);
    }
    worker.terminate();
    this.opening = null;
    if (last) this.on.opened(last);
    this.on.changed();
  }

  startTrace() {
    const year = Number(this.input("shore-year").value);
    if (!(year >= 1850 && year <= new Date().getFullYear())) {
      return this.say("Enter the year of the photo first. If it gives a range, use the middle.");
    }
    this.tracer.start();
    this.say("Click along the edge. Double-click, or press Enter, to finish.");
  }

  // Runs whenever the tracer draws. A finished trace becomes one of the lines.
  traced() {
    if (!this.tracer.corners && this.tracer.shapes.length) {
      const [corners] = this.tracer.shapes;
      this.tracer.shapes = [];
      const year = this.input("shore-year").value;
      const on = this.photoOn();
      const photo = on && (on.day || on.own || photosAt(corners[0]).includes(on)) ? on : undefined;
      const day = photo?.day?.startsWith(year) ? photo.day : null; // unless the client typed another year
      this.lines = [...this.lines, { date: day ?? year, when: day ? inYears(day) : Number(year) + 0.5, name: photo ? `traced on ${photo.label}` : "traced", photo: photo?.id, parts: [corners] }];
      this.tracer.draw();
      this.changed();
      this.say("Traced. Change the year and the photo to trace another.");
    }
    this.on.changed();
  }

  // Runs whenever the client's lines change. A photo is then checked again, because the newest one may be another.
  changed() {
    this.stopLiningUp();
    this.shifts = {};
    this.part("shore-lined").replaceChildren();
    this.part("shore-lineup").hidden = this.photosTraced().length < 2;
    const names = [...new Set(this.lines.map(({ name, date }) => (name.startsWith("traced") ? `${date}, ${name}` : name)))];
    this.part("shore-list").replaceChildren(...names.map((name) => {
      const mine = (line) => (line.name.startsWith("traced") ? `${line.date}, ${line.name}` : line.name) === name;
      const item = document.createElement("li");
      const count = this.lines.filter(mine).length;
      const remove = Object.assign(document.createElement("button"), { type: "button", textContent: "Remove" });
      remove.addEventListener("click", () => { this.lines = this.lines.filter((line) => !mine(line)); this.changed(); });
      item.append(`${name}${count > 1 ? ` (${count} lines)` : ""} `, remove);
      return item;
    }));
    this.draw();
    this.measure();
    this.on.changed();
  }

  save() {
    const link = Object.assign(document.createElement("a"), { download: "shorelines.geojson",
      href: URL.createObjectURL(new Blob([linesFile(this.placed())], { type: "application/geo+json" })) });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  }

  // Lining up the photos --------------------------------------------------------------------

  // The photos that lines were traced on. The agencies' come first, because they are placed more carefully. Each kind is newest first.
  photosTraced() { return [...PHOTOS, ...[...this.on.shared.values()].sort((a, b) => (b.day ?? "").localeCompare(a.day ?? ""))].filter(({ id }) => this.lines.some(({ photo }) => photo === id)); }

  // The lines, with those of a photo that is out of place moved back.
  placed() {
    return this.lines.map((line) => (this.shifts[line.photo]?.within ? putBack(line, this.shifts[line.photo]) : line));
  }

  stopLiningUp() {
    this.liningUp?.terminate();
    this.liningUp = null;
    this.button("shore-lineup").textContent = "Line up the photos";
  }

  async lineUp() {
    const [newest, ...older] = this.photosTraced();
    const corners = this.lines.filter(({ photo }) => photo).flatMap(({ parts }) => parts.flat());
    const point = [0, 1].map((axis) => corners.reduce((sum, corner) => sum + corner[axis], 0) / corners.length);
    const said = this.part("shore-lined");
    const tell = (text) => said.append(Object.assign(document.createElement("p"), { textContent: text }));
    said.replaceChildren();
    this.shifts = {};
    const small = ({ own, id }) => own || id.startsWith("shared-");
    if ([newest, ...older].some(small) && !this.ruler.shapes.length) {
      return tell("First draw the line across the shore, below, from land to water. Then only the land is compared, and a bank that moved cannot mislead it.");
    }
    const worker = new Worker(new URL("photo-worker.js", import.meta.url), { type: "module" });
    this.liningUp = worker;
    this.button("shore-lineup").textContent = "Stop";
    for (const [i, photo] of older.entries()) {
      const close = small(photo) || small(newest); // drone pictures cover too little ground for the usual way
      const at = photo.centre ?? newest.centre ?? point;
      const wait = Object.assign(document.createElement("p"), { textContent: `Comparing photo ${i + 1} of ${older.length}. This takes about 10 seconds…` });
      said.append(wait);
      const found = await new Promise((resolve) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = () => resolve({ failed: "this browser could not compare them" });
        const plain = ({ address, scheme, maxzoom, picture, corners }) => ({ address, scheme, maxzoom, picture, corners });
        worker.postMessage({ point: close ? at : point, photos: [plain(newest), plain(photo)],
          ...(close && { edges: [photo, newest].map(({ id }) => this.lines.find((line) => line.photo === id).parts[0]), land: this.ruler.shapes[0][0] }) });
      }).then((result) => (close && "turn" in result ? { ...result, east: -result.east, north: -result.north, point: at, within: Math.max(1, result.apart) } : result));
      if (this.liningUp !== worker) return; // stopped, or the lines changed
      wait.remove();
      this.shifts[photo.id] = found;
      tell(shiftWords(photo.label, found));
    }
    tell(`All compared with ${newest.label}, which may itself be out of place. That does not change how far the edge moved between photos. ` +
      "Only your lines move. The photos stay where they were, so a moved line no longer sits on the edge you traced.");
    this.stopLiningUp();
    this.draw();
    this.measure();
  }

  // How far the traced photos can still be from each other, or null if that was not measured for all of them.
  apart() {
    const found = this.photosTraced().slice(1).map(({ id }) => this.shifts[id]?.within);
    if (!found.length || found.includes(undefined) || this.lines.some(({ photo }) => !photo)) return null;
    const [first, second = 0] = found.sort((a, b) => b - a);
    return Math.max(1, Math.hypot(first, second)); // a pixel is about 1 m
  }

  // Measuring -------------------------------------------------------------------------------

  satelliteLines() {
    const here = this.covering();
    if (!here) return [];
    const features = here.id === "australia" ? this.australia?.lines.features ?? []
      : this.map.getSource("shore-pacific") ? this.map.querySourceFeatures("shore-pacific", { sourceLayer: "shorelines_annual" }) : [];
    return features.map(({ geometry, properties: { year } }) => ({ date: String(year), when: Number(year) + 0.5,
      parts: geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates }));
  }

  measure() {
    this.on.changed();
    const result = this.part("shore-result");
    const [across] = this.ruler.shapes;
    result.replaceChildren();
    if (this.ruler.corners || !across) return;
    const here = this.covering();
    const mine = this.placed();
    const groups = [["Your lines", mine], [here && `Satellites, ${here.label}`, this.satelliteLines()]].filter(([name, lines]) => name && lines.length);
    const add = (tag, text) => result.append(Object.assign(document.createElement(tag), { textContent: text }));
    if (!groups.length) add("p", "There are no lines to measure yet. Open, trace or switch on some first.");
    for (const [name, lines] of groups) {
      const found = movement(lines, across);
      if (lines !== mine) result.dataset.satellite = JSON.stringify({ rate: found.rate, range: found.range }); // for the tests
      if (here && lines !== mine && this.map.getZoom() < CLOSE) add("p", `${name}: zoom in further to measure these.`);
      else if (found.refused) add("p", `${name}: ${found.refused}`);
      else {
        add("p", `${name}. ${movementWords(found)}`);
        if (found.unclear.length) add("p", `Left out because they cross more than once: ${found.unclear.slice(0, 8).join(", ")}${found.unclear.length > 8 ? " and more" : ""}.`);
        result.append(this.chart(found.rows));
        result.append(this.reached(found.rows));
      }
    }
    if (groups.length) {
      const note = document.createElement("p");
      note.className = "fluxatlas-small";
      const apart = this.apart();
      note.textContent = "The range covers only the scatter of the lines. It leaves out errors they share. " +
        (this.covering() ? "Satellite shorelines also move with sand, storms and tide. " : "") +
        (apart ? `The photos were lined up to within about ${apart.toFixed(0)} m, so treat less than that between two photos as unproven. ` +
          "How carefully the edge was traced comes on top of that."
          : "Photos can be metres out of place. We suggest treating less than about 10 m between two photos as unproven, and more if they are from before 1980.");
      result.append(note);
    }
  }

  // When the edge could reach the place where the measuring line starts. See reach.js.
  reached(rows) {
    const box = document.createElement("details");
    box.dataset.part = "shore-reach";
    const add = (tag, text, to = box) => { const made = Object.assign(document.createElement(tag), { textContent: text }); to.append(made); return made; };
    add("summary", "Could it reach a house or a road?");
    add("p", "Start your line at the house or road. The chance is that by that year, lines like these will have shown the edge there at least once. A storm can cut further in for a while, and that is not counted.");
    const found = reach(rows);
    if (found.refused) { add("p", `No forecast: ${found.refused}.`); return box; }
    const years = yearsToShow(found.chances, new Date().getFullYear());
    if (!years.length) {
      add("p", `No forecast: the newest line is from ${rows.at(-1).date}. We look no further ahead than the lines go back, and at most ${FURTHEST} years.`);
      return box;
    }
    add("p", `From the start of your line to the edge: about ${say(found.now)} m in ${rows.at(-1).date.slice(0, 4)}.`);
    const label = add("label", "What is the edge? ");
    const kind = add("select", "", label);
    for (const [value, name] of [["bank", "A bank, bluff, cliff or frozen ground"], ["beach", "A sandy beach"]]) add("option", name, kind).value = value;
    kind.value = this.beach ? "beach" : "bank";
    const list = add("ul", "");
    const note = add("p", "");
    note.className = "fluxatlas-small";
    const show = () => {
      this.beach = kind.value === "beach"; // kept for the next line that is drawn
      list.replaceChildren();
      for (const { year, chance } of years) add("li", `By ${year}: ${chanceWords(chance, this.beach)}`, list);
      note.textContent = (this.beach ? "On 182 beaches in Australia, chances like these came true about as often as they said. "
        : "“We cannot say” does not mean safe. On a frozen bluff in Alaska, erosion sped up, and 40% of the places that the past made look safe were reached within 10 years. ") +
        "This expects the coming years to be like the past ones. It is not a safe distance for building.";
    };
    kind.addEventListener("change", show);
    show();
    return box;
  }

  // Position against time, with the water at the top.
  chart(rows) {
    const [width, height, left, right, top, bottom] = [340, 120, 40, 8, 8, 20];
    const metres = rows.map((row) => row.metres);
    const [low, high] = [Math.min(...metres), Math.max(...metres)];
    const [first, last] = [rows[0].when, rows.at(-1).when];
    const x = (when) => left + ((when - first) / (last - first)) * (width - left - right);
    const y = (value) => top + ((high - value) / (high - low || 1)) * (height - top - bottom);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `Position of the line from ${rows[0].date} to ${rows.at(-1).date}. Higher is further towards the water.`);
    svg.setAttribute("class", "fluxatlas-shore-chart");
    const draw = (tag, attributes, text) => {
      const item = document.createElementNS("http://www.w3.org/2000/svg", tag);
      for (const [name, value] of Object.entries(attributes)) item.setAttribute(name, value);
      if (text) item.textContent = text;
      svg.append(item);
      return item;
    };
    for (const [value, text] of [[high, `${(high - rows[0].metres).toFixed(0)} m`], [low, `${(low - rows[0].metres).toFixed(0)} m`]]) {
      draw("line", { x1: left, x2: width - right, y1: y(value), y2: y(value), class: "grid" });
      draw("text", { x: left - 5, y: y(value) + 4, "text-anchor": "end" }, text);
    }
    draw("polyline", { points: rows.map((row) => `${x(row.when)},${y(row.metres)}`).join(" ") });
    for (const row of rows) {
      const dot = draw("circle", { cx: x(row.when), cy: y(row.metres), r: rows.length > 60 ? 2 : 3.5 });
      dot.append(Object.assign(document.createElementNS("http://www.w3.org/2000/svg", "title"),
        { textContent: `${row.date}: ${(row.metres - rows[0].metres).toFixed(1)} m` }));
    }
    draw("text", { x: left, y: height - 5 }, rows[0].date);
    draw("text", { x: width - right, y: height - 5, "text-anchor": "end" }, rows.at(-1).date);
    return svg;
  }

  // Drawing ---------------------------------------------------------------------------------

  // Puts the lines on the map, or takes them off. Safe to call again at any time.
  draw() {
    const { map } = this;
    if (!map?.getStyle()) return;
    const here = this.covering();
    const set = (id, source, layers) => {
      if (source && !map.getSource(id)) map.addSource(id, source);
      for (const layer of layers) {
        const shows = source && !(this.plain && layer.id.endsWith("-dots"));
        if (!shows && map.getLayer(layer.id)) map.removeLayer(layer.id);
        if (shows && !map.getLayer(layer.id)) {
          const above = map.getStyle().layers.find((other) => other.id.startsWith("fluxatlas-draw-"))?.id;
          map.addLayer({ source: id, ...layer }, above);
        }
      }
      if (!source && map.getSource(id)) map.removeSource(id);
    };
    const loaded = here?.id === "australia" && this.australia;
    for (const shore of SATELLITE_SHORES) {
      const on = here === shore && (shore.id === "pacific" || loaded);
      const { sources, layers } = shoreLayers(shore, this.australia ?? {});
      for (const [id, source] of Object.entries(sources)) set(id, on && source, layers.filter((layer) => layer.source === id));
    }
    if (loaded && this.drawn !== this.australia) {
      map.getSource("shore-australia").setData(this.australia.lines);
      map.getSource("shore-australia-rates").setData(this.australia.rates);
      this.drawn = this.australia;
    }
    if (!loaded) this.drawn = null;

    const ages = this.lines.map(({ when }) => when);
    const [first, last] = [Math.min(...ages), Math.max(...ages)];
    const mine = { type: "FeatureCollection", features: this.placed().map(({ when, parts }) => ({ type: "Feature",
      properties: { age: last > first ? (when - first) / (last - first) : 1 }, geometry: { type: "MultiLineString", coordinates: parts } })) };
    set("shore-mine", this.lines.length > 0 && { type: "geojson", data: mine },
      [{ id: "shore-mine-lines", type: "line", paint: { "line-color": byAge(["get", "age"]), "line-width": 2.5 } }]);
    const now = JSON.stringify(mine);
    if (this.lines.length && this.shown !== now) {
      map.getSource("shore-mine").setData(mine);
      this.shown = now;
    }
    this.part("shore-key").hidden = !here && this.lines.length < 2;
  }

  // The client has something here that clear() would take away.
  get holds() { return Boolean(this.lines.length || this.ruler.shapes.length || this.opening || [...this.on.shared.values()].some(({ own }) => own)); }

  // Forgets the client's own lines and photos. The yearly shorelines are a map, and stay.
  clear() {
    this.forgetPhotos();
    this.tracer.remove();
    this.ruler.remove();
    this.lines = [];
    this.lastPhoto = undefined;
    for (const name of ["shore-lines", "shore-year"]) this.input(name).value = "";
    for (const name of ["shore-photos-note", "own-note", "shore-result"]) this.part(name).replaceChildren();
    this.changed();
    this.say("");
  }

  forgetPhotos() {
    this.opening?.terminate();
    this.opening = null;
    for (const [id, { own, url }] of [...this.on.shared]) {
      if (url) URL.revokeObjectURL(url);
      if (own) this.on.shared.delete(id);
    }
  }

  close() {
    this.stopLiningUp();
    this.forgetPhotos();
    this.map?.off("moveend", this.moved);
    this.map?.off("styledata", this.redraw);
    this.tracer.remove();
    this.ruler.remove();
    this.lines = [];
    this.input("shore-satellite").checked = false;
    this.draw();
    this.forget?.();
  }
}
