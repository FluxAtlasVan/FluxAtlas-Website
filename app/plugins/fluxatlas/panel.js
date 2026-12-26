// The steps a client follows: scan, baseline, stable ground, alignment, measuring.
import { EARLIEST, dateFromName, isPossible, today } from "./dates.js";
import { Drawer, SiteMap } from "./map.js";
import { download, openReport } from "./report.js";
import { drawSection, drawSlice } from "./section.js";
import { PHOTO_LAYERS, PHOTO_SOURCES, photosAt } from "./photos.js";
import { SHORE_PANEL, ShorePanel } from "./shore-panel.js";
import { MAP_LAYERS, MAP_SOURCES, depthTile, reliefTile, structuresIn } from "./surroundings.js";
import { openView } from "./view3d.js";
import { waterTile } from "./water.js";
import { EMAIL, comparisonWords, distanceWords, refusalEmail } from "./words.js";

const PANEL = `
  <div class="fluxatlas">
    <p class="fluxatlas-note" data-part="guide"></p>
    <section>
      <label>Open a saved project <input name="project" type="file" accept=".fluxatlas"></label>
      <p data-part="project-info"></p>
    </section>

    <section>
      <h3>Background maps</h3>
      <label class="fluxatlas-inline"><input type="checkbox" data-map="relief"> Relief and sea floor</label>
      <label class="fluxatlas-inline"><input type="checkbox" data-map="satellite"> Satellite, once you zoom in</label>
      <label class="fluxatlas-inline"><input type="checkbox" data-map="photos"> Aerial photos, close up</label>
      <select data-part="photo" aria-label="Aerial photo" hidden></select>
      <p class="fluxatlas-small" data-part="photo-note" hidden></p>
      <label class="fluxatlas-inline"><input type="checkbox" data-map="lidar"> Shaded lidar ground, close up</label>
      <label class="fluxatlas-inline"><input type="checkbox" data-map="water"> Water change, 1984 to 2021</label>
      <p class="fluxatlas-small" data-part="water-key" hidden><span class="fluxatlas-spread">Water spread</span>
        <span class="fluxatlas-withdrew">Water withdrew</span></p>
      <label class="fluxatlas-inline"><input type="checkbox" data-map="streets"> Roads and buildings, close up</label>
      <p class="fluxatlas-small" data-part="map-note"></p>
      <p class="fluxatlas-small">For finding your way, not for measuring: they are metres out of place in parts, old
        photos most of all. The map
        providers can see which area you look at, including around a scan, but never the scan. To keep a place
        private, untick them all before you open it.</p>
      <label>Or your own picture: a drone or satellite GeoTIFF (.tif)
        <input name="image" type="file" accept=".tif,.tiff"></label>
      <div data-part="image-tools" hidden>
        <button type="button" data-action="sharpen">Sharpen this view</button>
        <button type="button" data-action="swap">Swap red and blue</button>
        <button type="button" data-action="remove-image">Remove</button>
      </div>
      <p data-part="image-info"></p>
      <details class="fluxatlas-small"><summary>Where to get a newer or sharper picture</summary>
        <p>To buy: <a href="https://explore.skywatch.com" target="_blank" rel="noopener">SkyWatch</a>,
          <a href="https://app.skyfi.com" target="_blank" rel="noopener">SkyFi</a> and
          <a href="https://up42.com" target="_blank" rel="noopener">UP42</a> sell pictures from many satellites. Ask for an
          <strong>orthorectified GeoTIFF in natural colour</strong>, then open it above. We earn nothing from these links.</p>
        <p>Free: <a href="https://browser.dataspace.copernicus.eu" target="_blank" rel="noopener">Copernicus Browser</a> has a 10 m
          picture every few days. <a href="https://map.openaerialmap.org" target="_blank" rel="noopener">OpenAerialMap</a> has drone
          pictures that people share, and takes yours.</p>
        <p>Your picture is opened on this computer and never sent. It is for looking at: nothing is measured from it.</p>
      </details>
    </section>
${SHORE_PANEL}
    <section>
      <h3>1. Scan</h3>
      <label>Georeferenced LAS file <input name="scan" type="file" accept=".las"></label>
      <p data-part="scan-info"></p>
      <label>Day it was scanned <input name="scan-date" type="date"></label>
    </section>

    <section>
      <h3>2. Baseline</h3>
      <label>Your survey: GeoTIFF, or .bin with .hdr
        <input name="survey" type="file" accept=".tif,.tiff,.bin,.hdr" multiple></label>
      <label>Or your first scan of this place (.las)
        <input name="first" type="file" accept=".las"></label>
      <label data-part="first-day" hidden>Day the first scan was made
        <input name="first-date" type="date"></label>
      <p>Or public lidar, where a country shares it:</p>
      <button type="button" data-action="search">Find public terrain</button>
      <p class="fluxatlas-small" data-part="who">Only the mapping agencies that cover the place are asked. They will see
        roughly where the scan is. The scan itself is never sent.</p>
      <div data-part="sources" hidden>
        <select aria-label="Public terrain found"></select>
        <button type="button" data-action="stream">Use this terrain</button>
        <p class="fluxatlas-small" data-part="credit"></p>
      </div>
      <p data-part="baseline-info"></p>
    </section>

    <section>
      <h3>3. Stable ground</h3>
      <p>Outline ground that has not moved since the baseline, as it appears on the scan. Include
        slopes or bumps, not only flat ground.</p>
      <button type="button" data-action="draw">Draw an area</button>
      <button type="button" data-action="clear">Clear</button>
      <p data-part="areas"></p>
      <button type="button" data-action="structures">Look for roads and buildings</button>
      <p class="fluxatlas-small">Asks OpenStreetMap, through OpenFreeMap, which will see the area to within about 1 km.</p>
      <p data-part="structures"></p>
      <label class="fluxatlas-inline"><input name="whole" type="checkbox">
        Nothing in this scan has moved</label>
    </section>

    <section>
      <h3>4. Align</h3>
      <button type="button" data-action="align">Align scan</button>
      <p data-part="needed"></p>
      <div data-part="status" role="status"></div>
      <progress max="1" hidden></progress>
      <div data-part="result" hidden>
        <p data-part="verdict"></p>
        <ul data-part="reasons"></ul>
        <p data-part="help" hidden><a>Email us about this site</a>. You can read and change the email before you
          send it. It holds the reasons above, but not your scan, its name or its location. Or write
          to ${EMAIL}.</p>
        <p class="fluxatlas-warning" data-part="relative" hidden>Relative change only: the baseline is a
          phone scan, so its own position errors remain.</p>
        <details>
          <summary>Details</summary>
          <table>
            <tr><th>East</th><td><span data-value="d_east"></span> m</td></tr>
            <tr><th>North</th><td><span data-value="d_north"></span> m</td></tr>
            <tr><th>Up</th><td><span data-value="d_up"></span> m</td></tr>
            <tr><th>Turn (counterclockwise)</th><td><span data-value="yaw_deg"></span>°</td></tr>
            <tr><th>Likely sideways error at the edge</th><td><span data-value="position_uncertainty_m"></span> m</td></tr>
            <tr><th>Misfit, best 60%</th><td><span data-value="rms_m"></span> m</td></tr>
            <tr><th>Misfit on ground left out</th><td><span data-value="held_out_rms_m"></span> m</td></tr>
            <tr><th>Stable ground used</th><td><span data-value="stable_m2"></span> m²</td></tr>
            <tr><th>Height reference</th><td><span data-value="height_reference"></span></td></tr>
          </table>
        </details>
        <p class="fluxatlas-small" data-value="note"></p>
      </div>
    </section>

    <section data-part="measure" hidden>
      <h3>5. Measure change</h3>
      <p>The map shows height change since the baseline:</p>
      <div class="fluxatlas-ramp" data-part="ramp"></div>
      <p class="fluxatlas-ends"><span data-part="loss"></span><span>no change</span><span data-part="gain"></span></p>
      <p class="fluxatlas-small">The colours are see-through, here and on the map, so the ground shows behind
        them. To change that, use Opacity for Height change in the Layers panel.</p>
      <button type="button" data-action="volume">Outline an area for volume</button>
      <p data-part="volume"></p>
      <p class="fluxatlas-small" data-part="volume-notes"></p>
      <button type="button" data-action="retreat">Draw a line across an edge</button>
      <p data-part="retreat"></p>
      <p class="fluxatlas-small" data-part="retreat-notes"></p>
      <div class="fluxatlas-section" data-part="section"></div>
      <p class="fluxatlas-small">Ranges are 95%, tested on made-up banks only. They do not include errors
        in the baseline, plants, or even sinking of the whole scan.</p>
      <button type="button" data-action="report">Make a report</button>
      <p class="fluxatlas-small" data-part="report-needs">Measure a volume or an edge first.</p>
      <button type="button" data-action="save">Save project</button>
      <p class="fluxatlas-small">Saves one small file on this computer. It holds the site's position, the
        ground on both dates and the results, but not the scan files. Share it only with people who may see
        the site.</p>
    </section>

    <section data-part="three" hidden>
      <h3>6. Compare in 3D <span class="fluxatlas-tag">Experimental</span></h3>
      <p>The map above has one height for each spot, so it cannot see under an overhang. This compares the whole
        surface of two phone scans, undercuts included.</p>
      <p class="fluxatlas-warning" data-part="three-needs">This needs two phone scans. Choose your first scan as the baseline.</p>
      <button type="button" data-action="compare3d">Compare in 3D</button>
      <p data-part="three-result"></p>
      <button type="button" data-action="slice3d">Draw a line for a true cross-section</button>
      <p data-part="slice-info"></p>
      <div class="fluxatlas-section" data-part="slice"></div>
      <p class="fluxatlas-small">It gives distances, not volumes. It has only been tested on made-up banks, so check it
        against a tape measure before you rely on it. It cannot see even sinking of the whole scan, or ground that
        plants hide or the phone missed. It is not kept in a saved project or a report yet.</p>
    </section>

    <section>
      <p class="fluxatlas-small">Limits are provisional. Files stay on this computer. Built on
        <a href="GEOLIBRE-LICENSE.txt" target="_blank">GeoLibre (MIT licence)</a>.</p>
    </section>
  </div>`;

const CHANGE_OPACITY = 0.5; // so that the ground can be seen through the change

const GOOD_SCAN_M2 = 200; // the same advice as the public page
const GOOD_STABLE_M2 = 100; // see core/tests/stable_ground_trials.py

// Which background maps this person last chose, on this computer. At first, the relief.
const MAPS_KEY = "fluxatlas-maps";
function savedMaps() {
  try {
    const saved = JSON.parse(localStorage.getItem(MAPS_KEY));
    if (Array.isArray(saved)) return saved.filter((name) => MAP_LAYERS.some(({ choice }) => choice === name));
  } catch { /* storage is off, or holds something else */ }
  return ["relief"];
}
function saveMaps(names) {
  try { localStorage.setItem(MAPS_KEY, JSON.stringify(names)); } catch { /* storage is off */ }
}

// Square metres inside a small outline of longitudes and latitudes.
export function areaM2(corners) {
  const [[, latitude]] = corners;
  const [x, y] = [111_320 * Math.cos((latitude * Math.PI) / 180), 111_320];
  const twice = corners.reduce((sum, [e, n], i) => {
    const [e2, n2] = corners[(i + 1) % corners.length];
    return sum + (e - corners[0][0]) * (n2 - corners[0][1]) - (e2 - corners[0][0]) * (n - corners[0][1]);
  }, 0);
  return Math.abs(twice * x * y) / 2;
}

const signed = (value, digits = 3) => (value >= 0 ? "+" : "") + value.toFixed(digits);

// Sends commands to worker.js, one at a time, and passes on its progress.
class Helper {
  constructor(onProgress) {
    this.onProgress = onProgress;
    this.waiting = new Map();
    this.nextId = 1;
    this.memoryMb = 0;
  }

  ask(command, stage, details = {}) {
    this.worker ??= this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ id, command, stage, ...details });
    });
  }

  start() {
    const worker = new Worker(new URL("worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      const request = this.waiting.get(data.id);
      if (!request) return;
      if ("stage" in data) return this.onProgress(data);
      this.waiting.delete(data.id);
      if ("error" in data) return request.reject(new Error(data.error));
      this.memoryMb = data.memoryMb;
      request.resolve(data.result);
    };
    worker.onerror = (event) => {
      this.stop(new Error(event.message || "the helper could not start"));
    };
    return worker;
  }

  stop(error = new Error("the panel was closed")) {
    this.worker?.terminate();
    this.worker = undefined;
    for (const { reject } of this.waiting.values()) reject(error);
    this.waiting.clear();
  }
}

export function render(container, app) {
  container.innerHTML = PANEL;
  const part = (name) => container.querySelector(`[data-part="${name}"]`);
  const input = (name) => container.querySelector(`input[name="${name}"]`);
  const button = (name) => container.querySelector(`[data-action="${name}"]`);
  const bar = container.querySelector("progress");
  const sourceList = container.querySelector('[data-part="sources"] select');

  const site = new SiteMap(app);
  window.fluxatlasMap = app.getMap(); // for the tests
  const drawer = new Drawer(site, "stable", { colour: "#15803d", onChange: refresh });
  // Not filled, because that would tint the change colours inside it.
  const areaDrawer = new Drawer(site, "volume", { colour: "#7c3aed", fill: 0, single: true, onChange: () => measured(areaDrawer) });
  const lineDrawer = new Drawer(site, "line", { colour: "#7c3aed", line: true, onChange: () => measured(lineDrawer) });
  const sliceDrawer = new Drawer(site, "slice", { colour: "#0f766e", line: true, onChange: () => sliced() });
  const measurers = [areaDrawer, lineDrawer, sliceDrawer];
  let shore; // made once the maps are up
  const state = { busy: false, scan: null, baseline: null, sources: [], measured: new Map(), results: {}, saved: null, checked: null, pictures: {} };

  const helper = new Helper(({ progress, stage }) => {
    part("status").textContent = `${stage}…`;
    if (progress === null) bar.removeAttribute("value");
    else bar.value = progress;
  });

  for (const name of ["scan-date", "first-date"]) {
    Object.assign(input(name), { min: EARLIEST, max: today() });
    input(name).addEventListener("change", refresh);
  }

  // The colour scale, over the same pictures that lie behind the change on the map.
  function drawRamp() {
    part("ramp").replaceChildren(...site.looks().map(({ name, url, opacity }) => {
      const layer = document.createElement("div");
      if (name !== "change") layer.style.backgroundImage = `url("${url}")`;
      layer.dataset.layer = name;
      layer.style.opacity = opacity;
      return layer;
    }));
  }
  const watched = app.getMap();
  watched?.on("styledata", drawRamp);

  // Background maps ---------------------------------------------------------------------------

  const protocols = Object.entries({ gem15: reliefTile, gebco: depthTile, water: waterTile })
    .map(([name, tile]) => app.registerMapProtocol(name, tile)); // calling each one forgets it
  const maps = new Set(savedMaps());
  // The photo that is chosen goes above the relief and beneath the lidar shading.
  const above = MAP_LAYERS.findIndex(({ choice }) => choice === "lidar");
  const mapLayers = [...MAP_LAYERS.slice(0, above), ...PHOTO_LAYERS, ...MAP_LAYERS.slice(above)];
  const mapSources = { ...MAP_SOURCES, ...PHOTO_SOURCES };
  const photoList = part("photo");
  // GeoLibre drops layers it does not know when it changes its own background, so this runs again after changes.
  function drawMaps() {
    site.background(mapSources, mapLayers, maps.has("photos") && photoList.value ? new Set([...maps, photoList.value]) : maps);
  }
  // Offers the photos of the place in the middle of the map, and keeps the one chosen while it is among them.
  function listPhotos() {
    const on = maps.has("photos");
    const centre = app.getMap()?.getCenter();
    const photos = on && centre ? photosAt([centre.lng, centre.lat]) : [];
    if (photos.map(({ id }) => id).join() !== [...photoList.options].map(({ value }) => value).join()) {
      const before = photoList.value;
      photoList.replaceChildren(...photos.map(({ id, label }) => new Option(label, id)));
      if (photos.some(({ id }) => id === before)) photoList.value = before;
    }
    photoList.hidden = !photos.length;
    part("photo-note").hidden = !on;
    part("photo-note").textContent = photos.length ? "Zoom in to about a town. Blank areas were not flown."
      : "We know of no open aerial photos for the middle of the map.";
    drawMaps();
  }
  photoList.addEventListener("change", drawMaps);
  function setMap(name, on) {
    if (on) maps.add(name);
    else maps.delete(name);
    container.querySelector(`[data-map="${name}"]`).checked = on;
    part("water-key").hidden = !maps.has("water");
    part("map-note").textContent = "";
    listPhotos();
  }
  for (const box of container.querySelectorAll("[data-map]")) {
    box.checked = maps.has(box.dataset.map);
    box.addEventListener("change", () => {
      if (box.dataset.map === "streets") state.streetsForScan = false;
      setMap(box.dataset.map, box.checked);
      saveMaps([...maps].filter((name) => name !== "streets" || !state.streetsForScan));
    });
  }
  part("water-key").hidden = !maps.has("water");
  watched?.on("styledata", drawMaps);
  watched?.on("moveend", listPhotos);
  listPhotos();
  shore = new ShorePanel(app, site, container, { step, changed: refresh });

  // What is still missing before the scan can be aligned, or "".
  function needed() {
    const [day, firstDay] = [input("scan-date").value, input("first-date").value];
    if (!state.scan) return "Choose a scan.";
    if (!isPossible(day)) return "Enter the day the scan was made.";
    if (!state.baseline) return "Choose a baseline.";
    if (state.baseline.relative_only) {
      if (!isPossible(firstDay)) return "Enter the day the first scan was made.";
      if (firstDay >= day) return "The first scan must be from an earlier day than the scan.";
    }
    if (!drawer.shapes.length && !input("whole").checked) return "Outline stable ground.";
    return "";
  }

  function refresh() {
    const drawing = drawer.corners !== null;
    const measuring = measurers.some(({ corners }) => corners) || Boolean(shore?.drawing);
    const count = drawer.shapes.length;
    const stableM2 = drawer.shapes.reduce((sum, shape) => sum + areaM2(shape), 0);
    const whole = input("whole").checked;
    for (const control of container.querySelectorAll("input[type=file]")) control.disabled = state.busy || drawing || measuring;
    for (const name of ["survey", "first"]) input(name).disabled ||= !state.scan;
    button("search").disabled = button("stream").disabled = state.busy || !state.scan;
    button("draw").disabled = state.busy || measuring || !state.scan || whole;
    button("clear").disabled = state.busy || measuring || (!count && !drawing);
    button("structures").disabled = state.busy || !state.scan;
    button("align").disabled = state.busy || drawing || measuring || needed() !== "";
    shore?.refresh(state.busy || drawing || measurers.some(({ corners }) => corners));
    part("needed").textContent = needed();
    part("first-day").hidden = !state.baseline?.relative_only;
    const others = (mine) => state.busy || drawing || shore?.drawing || measurers.some((one) => one !== mine && one.corners);
    const phones = Boolean(state.scan && state.baseline?.relative_only);
    part("three-needs").hidden = phones;
    button("compare3d").disabled = measuring || others() || !phones;
    button("compare3d").textContent = state.three ? "Open the 3D view" : "Compare in 3D";
    button("slice3d").disabled = others(sliceDrawer) || !phones;
    button("slice3d").textContent = sliceDrawer.corners ? "Cancel" : "Draw a line for a true cross-section";
    button("volume").disabled = others(areaDrawer);
    const something = Boolean(state.results.volume || (state.results.retreat && !state.results.retreat.no_edge));
    button("report").disabled = state.busy || drawing || measuring || !something;
    part("report-needs").hidden = something;
    button("save").disabled = state.busy || drawing || measuring;
    button("retreat").disabled = others(lineDrawer);
    button("volume").textContent = areaDrawer.corners ? "Finish this area" : "Outline an area for volume";
    button("retreat").textContent = lineDrawer.corners ? "Cancel" : "Draw a line across an edge";
    button("draw").textContent = drawing ? "Finish this area" : "Draw an area";
    part("areas").textContent = drawing
      ? "Click the map to add corners. Press Enter to finish, or Escape to cancel."
      : count ? `${count} area${count > 1 ? "s" : ""} outlined, about ${stableM2.toFixed(0)} m².` +
        (stableM2 < GOOD_STABLE_M2 ? ` Less than ${GOOD_STABLE_M2} m² is often refused.` : "") : "";
  }

  // Runs one step: shows progress, and shows any refusal or error in the status line.
  function step(...details) {
    state.running = run(...details);
    return state.running;
  }

  async function run(command, stage, details, done) {
    state.busy = true;
    part("status").textContent = `${stage}…`;
    bar.hidden = false;
    bar.removeAttribute("value");
    refresh();
    try {
      const result = await helper.ask(command, stage, details);
      if (result.refused) part("status").textContent = `Refused: ${result.refused}`;
      else {
        part("status").textContent = "Finished.";
        done(result);
      }
    } catch (error) {
      part("status").textContent = `Something went wrong: ${error.message}`;
    } finally {
      state.busy = false;
      bar.hidden = true;
      container.firstElementChild.dataset.memoryMb = helper.memoryMb.toFixed(0);
      refresh();
    }
  }

  function forgetResult() {
    part("result").hidden = true;
    part("measure").hidden = part("three").hidden = true;
    state.three = null;
    for (const name of ["volume", "volume-notes", "retreat", "retreat-notes", "section", "three-result", "slice-info", "slice"]) part(name).replaceChildren();
    state.measured.clear();
    state.results = {};
    state.checked = null;
    part("project-info").textContent = "";
    for (const measurer of measurers) measurer.remove();
    site.hide("change");
  }

  // Called whenever a measuring shape changes. Measures each finished shape once.
  function measured(measurer) {
    refresh();
    const [shape] = measurer.shapes;
    if (!shape || measurer.corners || state.measured.get(measurer) === shape) return;
    state.measured.set(measurer, shape);
    const kind = measurer === areaDrawer ? "volume" : "retreat";
    delete state.results[kind];
    const keep = (show) => (result) => { state.results[kind] = result; show(result); };
    if (kind === "volume") step("volume", "Measuring the volume", { area: shape }, keep(showVolume));
    else step("retreat", "Measuring along the line", { line: shape }, keep(showRetreat));
  }

  function compare3d() {
    if (state.three) return openView(state.three);
    return step("compare3d", "Comparing in 3D", {}, (result) => {
      state.three = result;
      part("three-result").textContent = comparisonWords(result);
      openView(result);
    });
  }

  function sliced() {
    refresh();
    const [shape] = sliceDrawer.shapes;
    if (!shape || sliceDrawer.corners || state.measured.get(sliceDrawer) === shape) return;
    state.measured.set(sliceDrawer, shape);
    step("slice3d", "Cutting through both scans", { line: shape }, (result) => {
      part("slice-info").textContent = "Points of both scans within 10 cm of the line, at true scale.";
      drawSlice(part("slice"), result);
    });
  }

  function showVolume({ net_m3, range_m3, area_m2, covered, steep }) {
    const digits = range_m3 < 1 ? 1 : 0;
    const range = Math.max(range_m3, 0.1).toFixed(digits);
    const [low, high] = [net_m3 - range_m3, net_m3 + range_m3];
    part("volume").textContent = low <= 0 && high >= 0
      ? `No clear change in volume: ${signed(net_m3, digits)} ± ${range} m³.`
      : `${net_m3 < 0 ? "Lost" : "Gained"} ${Math.abs(net_m3).toFixed(digits)} ± ${range} m³.`;
    part("volume-notes").textContent = `Measured over ${area_m2.toFixed(0)} m².` +
      (covered < 0.95 ? ` Only ${(100 * covered).toFixed(0)}% of the outline was measured. The rest is not included.` : "") +
      (steep > 0.2 ? ` ${(100 * steep).toFixed(0)}% is steeper than 45°, where volume is less certain.` : "");
  }

  function showRetreat(result) {
    drawSection(part("section"), result.section);
    if (result.no_edge) {
      part("retreat").textContent = `Retreat not measured. ${result.no_edge}`;
      part("retreat-notes").textContent = "";
      return;
    }
    const { mean_m, range_m, least_m, most_m, profiles, missed } = result;
    part("retreat").textContent = Math.abs(mean_m) <= range_m
      ? `No clear movement of the edge: ${signed(mean_m, 2)} ± ${range_m.toFixed(2)} m.`
      : `The edge moved ${mean_m > 0 ? "back" : "forward"} ${Math.abs(mean_m).toFixed(2)} ± ${range_m.toFixed(2)} m.`;
    part("retreat-notes").textContent = `Average of ${profiles} profiles over 10 m of edge, from ` +
      `${signed(least_m, 2)} to ${signed(most_m, 2)} m. Positive is back toward the start of the line.` +
      (missed ? ` The edge was not found on ${missed} more.` : "");
  }

  function forgetBaseline() {
    state.baseline = state.saved = state.sourcesSaved = null;
    part("baseline-info").textContent = "";
    site.hide("baseline");
    forgetResult();
  }

  function forgetScan() {
    state.scan = null;
    state.want3d = false;
    part("guide").textContent = "";
    forgetBaseline();
    drawer.reset();
    site.hide("scan");
    part("scan-info").textContent = "";
    part("sources").hidden = true;
    part("structures").textContent = "";
    if (state.streetsForScan) setMap("streets", false);
    state.streetsForScan = false;
    input("whole").checked = false;
    for (const name of ["survey", "first", "scan-date", "first-date"]) input(name).value = "";
  }

  function useBaseline(command, stage, details, name) {
    forgetBaseline();
    return step(command, stage, details, (result) => {
      state.baseline = { ...result, name };
      state.pictures.baseline = result.picture;
      site.show("baseline", "Baseline", result.picture);
      part("baseline-info").textContent =
        `${name}: ${Number(result.cell_m.toFixed(3))} m cells. Height reference: ${result.height_reference}.` +
        (/not stated|unknown/.test(result.height_reference) ? " Heights are only used to compare the two dates." : "");
    });
  }

  input("scan").addEventListener("change", ({ target }) => {
    const [file] = target.files;
    if (!file) return;
    forgetScan();
    input("project").value = "";
    input("scan-date").value = dateFromName(file.name);
    step("loadScan", "Reading the scan", { file }, (result) => {
      state.scan = result;
      site.show("scan", "Scan, as uploaded", result.picture);
      site.zoomTo(result.bounds);
      part("scan-info").textContent = `${(result.points / 1e6).toFixed(1)} million points, ` +
        `${result.width_m.toFixed(0)} × ${result.height_m.toFixed(0)} m, about ${result.area_m2.toFixed(0)} m² of ground.` +
        (result.area_m2 < GOOD_SCAN_M2 ? ` We suggest ${GOOD_SCAN_M2} m² or more. A smaller scan is refused more often.` : "") +
        (result.thinning > 1 ? ` This is a large scan, so 1 in every ${result.thinning} points is used.` : "") +
        (state.lookedAt ? distanceWords(state.lookedAt, result.bounds) : "") +
        (input("scan-date").value ? " The day below comes from the file name. Please check it." : "");
    });
  });

  // The client's own picture. swapped is remembered while the same file is open.
  function showImage(bounds) {
    const { file, swapped } = state.image;
    step("image", "Reading the picture", { file, bounds, swap: swapped }, (result) => {
      const first = !state.image.bounds;
      if (first) state.image.bounds = result.bounds;
      state.image.shown = bounds;
      site.show("image", file.name, result.picture);
      if (first) site.zoomTo(result.bounds);
      part("image-tools").hidden = false;
      part("image-info").textContent = `${file.name}, shown with pixels of ${Number(result.cell_m.toPrecision(2))} m.` +
        (result.shrunk ? " The file is sharper than this. Zoom in, then press Sharpen this view." : "");
    });
  }
  function forgetImage() {
    state.image = null;
    site.hide("image");
    input("image").value = "";
    part("image-tools").hidden = true;
    part("image-info").textContent = "";
  }
  input("image").addEventListener("change", ({ target }) => {
    const [file] = target.files;
    if (!file) return;
    site.hide("image");
    part("image-tools").hidden = true;
    part("image-info").textContent = "";
    state.image = { file, swapped: false, bounds: null, shown: null };
    showImage(null);
  });
  button("sharpen").addEventListener("click", () => showImage(app.getMap().getBounds().toArray().flat()));
  button("swap").addEventListener("click", () => { state.image.swapped = !state.image.swapped; showImage(state.image.shown); });
  button("remove-image").addEventListener("click", forgetImage);

  input("survey").addEventListener("change", ({ target }) => {
    const files = [...target.files];
    if (!files.length) return;
    input("first").value = "";
    const find = (...endings) => files.find(({ name }) => endings.some((end) => name.toLowerCase().endsWith(end)));
    const [tiff, grid, header] = [find(".tif", ".tiff"), find(".bin"), find(".hdr")];
    if (tiff) useBaseline("terrain", "Reading the survey", { source: tiff }, "Your survey");
    else if (grid && header) useBaseline("gridFiles", "Reading the survey", { grid, header }, "Your survey");
    else {
      forgetBaseline();
      part("status").textContent = "Select both files of the pair: the .bin and the .hdr.";
      refresh();
    }
  });

  input("first").addEventListener("change", ({ target }) => {
    const [file] = target.files;
    if (!file) return;
    input("survey").value = "";
    input("first-date").value = dateFromName(file.name);
    useBaseline("firstScan", "Reading the first scan", { file }, "Your first scan");
  });

  button("search").addEventListener("click", () => {
    part("sources").hidden = true;
    step("search", "Looking for public terrain", { bounds: state.scan.bounds }, ({ sources, failed, asked }) => {
      state.sources = sources;
      sourceList.replaceChildren(...sources.map(({ label }, i) => new Option(label, i)));
      part("sources").hidden = !sources.length;
      showCredit();
      const unreachable = failed.length ? ` Could not reach ${failed.join(" or ")}.` : "";
      part("status").textContent = (sources.length
        ? `Found ${sources.length}. Some may turn out to be empty at the scan.`
        : asked.length ? `${asked.join(" and ")} had no lidar here.`
          : "We do not know of public lidar here that a browser can read.") + unreachable;
    });
  });

  function showCredit() {
    const source = state.sources[Number(sourceList.value)];
    part("credit").textContent = source ? `Heights above ${source.height_reference}. ${source.credit}.` : "";
  }
  sourceList.addEventListener("change", showCredit);

  button("stream").addEventListener("click", () => {
    const source = state.sources[Number(sourceList.value)];
    for (const name of ["survey", "first"]) input(name).value = "";
    useBaseline("terrain", `Downloading from ${source.provider}`,
      { source }, source.label);
  });

  button("structures").addEventListener("click", async () => {
    const { scan } = state;
    const { map } = site;
    part("structures").textContent = "Looking…";
    site.zoomTo(scan.bounds);
    if (!maps.has("streets")) {
      state.streetsForScan = true; // only for this scan, because nobody chose the map itself
      setMap("streets", true);
    }
    const answered = await new Promise((resolve) => {
      const giveUp = setTimeout(() => done(false), 20_000);
      // As a precaution, the map must say twice that all is loaded, with a redraw between. Asking too
      // early would look the same as "nothing here".
      let times = 0;
      const check = () => {
        if (!map.isSourceLoaded("map-streets") || !map.areTilesLoaded()) return;
        times++;
        if (times === 2) done(true);
        else map.triggerRepaint();
      };
      function done(good) { clearTimeout(giveUp); map.off("idle", check); resolve(good); }
      map.on("idle", check);
      map.triggerRepaint();
    });
    if (state.scan !== scan) return; // another scan was chosen meanwhile
    if (!answered) {
      part("structures").textContent = "OpenStreetMap could not be reached. Try again later.";
      return;
    }
    const inTiles = (sourceLayer) => map.querySourceFeatures("map-streets", { sourceLayer });
    const found = structuresIn(scan.bounds, inTiles("building"), inTiles("transportation"));
    const names = [found.buildings && "a building", found.roads && "a road"].filter(Boolean).join(" and ");
    part("structures").textContent = names
      ? `OpenStreetMap shows ${names} in this scan, marked in orange. If it has not moved or been rebuilt, outline it ` +
        "with the ground around it. The orange lines can be metres off, so follow what you see in the scan."
      : "OpenStreetMap shows no road or building in this scan. Many are never mapped, so look for rock, a wall or firm " +
        "uneven ground yourself.";
  });

  button("draw").addEventListener("click", () => (drawer.corners ? drawer.finish() : drawer.start()));
  button("clear").addEventListener("click", () => drawer.reset());
  button("volume").addEventListener("click", () => (areaDrawer.corners ? areaDrawer.finish() : areaDrawer.start()));
  button("compare3d").addEventListener("click", compare3d);
  button("slice3d").addEventListener("click", () => (sliceDrawer.corners ? sliceDrawer.cancel() : sliceDrawer.start()));
  button("retreat").addEventListener("click", () => (lineDrawer.corners ? lineDrawer.cancel() : lineDrawer.start()));
  input("whole").addEventListener("change", () => { drawer.cancel(); forgetResult(); refresh(); });

  button("align").addEventListener("click", () => {
    forgetResult();
    const areas = input("whole").checked ? null : drawer.shapes;
    step("align", "Aligning and checking", { areas }, showResult).then(() => {
      if (state.want3d && state.checked) return compare3d();
    });
  });

  function showResult(result) {
    const values = {
      ...result,
      d_east: signed(result.d_east), d_north: signed(result.d_north), d_up: signed(result.d_up),
      yaw_deg: signed(result.yaw_deg), stable_m2: result.stable_m2.toFixed(0),
      position_uncertainty_m: result.position_uncertainty_m < 0.01
        ? "under 0.01" : result.position_uncertainty_m.toFixed(2),
      rms_m: result.rms_m.toFixed(3), held_out_rms_m: result.held_out_rms_m.toFixed(3),
    };
    for (const cell of container.querySelectorAll("[data-value]")) cell.textContent = values[cell.dataset.value];
    part("verdict").className = result.passed ? "fluxatlas-passed" : "fluxatlas-refused";
    part("verdict").textContent = result.passed
      ? "Passed. The scan fits its baseline."
      : "Refused. Do not measure change from this scan.";
    part("reasons").replaceChildren(...result.reasons.map((reason) => {
      const item = document.createElement("li");
      item.textContent = reason;
      return item;
    }));
    part("relative").hidden = !result.relative_only;
    part("help").hidden = result.passed;
    if (!result.passed) part("help").querySelector("a").href = refusalEmail(result);
    part("result").hidden = false;
    if (!result.passed) return;
    state.checked = result;
    state.pictures.change = result.picture;
    if (maps.has("water")) {
      setMap("water", false);
      part("map-note").textContent = "Water change is off, because its colours could be mistaken for height change.";
    }
    site.show("change", "Height change", result.picture, CHANGE_OPACITY);
    drawRamp();
    part("loss").textContent = `${result.change_scale_m} m lost`;
    part("gain").textContent = `${result.change_scale_m} m gained`;
    part("measure").hidden = part("three").hidden = false;
  }

  const shapesNow = () => ({ volume: areaDrawer.shapes[0], retreat: lineDrawer.shapes[0] });
  const about = () => (state.saved ? { ...state.saved } : {
    scan_date: input("scan-date").value, baseline_name: state.baseline.name,
    baseline_date: state.baseline.relative_only ? input("first-date").value : "",
  });

  button("report").addEventListener("click", () => {
    const { scan_date, baseline_name, baseline_date } = about();
    const chosen = ["scan", "survey", "first"].flatMap((name) => [...input(name).files].map((file) =>
      ({ role: name === "scan" ? "scan" : "baseline", name: file.name })));
    openReport({ day: scan_date, baseline: baseline_name, baselineDay: baseline_date, checked: state.checked,
      results: { ...state.results }, shapes: shapesNow(), pictures: { ...state.pictures }, sources: state.sourcesSaved ?? chosen });
  });

  button("save").addEventListener("click", () => {
    const shapes = shapesNow();
    const details = about();
    details.measurements = Object.entries(state.results).map(([kind, { section, ...result }]) =>
      ({ kind, shape: shapes[kind], result }));
    step("save", "Saving", { details }, ({ file }) => {
      download(`scan-${details.scan_date}.fluxatlas`, file);
      part("status").textContent = `Saved (${(file.length / 1e6).toFixed(1)} MB). Look in your downloads.`;
    });
  });

  input("project").addEventListener("change", ({ target }) => {
    const [file] = target.files;
    if (!file) return;
    forgetScan();
    input("scan").value = "";
    step("open", "Opening the project", { file }, (result) => {
      const { scan_date, baseline_name, baseline_date } = result;
      state.saved = { scan_date, baseline_name, baseline_date };
      state.sourcesSaved = result.sources;
      state.pictures.baseline = result.baseline_picture;
      site.show("baseline", "Baseline", result.baseline_picture);
      showResult(result);
      site.zoomTo(result.bounds);
      part("project-info").textContent = `Scan of ${scan_date}, compared with ${baseline_name}` +
        `${baseline_date ? ` of ${baseline_date}` : ""}.`;
      for (const { kind, shape, result: numbers } of result.measurements) {
        const [measurer, show] = kind === "volume" ? [areaDrawer, showVolume] : [lineDrawer, showRetreat];
        state.measured.set(measurer, shape); // already measured
        state.results[kind] = numbers;
        measurer.shapes = [shape];
        measurer.draw();
        show(numbers);
      }
      part("measure").scrollIntoView();
    });
  });

  // The public page can open the example, or pass on files dropped there -------------------------

  function choose(name, ...files) {
    const chosen = new DataTransfer();
    for (const file of files) chosen.items.add(file);
    input(name).files = chosen.files;
    input(name).dispatchEvent(new Event("change"));
    return state.running;
  }

  async function receive({ origin, source, data }) {
    if (origin !== location.origin || source !== window.parent) return;
    if (data?.fluxatlasView) return showView(data.fluxatlasView);
    if (!Array.isArray(data?.fluxatlasFiles)) return;
    await compareFiles(data.fluxatlasFiles, data.compare3d === true);
    if (!state.scan) return;
    if (data.survey?.length) await choose("survey", ...data.survey);
    else if (data.search && !state.baseline) button("search").click();
  }

  // The place someone was looking at on the globe, with the same two maps. null means no place in particular.
  function showView({ center, zoom }) {
    state.lookedAt = center;
    if (!center) return;
    if (!state.scan && !state.saved) app.getMap()?.jumpTo({ center, zoom });
    if (!maps.size) return; // they chose to have none
    for (const name of ["relief", "satellite", "water", "streets"]) setMap(name, name === "satellite" || name === "water");
  }

  async function compareFiles(files, in3d) {
    if (files.length === 1) return choose(/\.fluxatlas$/i.test(files[0].name) ? "project" : "scan", files[0]);
    // Two scans: the one from the earlier day is the baseline.
    const days = files.map(({ name }) => dateFromName(name));
    const [first, later] = days[0] && days[1] && days[0] > days[1] ? [files[1], files[0]] : files;
    await choose("scan", later);
    if (!state.scan) return;
    if (in3d) {
      state.want3d = true;
      part("guide").textContent = "For a 3D comparison: check both days, outline ground that has not moved (step 3), " +
        "then press Align scan. If it passes, the 3D view opens by itself.";
    }
    await choose("first", first);
    if (state.baseline && !(days[0] && days[1])) {
      part("status").textContent = "The file names do not say which scan is older. Check both days above, and swap the files if needed.";
    }
  }
  window.addEventListener("message", receive);
  if (window.parent !== window) window.parent.postMessage("fluxatlas-ready", location.origin);

  const sample = new URLSearchParams(location.search).get("sample");
  if (sample === "undercut") {
    for (const name of [...maps]) setMap(name, false); // there is no real ground around a made-up bank
    // Two made-up scans go through the same steps as anyone's own.
    let made;
    step("example3d", "Making an example bank", {}, (result) => { made = result; }).then(async () => {
      if (!made) return;
      const file = (bytes, day) => new File([bytes], `made-up-bank-${day}.las`);
      await compareFiles([file(made.first, "2025-06-01"), file(made.later, "2026-06-01")], true);
      if (!state.baseline) return;
      part("guide").textContent = "This bank is made up. It is not a real place. Between its two dates, the notch under the edge " +
        `became ${100 * made.deeper_m} cm deeper along 8 m. Firm ground is already outlined, as you would do it in step 3.`;
      drawer.shapes = [made.stable];
      drawer.draw();
      refresh();
      button("align").click();
    });
  } else if (/^[a-z]+$/.test(sample ?? "")) {
    fetch(`welcome/sample/${sample}.fluxatlas`).then(async (response) => {
      if (!response.ok) throw new Error("the example is missing");
      choose("project", new File([await response.blob()], `${sample}.fluxatlas`));
    }).catch((error) => { part("status").textContent = `Something went wrong: ${error.message}`; });
  }

  refresh();
  return () => {
    window.removeEventListener("message", receive);
    watched?.off("styledata", drawRamp);
    helper.stop();
    for (const each of [drawer, ...measurers]) each.remove();
    watched?.off("styledata", drawMaps);
    watched?.off("moveend", listPhotos);
    shore.close();
    site.background(mapSources, mapLayers, new Set());
    for (const forget of protocols) forget();
    site.clear();
  };
}
