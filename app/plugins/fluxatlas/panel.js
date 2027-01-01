// The steps a client follows: scan, baseline, stable ground, alignment, measuring.
import { lowTile, scaleColours, scaleMarks, withoutHeights } from "./above-water.js";
import { wayMoved } from "./arrow.js";
import { EARLIEST, dateFromName, isPossible, today } from "./dates.js";
import { Drawer, SiteMap } from "./map.js";
import { download, openReport } from "./report.js";
import { drawSection, drawSlice, drawStretch } from "./section.js";
import { PHOTO_LAYERS, PHOTO_SOURCES, photosAt } from "./photos.js";
import { CLOSEST, sharedAt, sharedLayer, sharedSource } from "./shared-pictures.js";
import { SHORE_PANEL, ShorePanel } from "./shore-panel.js";
import { BLUFF_PANEL, BluffPanel } from "./bluff-panel.js";
import { drawHistory, historyCsv, historyFile, historyWords, siteBaseline } from "./history.js";
import { PAIR_PANEL, SurveyPair, rateWords, surveyName } from "./survey-pair.js";
import { joined, statusLine, watchMap } from "./map-status.js";
import { BASES, MAP_LAYERS, MAP_SOURCES, depthTile, reliefTile, structuresIn } from "./surroundings.js";
import { placeSearch } from "./find-place.js";
import { openView } from "./view3d.js";
import { waterTile } from "./water.js";
import { bankWords, comparisonWords, distanceWords, EMAIL, movedCsv, movedWords, partsWords, refusalEmail, rounded, stretchCsv, stretchWords, waterWords } from "./words.js";
import { pastTile, pictureHistory } from "./years.js";

const CLOSE_ENOUGH = 13; // zoom

const PANEL = `
  <div class="fluxatlas">
    <p class="fluxatlas-note" data-part="guide"></p>
    <button type="button" data-action="new" hidden>Clear and start again</button>
    <section data-part="begin">
      <h3 id="fluxatlas-start">What do you have?</h3>
      <div class="fluxatlas-start" role="group" aria-labelledby="fluxatlas-start">
        <button type="button" data-start="scan"><strong>A phone scan</strong>Measure what changed since a baseline</button>
        <button type="button" data-start="surveys"><strong>No scan</strong>Compare two public surveys of a place</button>
        <button type="button" data-start="shore"><strong>Only a place</strong>See its shoreline over the years</button>
      </div>
      <form class="fluxatlas-find" data-part="find-place">
        <label>Go to a place <input name="place" type="search" placeholder="Tofino, or 49.15, -125.91" autocomplete="off"></label>
        <button type="submit">Go</button>
      </form>
      <p class="fluxatlas-small">Powered by <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a></p>
      <p data-part="place-message" role="status"></p>
      <ul class="fluxatlas-places" data-part="place-list"></ul>
      <details data-part="saved">
        <summary>Or a saved project</summary>
        <label>FluxAtlas files <input name="project" type="file" accept=".fluxatlas" multiple></label>
        <p class="fluxatlas-small">Did you save a project after each visit to a site? Choose them all at once to see when its edge moved.</p>
      </details>
    </section>
    <p data-part="project-info"></p>

    <div class="fluxatlas-maps">
      <details data-part="maps">
      <summary>Maps <strong data-part="maps-name"></strong></summary>
      <div class="fluxatlas-bases" role="radiogroup" aria-label="Map">
        ${[["satellite", "Satellite", "Pictures from space"], ["relief", "Relief", "Land and sea floor"],
    ["low", "Height above water", "How far each place is above its river or sea"],
    ["years", "Through the years", "Satellite pictures of one place since 1984"], ["none", "No map", "Contacts no map provider"],
  ].map(([name, title, about]) => `<label><input type="radio" name="fluxatlas-base" data-map="${name}"><strong>${title}</strong>${about}</label>`).join("")}
      </div>
      <div data-part="low-key" hidden>
        <div class="fluxatlas-scale" role="img" aria-label="Colour scale: bright is low, dark is high"></div><div class="fluxatlas-marks" aria-hidden="true"></div>
        <p class="fluxatlas-small"><strong>Not a flood map.</strong> It leaves out dikes, rain, tides and storm surge. The nearest water can be
          a small ditch, and heights include trees and roofs. <span data-part="low-note" role="status"></span></p>
      </div>
      <div class="fluxatlas-years empty" data-part="years-bar" hidden>
        <p role="status"><strong data-part="years-title"></strong> <span data-part="years-about"></span></p>
        <button type="button" data-part="years-again" hidden>Try again</button>
        <div class="fluxatlas-steps"><button type="button" data-part="years-play" title="Leaves out years with cloud, or with another season or tide than most">Play</button> <span data-part="years-first"></span>
          <input type="range" data-part="years-slider" min="0" max="0" step="1" aria-label="Year of the picture"> <span data-part="years-last"></span>
          <button type="button" data-part="years-another">Another day</button></div>
        <div class="fluxatlas-steps"><button type="button" data-part="years-latest">Last clear look</button>
          <button type="button" data-part="years-save">Save as video</button></div>
      </div>
      <p class="fluxatlas-group" id="fluxatlas-top">On top</p>
      <div class="fluxatlas-chips" role="group" aria-labelledby="fluxatlas-top">
        <label><input type="checkbox" data-map="water">Water change</label>
        <label><input type="checkbox" data-part="shores-top">Yearly shorelines</label>
      </div>
      <p class="fluxatlas-small" data-part="water-key" hidden><span class="fluxatlas-spread">Water spread</span>
        <span class="fluxatlas-withdrew">Water withdrew</span> 1984 to 2021</p>
      <div data-part="shores-key" hidden><p class="fluxatlas-shore-key"><span>Oldest</span><i></i><span>Newest</span></p>
        <p class="fluxatlas-small" data-shore-note></p></div>
      <p class="fluxatlas-small" data-part="map-note" role="status"></p>
      <p class="fluxatlas-group" id="fluxatlas-close">Close up</p>
      <div class="fluxatlas-chips" role="group" aria-labelledby="fluxatlas-close">
        <label><input type="checkbox" data-map="photos">Aerial and drone photos</label>
        <label><input type="checkbox" data-map="lidar">Shaded lidar</label>
        <label><input type="checkbox" data-map="streets">Roads and buildings</label>
        <label title="A drone or satellite GeoTIFF (.tif), or drone photos (.jpg)">Your own picture…<input name="image" type="file" accept=".tif,.tiff,.jpg,.jpeg" multiple></label>
      </div>
      <p class="fluxatlas-small" data-part="close-note" hidden></p>
      <select data-part="photo" aria-label="Aerial or drone photo" hidden></select>
      <p class="fluxatlas-small" data-part="photo-note" hidden></p>
      <div data-part="image-tools" hidden>
        <button type="button" data-action="sharpen">Sharpen this view</button>
        <button type="button" data-action="swap">Swap red and blue</button>
        <button type="button" data-action="remove-image">Remove</button>
      </div>
      <p data-part="image-info"></p>
      <div class="fluxatlas-small" data-part="own-note" role="status"></div>
      <p class="fluxatlas-small">For finding your way, not for measuring: maps can be metres out of place, old photos most of all. Map
        providers can see the area you view, never your scan. Placing a drone photo of yours (.jpg) also asks for public pictures of its area.</p>
      <details class="fluxatlas-small"><summary>Where to get a newer or sharper picture</summary>
        <p>To buy: <a href="https://explore.skywatch.com" target="_blank" rel="noopener">SkyWatch</a>,
          <a href="https://app.skyfi.com" target="_blank" rel="noopener">SkyFi</a> and
          <a href="https://up42.com" target="_blank" rel="noopener">UP42</a> sell pictures from many satellites. Ask for an
          <strong>orthorectified GeoTIFF in natural colour</strong>, then open it above. We earn nothing from these links.</p>
        <p>Free: <a href="https://browser.dataspace.copernicus.eu" target="_blank" rel="noopener">Copernicus Browser</a> has a 10 m
          picture every few days. <a href="https://imagery.hotosm.org" target="_blank" rel="noopener">OpenAerialMap</a> has drone
          pictures that people share, and takes yours.</p>
        <p>Your picture is opened on this computer and never sent. It is for looking at: nothing is measured from it.</p>
      </details>
      </details>
    <p class="fluxatlas-small" data-part="map-status"><span data-part="map-status-text" role="status"></span>
      <button type="button" data-action="map-again" hidden>Try again</button></p>
    </div>
${SHORE_PANEL}${PAIR_PANEL}${BLUFF_PANEL}
    <section data-for="scan">
      <details data-step="1">
      <summary><h3>1. Scan</h3> <span data-part="done-1"></span></summary>
      <label>Scan (.las, .laz), or a model (.glb, .ply, .obj) in metres <input name="scan" type="file" accept=".las,.laz,.glb,.ply,.obj"></label>
      <p class="fluxatlas-small">Your scan never leaves this computer. Map providers can see the area you view. To keep a place private,
        first choose No map under Maps.</p>
      <p data-part="scan-info"></p>
      <div class="fluxatlas-warning" data-part="unplaced" hidden>
        <p>This file does not say where it was made. FluxAtlas can look for its place by the shape of the ground:</p>
        <ol><li>On the map, zoom in to where it was scanned. Within 300 m is enough.</li>
          <li>Choose a baseline below.</li>
          <li>Press “Find where it belongs”.</li></ol>
      </div>
      <p data-part="placed" hidden></p>
      <p class="fluxatlas-warning" data-part="scan-twice" hidden></p>
      <label>Day it was scanned <input name="scan-date" type="date"></label>
      </details>
    </section>

    <section data-for="scan">
      <details data-step="2">
      <summary><h3>2. Baseline</h3> <span data-part="done-2"></span></summary>
      <p>The earlier survey or scan to compare with.</p>
      <label>Your survey: GeoTIFF, or .bin with .hdr
        <input name="survey" type="file" accept=".tif,.tiff,.bin,.hdr" multiple></label>
      <label>Or your first scan of this place (.las, .laz)
        <input name="first" type="file" accept=".las,.laz"></label>
      <label data-part="first-day" hidden>Day the first scan was made
        <input name="first-date" type="date"></label>
      <p>Or public lidar, where a country shares it:</p>
      <button type="button" data-action="search">Find public terrain</button>
      <p class="fluxatlas-small" data-part="who">The agencies asked will see roughly where the scan is.</p>
      <div data-part="sources" hidden>
        <select aria-label="Public terrain found"></select>
        <button type="button" data-action="stream">Use this terrain</button>
        <p class="fluxatlas-small" data-part="credit"></p>
      </div>
      <p data-part="baseline-info"></p>
      <p class="fluxatlas-warning" data-part="first-twice" hidden></p>
      <button type="button" data-action="place" hidden>Find where it belongs</button>
      </details>
    </section>

    <section data-for="scan">
      <details data-step="3">
      <summary><h3>3. Stable ground</h3> <span data-part="done-3"></span></summary>
      <p>Outline ground that has not moved since the baseline. Include slopes or bumps, and reach 30 m or more behind the edge
        if the scan does. A bank 3 m high or more is left out by itself.</p>
      <button type="button" data-action="draw">Draw an area</button>
      <button type="button" data-action="clear">Clear</button>
      <p data-part="areas"></p>
      <button type="button" data-action="structures">Look for roads and buildings</button>
      <p class="fluxatlas-small">Asks OpenStreetMap, through OpenFreeMap, which will see the area to within about 1 km.</p>
      <p data-part="structures"></p>
      <label class="fluxatlas-inline"><input name="whole" type="checkbox">
        Nothing in this scan has moved</label>
      </details>
    </section>

    <section data-for="scan">
      <details data-step="4">
      <summary><h3>4. Align</h3> <span data-part="done-4"></span></summary>
      <div class="fluxatlas-warning" data-part="undercut" hidden>
        <p><strong>Is this bank undercut?</strong> Ground that seems to be drawn twice, orange on the map, can also be a bank that is
          hollow underneath.</p>
        <label data-part="undercut-yes"><input name="undercut" type="checkbox"> Yes, it really is undercut there. Compare it in 3D (step 6)</label>
        <p data-part="undercut-note"></p>
      </div>
      <button type="button" data-action="align">Align scan</button>
      </details>
      <p data-part="needed"></p>
    </section>

    <section data-part="outcome">
      <div data-part="status" role="status"></div>
      <progress max="1" hidden></progress>
      <div data-part="result" hidden>
        <p data-part="verdict"></p>
        <ul data-part="reasons"></ul>
        <p data-part="help" hidden><a>Email us about this site</a>. You can read and change the email before you
          send it. It holds the reasons above, but not your scan, its name or its location. Or write
          to ${EMAIL}.</p>
        <p class="fluxatlas-warning" data-part="cautions" hidden></p>
        <p class="fluxatlas-warning" data-part="relative" hidden>Relative change only: the baseline is a
          phone scan, so its own position errors remain.</p>
        <details>
          <summary>Details</summary>
          <table>
            <tr><th>East</th><td><span data-value="d_east"></span> m</td></tr>
            <tr><th>North</th><td><span data-value="d_north"></span> m</td></tr>
            <tr><th>Up</th><td><span data-value="d_up"></span> m</td></tr>
            <tr data-part="turn"><th>Turn (counterclockwise)</th><td><span data-value="yaw_deg"></span>°</td></tr>
            <tr><th data-part="sideways">Likely sideways error at the edge</th><td><span data-value="position_uncertainty_m"></span> m</td></tr>
            <tr><th>Typical gap, best-fitting 60% of the ground</th><td><span data-value="rms_m"></span> m</td></tr>
            <tr><th data-part="left-out">Typical gap on ground kept out as a test</th><td><span data-value="held_out_rms_m"></span> m</td></tr>
            <tr><th>Stable ground used</th><td><span data-value="stable_m2"></span> m²</td></tr>
            <tr><th>Height reference</th><td><span data-value="height_reference"></span></td></tr>
          </table>
        </details>
        <p class="fluxatlas-small" data-value="note"></p>
      </div>
    </section>

    <section data-part="measure" hidden>
      <h3 data-part="measure-title">5. Measure change</h3>
      <div class="fluxatlas-ramp" data-part="ramp"></div>
      <p class="fluxatlas-ends"><span data-part="loss"></span><span>no change</span><span data-part="gain"></span></p>
      <p class="fluxatlas-warning" data-part="water-warning" hidden></p>
      <div data-part="fade">
        <div class="fluxatlas-fade"><span data-part="fade-from"></span>
          <input name="fade" type="range" min="0" max="100" value="0"><span data-part="fade-to"></span></div>
        <label class="fluxatlas-inline"><input name="colours" type="checkbox" checked> Show the change colours</label>
      </div>
      <div data-part="find" hidden>
        <button type="button" data-action="find-moved">Find banks that moved</button>
        <p class="fluxatlas-small">Looks at all steep ground in the square, 2.5 m high or more. A stretch counts when three places
          in a row moved the same way, by a metre or more. On banks of 5 m or more it also looks for a foot that was cut away.</p>
        <p data-part="moved"></p>
        <ol class="fluxatlas-moved" data-part="moved-list"></ol>
        <p class="fluxatlas-small" data-part="moved-care" hidden>Building work, moving dunes, and plants mistaken for ground show up
          too. Look at the photos before you trust one.</p>
        <button type="button" data-action="moved-csv" hidden>Save the list (CSV)</button>
      </div>
      <button type="button" data-action="volume">Outline an area for volume</button>
      <p data-part="volume"></p>
      <p class="fluxatlas-small" data-part="volume-notes"></p>
      <button type="button" data-action="retreat">Draw a line across an edge</button>
      <p data-part="retreat"></p>
      <p data-part="retreat-parts"></p>
      <p class="fluxatlas-small" data-part="retreat-notes"></p>
      <div class="fluxatlas-section" data-part="section"></div>
      <div data-part="every" hidden>
        <button type="button" data-action="every">Show this bank in every survey</button>
        <p class="fluxatlas-small" data-part="every-years"></p>
      </div>
      <p data-part="history"></p>
      <div class="fluxatlas-section fluxatlas-history" data-part="history-chart"></div>
      <button type="button" data-action="history-csv" hidden>Save this history (CSV)</button>
      <div data-part="follow" hidden>
        <button type="button" data-action="follow">Follow a bank</button>
        <p class="fluxatlas-small">Measures every 10 m. Click along the middle of the bank, then press Enter.</p>
        <p data-part="stretch"></p>
        <p class="fluxatlas-small" data-part="stretch-notes"></p>
        <div class="fluxatlas-section" data-part="stretch-chart"></div>
        <button type="button" data-action="stretch-csv" hidden>Save the places (CSV)</button>
      </div>
      <p class="fluxatlas-small" data-part="ranges"></p>
      <button type="button" data-action="report">Make a report</button>
      <p class="fluxatlas-small" data-part="report-needs">Measure a volume or an edge first.</p>
      <button type="button" data-action="save">Save project</button>
      <p class="fluxatlas-small" data-part="save-note"></p>
    </section>

    <section data-part="three" hidden>
      <h3><span class="fluxatlas-number">6. </span>Compare in 3D <span class="fluxatlas-tag">Experimental</span></h3>
      <p>Compares the whole surface of two phone scans, including under an overhang.</p>
      <p class="fluxatlas-warning" data-part="three-needs">This needs two phone scans. Choose your first scan as the baseline.</p>
      <button type="button" data-action="compare3d">Compare in 3D</button>
      <p data-part="three-result"></p>
      <button type="button" data-action="slice3d">Draw a line for a true cross-section</button>
      <p data-part="slice-info"></p>
      <div class="fluxatlas-section" data-part="slice"></div>
      <p class="fluxatlas-small">Distances only, not volumes. Tested only on made-up banks, so check it against a tape measure. It
        cannot see even sinking of the whole scan, or ground that plants hide or the phone missed. It is not kept in a saved project or a report yet.</p>
    </section>

    <section>
      <p class="fluxatlas-small">Limits are provisional. Built on
        <a href="GEOLIBRE-LICENSE.txt" target="_blank">GeoLibre (MIT licence)</a>.</p>
    </section>
  </div>`;

const CHANGE_OPACITY = 0.5; // so that the ground can be seen through the change

const GOOD_SCAN_M2 = 200; // the same advice as the public page
const GOOD_STABLE_M2 = 100; // see core/tests/stable_ground_trials.py

// Which background maps this person last chose, on this computer. At first, the satellite pictures.
const MAPS_KEY = "fluxatlas-maps";
const ON_TOP = ["water", "photos", "lidar", "streets"];
function savedMaps() {
  try {
    const saved = JSON.parse(localStorage.getItem(MAPS_KEY));
    if (Array.isArray(saved)) {
      const base = BASES.find((name) => saved.includes(name)); // before December 28, 2026, several could show at once
      return [...(base ? [base] : []), ...ON_TOP.filter((name) => saved.includes(name))];
    }
  } catch { /* storage is off, or holds something else */ }
  return ["satellite"]; // as the globe on the public page starts. It comes ready-made, so it shows soonest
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

const SAVE_SCAN = "Saves one small file on this computer. It holds the site's position, the ground on both dates and the results, " +
  "but not the scan files. Share it only with people who may see the site.";
const SAVE_SURVEYS = "Saves one file on this computer, of a few MB. It holds the ground in both years and everything measured here. " +
  "Anyone can open it in FluxAtlas, and it still works if the agency moves its files.";
const aboutSurvey = (survey) => Object.fromEntries(["label", "year", "credit", "height_reference"].map((name) => [name, String(survey[name] ?? "")]));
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

// Results that are lost when the page is closed before the project is saved.
const WORK = new Set(["align", "compareSurveys", "volume", "retreat", "followBank", "findMoved", "bankHistory", "siteHistory"]);

export function render(container, app) {
  container.innerHTML = PANEL;
  // The Maps menu lies on the map, so that it is in view from the start, and not among the steps.
  const menu = container.querySelector(".fluxatlas-maps");
  app.getMap()?.getContainer().append(menu);
  const find = (selector) => container.querySelector(selector) ?? menu.querySelector(selector);
  const part = (name) => find(`[data-part="${name}"]`);
  const input = (name) => find(`input[name="${name}"]`);
  const button = (name) => find(`[data-action="${name}"]`);
  const bar = container.querySelector("progress");
  const sourceList = container.querySelector('[data-part="sources"] select');

  const site = new SiteMap(app);
  window.fluxatlasMap = app.getMap(); // for the tests
  const drawer = new Drawer(site, "stable", { colour: "#15803d", onChange: refresh });
  // Not filled, because that would tint the change colours inside it.
  const areaDrawer = new Drawer(site, "volume", { colour: "#7c3aed", fill: 0, single: true, onChange: () => measured(areaDrawer) });
  const lineDrawer = new Drawer(site, "line", { colour: "#7c3aed", line: true, onChange: () => measured(lineDrawer) });
  const sliceDrawer = new Drawer(site, "slice", { colour: "#0f766e", line: true, onChange: () => sliced() });
  const bankDrawer = new Drawer(site, "bank", { colour: "#7c3aed", path: true, single: true, onChange: () => followed() });
  const foundDrawer = new Drawer(site, "found", { colour: "#7c3aed", path: true, onChange: () => {} }); // only shows marks
  const measurers = [areaDrawer, lineDrawer, sliceDrawer, bankDrawer, foundDrawer];
  let shore; // made once the maps are up
  let pair;
  let bluff;
  const state = { busy: false, scan: null, baseline: null, sources: [], measured: new Map(), results: {}, saved: null, checked: null, pictures: {} };

  const sample = new URLSearchParams(location.search).get("sample");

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
      if (name === "later") input("fade").value = 100 * opacity;
      if (name === "change") input("colours").checked = opacity > 0;
      return layer;
    }));
  }
  const watched = app.getMap();
  watched?.on("styledata", drawRamp);

  // Maps ----------------------------------------------------------------------------------------

  const protocols = Object.entries({ gem15: reliefTile, gebco: depthTile, water: waterTile, low: lowTile, past: pastTile })
    .map(([name, tile]) => app.registerMapProtocol(name, tile)); // calling each one forgets it
  const maps = new Set(savedMaps());
  // The photo that is chosen goes above the relief and beneath the lidar shading.
  const above = MAP_LAYERS.findIndex(({ choice }) => choice === "lidar");
  const [below, over] = [MAP_LAYERS.slice(0, above), MAP_LAYERS.slice(above)];
  const shared = new Map(); // pictures from OpenAerialMap that were found so far, by id
  const sharing = { wanted: maps.has("photos"), around: null, photos: [], failed: false }; // what was found at the last place asked about
  const photoList = part("photo");
  // GeoLibre drops layers it does not know when it changes its own background, so this runs again after changes.
  const past = new Map(); // the pictures of "Through the years" that were shown so far, by id
  let pastNow = []; // the ones on the map
  function drawMaps() {
    const wanted = new Set([...maps, ...(maps.has("photos") && photoList.value ? [photoList.value] : []), ...pastNow]);
    const years = [...[...past.keys()].filter((id) => !pastNow.includes(id)), ...pastNow].map((id) =>
      ({ choice: id, id, type: "raster", source: id, paint: { "raster-fade-duration": 0 } }));
    const sources = Object.fromEntries([...shared.values()].map((photo) => [`map-${photo.id}`, sharedSource(photo)]));
    site.background({ ...MAP_SOURCES, ...PHOTO_SOURCES, ...sources, ...Object.fromEntries(past) },
      [...below, ...years, ...PHOTO_LAYERS, ...[...shared.values()].map(sharedLayer), ...over], wanted);
  }
  // Offers the photos of the place in the middle of the map, and keeps the one chosen while it is among them.
  function listPhotos() {
    const on = maps.has("photos");
    const centre = app.getMap()?.getCenter();
    const near = ({ own, centre: at }) => own && Math.hypot((at[0] - centre.lng) * Math.cos((at[1] * Math.PI) / 180), at[1] - centre.lat) < 0.01; // about 1 km
    const photos = on && centre ? [...[...shared.values()].filter(near), ...photosAt([centre.lng, centre.lat]), ...sharedHere(centre)] : [];
    if (photos.map(({ id }) => id).join() !== [...photoList.options].map(({ value }) => value).join()) {
      const before = photoList.value;
      photoList.replaceChildren(...[["Your own photos", ({ own }) => own], ["Agency photos", ({ own, where }) => !own && where],
        ["Shared drone pictures (OpenAerialMap)", ({ own, where }) => !own && !where]].flatMap(([label, belongs]) => {
        const group = Object.assign(document.createElement("optgroup"), { label });
        group.append(...photos.filter(belongs).map((photo) => new Option(photo.label, photo.id)));
        return group.childElementCount ? [group] : [];
      }));
      if (photos.some(({ id }) => id === before)) photoList.value = before;
    }
    photoList.hidden = !photos.length;
    part("photo-note").hidden = !on;
    const zoom = app.getMap()?.getZoom() ?? 0;
    const close = zoom >= CLOSEST;
    part("photo-note").textContent = (photos.length ? `${zoom < 12 ? "Zoom in to about a town. " : ""}Blank and black areas were not flown.`
      : close && !sharing.failed ? "We know of no open aerial photos for the middle of the map."
        : "We know of no agency's photos for the middle of the map.") +
      (!sharing.wanted ? " Switch Aerial and drone photos off and on to look for drone pictures that people shared here."
        : !close ? " Zoom in further to look for drone pictures that people shared." : sharing.failed ? " OpenAerialMap did not answer. Move the map to ask again."
        : sharing.photos.length ? " Shared pictures are from OpenAerialMap. Their place and date are what the owner gave, and can be metres off." : "");
    drawMaps();
    shore?.photoChosen();
  }
  // The shared pictures of a place. The catalogue is asked once the map has rested, and the list is then made again.
  function sharedHere({ lng, lat }) {
    if (!sharing.wanted || app.getMap().getZoom() < CLOSEST) return [];
    const near = sharing.around && Math.hypot((sharing.around[0] - lng) * Math.cos((lat * Math.PI) / 180), sharing.around[1] - lat) < 0.0002; // about 20 m
    if (near) return sharing.photos;
    sharing.asking?.abort();
    clearTimeout(sharing.soon);
    sharing.soon = setTimeout(async () => {
      const asking = sharing.asking = new AbortController();
      const found = await sharedAt([lng, lat], AbortSignal.any([asking.signal, AbortSignal.timeout(20_000)])).catch(() => null);
      if (asking.signal.aborted) return;
      Object.assign(sharing, { around: [lng, lat], photos: found ?? [], failed: !found });
      for (const photo of sharing.photos) shared.set(photo.id, photo);
      if (maps.has("photos")) listPhotos();
    }, 600);
    return sharing.photos.filter(({ bounds: [west, south, east, north] }) => lng >= west && lng <= east && lat >= south && lat <= north);
  }
  photoList.addEventListener("change", () => { drawMaps(); shore.photoChosen(); });
  // One of the client's own photos, just opened.
  function showPhoto({ id, corners: [[west, north], , [east, south]] }) {
    site.zoomTo([west, south, east, north]);
    setMap("photos", true);
    listPhotos();
    photoList.value = id;
    drawMaps();
    shore.photoChosen();
  }
  const boxes = [...menu.querySelectorAll("[data-map]")];
  const shoresTop = part("shores-top"); // the same switch as the one under "Only a place"
  // Makes the menu say what the map shows.
  function sayMaps() {
    shoresTop.checked = input("shore-satellite").checked;
    // "No map" promises that no provider is asked, so it is only chosen while nothing at all is on.
    for (const box of boxes) box.checked = box.dataset.map === "none" ? !maps.size && !shoresTop.checked : maps.has(box.dataset.map);
    part("water-key").hidden = !maps.has("water");
    const base = boxes.find(({ type, checked }) => type === "radio" && checked);
    part("maps-name").textContent = base?.parentElement.querySelector("strong").textContent ?? "";
    part("shores-key").hidden = !shoresTop.checked;
    part("low-key").hidden = !maps.has("low");
    const zoom = app.getMap()?.getZoom() ?? 0;
    const far = [["lidar", 11, "shaded lidar"], ["streets", 13, "roads and buildings"]].filter(([name, from]) => maps.has(name) && zoom < from);
    part("close-note").hidden = !far.length;
    part("close-note").textContent = `Zoom in to see the ${joined(far.map(([, , name]) => name))}.`;
  }
  function setShores(on) {
    if (input("shore-satellite").checked === on) return;
    input("shore-satellite").checked = on;
    input("shore-satellite").dispatchEvent(new Event("change"));
  }
  function setMap(name, on) {
    if (name === "none") {
      maps.clear();
      setShores(false);
    } else if (on) {
      if (BASES.includes(name)) for (const base of BASES) maps.delete(base);
      maps.add(name);
    } else maps.delete(name);
    yearly.set(maps.has("years"));
    sayMaps();
    listPhotos();
  }
  for (const box of boxes) {
    box.addEventListener("change", () => {
      if (["streets", "none"].includes(box.dataset.map)) state.streetsForScan = false;
      if (["photos", "none"].includes(box.dataset.map)) sharing.wanted = box.checked && box.dataset.map === "photos"; // opening one's own photo also switches this on, but asks nobody
      setMap(box.dataset.map, box.checked);
      saveMaps([...maps].filter((name) => name !== "streets" || !state.streetsForScan));
    });
  }
  shoresTop.addEventListener("change", () => setShores(shoresTop.checked));
  input("shore-satellite").addEventListener("change", sayMaps);
  menu.querySelector(".fluxatlas-scale").style.background = scaleColours("height");
  menu.querySelector(".fluxatlas-marks").append(...scaleMarks());
  const yearly = !watched ? { set() {}, close() {} } : pictureHistory(watched, { find: (name) => part(`years-${name}`), draw: (pictures) => {
    pastNow = pictures.map(({ id }) => `past-${id}`);
    for (const { id, source } of pictures) past.set(`past-${id}`, source);
    drawMaps();
  } });
  yearly.set(maps.has("years"));
  sayMaps();

  // Height above water and water change have colours that could be mistaken for a height change, and so do the dots on the
  // yearly shorelines. So they are off while one shows.
  let clash = false;
  function avoidConfusion() {
    const now = site.has("change") && input("colours").checked;
    if (now === clash) return;
    clash = now;
    if (now && maps.has("water")) setMap("water", false);
    if (now && maps.has("low")) setMap("satellite", true);
    for (const box of boxes) if (["water", "low"].includes(box.dataset.map)) box.disabled = now;
    part("map-note").textContent = now ? "Height above water and Water change are off while a height change shows, because their colours could be confused with it." : "";
    shore?.hideRates(now);
  }
  watched?.on("styledata", avoidConfusion);
  watched?.on("moveend", sayMaps);
  const redrawMaps = () => drawMaps();
  watched?.on("styledata", redrawMaps);
  watched?.on("moveend", listPhotos);
  // Says which background map is still loading, or did not come.
  const mapNames = { "map-relief": "relief", "map-depth": "sea floor", "map-earth": "satellite picture", "map-satellite": "satellite picture", "map-lidar": "lidar ground",
    "map-water": "water change", "map-low": "heights", "map-sea": "sea", "map-low-relief": "hills", "map-streets": "roads and buildings", "shore-pacific": "yearly shorelines",
    ...Object.fromEntries(Object.keys(PHOTO_SOURCES).map((id) => [id, "aerial photo, which may not cover this place"])) };
  const sayMap = statusLine(part("map-status"), part("map-status-text"), button("map-again"));
  // Shared and own pictures are added as they are found, so the one that is chosen is named by itself.
  const namesNow = () => (shared.has(photoList.value) ? { ...mapNames, [`map-${photoList.value}`]: "aerial photo, which may not cover this place" } : mapNames);
  const watch = watched && watchMap(watched, namesNow, ({ loading, failed }) => {
    if (maps.has("low") && !loading.length && watched.getLayer("map-sea")) {
      withoutHeights(watched, "map-sea").catch(() => false).then((blank) => { part("low-note").textContent = blank ? "There is no height data here." : ""; });
    }
    if (loading.length) sayMap(`Loading the ${joined(loading)}…`);
    else sayMap(failed.length ? `Some of the map could not be loaded: ${joined(failed)}.` : "", failed.length > 0);
  });
  button("map-again").addEventListener("click", () => { sayMap(""); watch.retry(); });
  listPhotos();
  shore = new ShorePanel(app, site, find, { step, changed: refresh, shared, opened: showPhoto });
  pair = new SurveyPair(app, container, { step, compared: showPair, status: (words) => { part("status").textContent = words; }, begin: () => {
    forgetScan();
    for (const name of ["scan", "project"]) input(name).value = "";
  } });
  bluff = new BluffPanel(app, site, container, { step, changed: refresh, download });

  // What is still missing before the scan can be aligned, or "".
  function needed() {
    const [day, firstDay] = [input("scan-date").value, input("first-date").value];
    if (!state.scan) return "Choose a scan.";
    if (state.scan.unplaced && state.baseline) return "Press “Find where it belongs” under Baseline.";
    if (!isPossible(day)) return "Enter the day the scan was made.";
    if (!state.baseline) return "Choose a baseline.";
    if (state.baseline.relative_only) {
      if (!isPossible(firstDay)) return "Enter the day the first scan was made.";
      if (firstDay >= day) return "The first scan must be from an earlier day than the scan.";
    }
    if (!drawer.shapes.length && !input("whole").checked) return "Outline stable ground.";
    return "";
  }

  // Opens the step that is waiting for something and the one before it, whose answer may need checking. A scan also opens the
  // baseline step, because its day can be filled in later. A step with a warning
  // stays open too. Only when one of these changes, so a step that someone opens or closes by hand stays that way.
  const steps = [...container.querySelectorAll("[data-step]")];
  let stepsNow;
  function openSteps() {
    const { scan, baseline } = state;
    const day = input("scan-date").value;
    const outlined = drawer.shapes.length > 0 || input("whole").checked;
    const relative = Boolean(baseline?.relative_only);
    const at = !scan || (!isPossible(day) && !(scan.unplaced && baseline)) ? 1
      : !baseline || scan.unplaced || (relative && !(isPossible(input("first-date").value) && input("first-date").value < day)) ? 2
        : !outlined ? 3 : 4;
    const measured = Boolean(state.checked);
    const open = steps.map((one, i) => [...one.querySelectorAll(".fluxatlas-warning")].some(({ hidden }) => !hidden)
      || (!measured && (i + 1 === at || (i + 2 === at && i < 3) || (i === 1 && scan && !baseline))));
    part("done-1").textContent = scan ? day : "";
    part("done-2").textContent = baseline?.name ?? "";
    part("done-3").textContent = input("whole").checked ? "All of it" : drawer.shapes.length ? part("areas").textContent.match(/about .*? m²/)?.[0] ?? "" : "";
    if (stepsNow === open.join()) return;
    stepsNow = open.join();
    steps.forEach((one, i) => { one.open = open[i]; });
  }

  // A result that was opened from a file has no steps to show. Anything that is open can be cleared.
  function showBegin() {
    const opened = Boolean(state.saved && state.checked);
    container.querySelector(".fluxatlas").classList.toggle("fluxatlas-opened", opened);
    button("new").hidden = !(state.scan || state.baseline || state.checked || state.image || pair?.found || shore?.holds || bluff?.holds
      || drawer.shapes.length);
    button("new").disabled = state.busy;
  }

  // Someone who draws needs the whole map, so an open Maps menu folds until the shape is finished.
  let folded = null; // null while nobody draws, otherwise whether the menu was open before
  function makeRoom(drawing) {
    if (drawing === (folded !== null)) return;
    if (drawing) folded = part("maps").open;
    part("maps").open = drawing ? false : folded || part("maps").open;
    if (!drawing) folded = null;
  }

  function refresh() {
    const drawing = drawer.corners !== null;
    const measuring = measurers.some(({ corners }) => corners) || Boolean(shore?.drawing || bluff?.drawing);
    makeRoom(drawing || measuring);
    const count = drawer.shapes.length;
    const stableM2 = drawer.shapes.reduce((sum, shape) => sum + areaM2(shape), 0);
    const whole = input("whole").checked;
    for (const control of [...container.querySelectorAll("input[type=file]"), input("image")]) control.disabled = state.busy || drawing || measuring;
    for (const name of ["survey", "first"]) input(name).disabled ||= !state.scan;
    button("search").disabled = button("stream").disabled = state.busy || !state.scan;
    const unplaced = Boolean(state.scan?.unplaced);
    part("unplaced").hidden = !unplaced;
    button("place").hidden = !unplaced || !state.baseline;
    button("place").disabled = state.busy;
    button("draw").disabled = state.busy || measuring || !state.scan || unplaced || whole;
    button("clear").disabled = state.busy || measuring || (!count && !drawing);
    const phones = Boolean(state.scan && state.baseline?.relative_only);
    const twice = Boolean(state.scan?.twice || state.baseline?.twice);
    part("undercut").hidden = !twice || !state.baseline;
    part("undercut-yes").hidden = !phones;
    part("undercut-note").textContent = phones
      ? "Tick this only if you saw it yourself. If the phone lost its place instead, every number can be metres wrong."
      : "Only the 3D comparison can measure an undercut bank, and it needs two scans. Choose your first scan of this place as the baseline.";
    button("structures").disabled = state.busy || !state.scan || unplaced;
    button("align").disabled = state.busy || drawing || measuring || needed() !== "";
    pair?.refresh(state.busy || drawing || measuring);
    shore?.refresh(state.busy || drawing || bluff?.drawing || measurers.some(({ corners }) => corners));
    bluff?.refresh(state.busy || drawing || shore?.drawing || measurers.some(({ corners }) => corners));
    part("needed").textContent = needed();
    part("first-day").hidden = !state.baseline?.relative_only;
    const others = (mine) => state.busy || drawing || shore?.drawing || bluff?.drawing || measurers.some((one) => one !== mine && one.corners);
    part("three-needs").hidden = phones;
    button("compare3d").disabled = measuring || others() || !phones;
    button("compare3d").textContent = state.three ? "Open the 3D view" : "Compare in 3D";
    button("slice3d").disabled = others(sliceDrawer) || !phones;
    button("slice3d").textContent = sliceDrawer.corners ? "Cancel" : "Draw a line for a true cross-section";
    button("volume").disabled = others(areaDrawer);
    button("follow").disabled = others(bankDrawer);
    button("follow").textContent = bankDrawer.corners ? "Finish the line" : "Follow a bank";
    const something = Boolean(state.results.volume || state.results.stretch || state.results.moved || (state.results.retreat && !state.results.retreat.no_edge));
    button("report").disabled = state.busy || drawing || measuring || !something;
    part("report-needs").hidden = something;
    part("report-needs").textContent = `${state.surveys ? "Find banks that moved, or measure" : "Measure"} a volume or an edge first.`;
    button("save").disabled = state.busy || drawing || measuring;
    for (const one of container.querySelectorAll("[data-start]")) one.disabled = drawing || measuring; // finish the shape first
    button("retreat").disabled = others(lineDrawer);
    button("every").disabled = measuring || others();
    button("find-moved").disabled = measuring || others();
    for (const one of part("moved-list").querySelectorAll("button")) one.disabled = measuring || others();
    button("volume").textContent = areaDrawer.corners ? "Finish this area" : "Outline an area for volume";
    button("retreat").textContent = lineDrawer.corners ? "Cancel" : "Draw a line across an edge";
    button("draw").textContent = drawing ? "Finish this area" : "Draw an area";
    part("areas").textContent = drawing
      ? "Click the map to add corners. Press Enter to finish, or Escape to cancel."
      : count ? `${count} area${count > 1 ? "s" : ""} outlined, about ${stableM2.toFixed(0)} m².` +
        (stableM2 < GOOD_STABLE_M2 ? ` Less than ${GOOD_STABLE_M2} m² is often refused.` : "") : "";
    openSteps();
    showBegin();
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
        if (WORK.has(command)) state.unsaved = !sample; // the examples can be opened again
        if (command === "save" || command === "open") state.unsaved = false;
        // done can return the first and last part it filled. They can land below what is on screen. The top matters most,
        // so that is brought into view last.
        const [first, last] = done(result) ?? [];
        for (const name of [last, first]) if (name) part(name).scrollIntoView({ block: "nearest" });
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

  // Shows the steps for what someone has. Results stay with the choice they belong to, and come back with it.
  function showSteps(kind) {
    container.querySelector(".fluxatlas").dataset.shows = kind;
    for (const one of container.querySelectorAll("[data-start]")) one.setAttribute("aria-pressed", String(one.dataset.start === kind));
    // Edges are traced on its photos. On a phone the menu would cover the little map that is left.
    if (kind === "shore" && !document.querySelector("[data-mobile-shell]")) part("maps").open = true;
  }
  for (const one of container.querySelectorAll("[data-start]")) one.addEventListener("click", () => showSteps(one.dataset.start));
  showSteps("scan");
  placeSearch(part("find-place"), { message: part("place-message"), list: part("place-list"), go: ({ center, bounds }) => {
    const map = app.getMap();
    if (bounds) map.fitBounds(bounds, { padding: 40, maxZoom: 15, duration: 1200 });
    else map.easeTo({ center, zoom: Math.max(map.getZoom(), 15), duration: 1200 });
  } });

  function forgetResult() {
    part("result").hidden = true;
    part("measure").hidden = part("three").hidden = true;
    state.three = null;
    for (const name of ["volume", "volume-notes", "retreat", "retreat-parts", "retreat-notes", "section", "three-result", "slice-info", "slice", "stretch", "stretch-notes", "stretch-chart"]) part(name).replaceChildren();
    forgetHistory();
    for (const name of ["moved", "moved-list"]) part(name).replaceChildren();
    part("moved-care").hidden = button("moved-csv").hidden = true;
    state.measured.clear();
    state.results = {};
    state.checked = null;
    part("project-info").textContent = "";
    for (const measurer of measurers) measurer.remove();
    for (const name of ["later", "change"]) site.hide(name);
    avoidConfusion();
    if (site.has("scan")) app.setLayerVisibility("fluxatlas-scan", true); // hidden while a result is shown
  }

  // Called whenever a measuring shape changes. Measures each finished shape once.
  function measured(measurer) {
    refresh();
    const [shape] = measurer.shapes;
    if (!shape || measurer.corners || state.measured.get(measurer) === shape) return;
    state.measured.set(measurer, shape);
    const kind = measurer === areaDrawer ? "volume" : "retreat";
    delete state.results[kind];
    if (kind === "retreat") forgetHistory();
    const keep = (show, ...where) => (result) => { state.results[kind] = result; show(result); return where; };
    if (kind === "volume") step("volume", "Measuring the volume", { area: shape }, keep(showVolume, "volume", "volume-notes"));
    else step("retreat", "Measuring along the line", { line: shape }, keep(showRetreat, "retreat", "section")).then(showDays);
  }

  // Clears everything that was opened, drawn or measured, and shows the first question again. The map stays where it is.
  if (sample) button("new").textContent = "Start a new comparison";
  button("new").addEventListener("click", () => {
    // The home page keeps its examples apart from the visitor's own work, so it opens the other workbench.
    // The message must not be returned: Safari's engine then says that it came from the home page itself, which ignores it.
    if (sample && window.parent !== window) {
      window.parent.postMessage("fluxatlas-new", location.origin);
      return;
    }
    if ((state.unsaved || shore.lines.length) && !window.confirm("Clear everything here? Work that you have not saved is lost.")) return;
    forgetScan();
    forgetImage();
    if (shared.get(photoList.value)?.own) setMap("photos", false);
    shore.clear();
    pair.clear();
    bluff.clear();
    listPhotos();
    state.unsaved = false;
    for (const name of ["scan", "project"]) input(name).value = "";
    part("status").textContent = "";
    showSteps("scan");
    refresh();
    part("begin").scrollIntoView();
    container.querySelector("[data-start]").focus();
  });

  function showMoved(result) {
    state.results.moved = result;
    part("moved").textContent = movedWords(result);
    part("moved-care").hidden = button("moved-csv").hidden = !result.banks.length;
    foundDrawer.marks = result.banks.flatMap(({ lines, moved_m }) => lines.map((line, i) =>
      markFor(line, { mean_m: moved_m[i], range_m: 0 })));
    foundDrawer.draw();
    part("moved-list").replaceChildren(...result.banks.map((bank) => {
      const item = document.createElement("li");
      const choose = document.createElement("button");
      choose.type = "button";
      choose.textContent = bankWords(bank);
      choose.addEventListener("click", () => {
        const [lngs, lats] = [0, 1].map((axis) => bank.lines.flat().map((point) => point[axis]));
        app.getMap().fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 60, maxZoom: 18.5, duration: 800 });
        // Measures across the place that moved most, as if the line had been drawn there.
        lineDrawer.shapes = [bank.lines[bank.moved_m.indexOf(bank.most_m)]];
        lineDrawer.draw();
      });
      item.append(choose);
      return item;
    }));
    return ["moved", "moved-list"];
  }

  // The bank that was just measured, in the surveys of all the other years.
  function forgetHistory() {
    delete state.results.history;
    for (const name of ["history", "history-chart"]) part(name).replaceChildren();
    part("every").hidden = button("history-csv").hidden = true;
  }

  function offerHistory() {
    const { sources } = pair.others();
    part("every").hidden = sources.length < 2;
    part("every-years").textContent = `Compares ${state.surveys.earlier.year} with ${sources.length} other surveys, one after another. That can take a minute.`;
  }

  function showHistory() {
    const [line] = lineDrawer.shapes;
    const { earlier } = state.surveys;
    step("bankHistory", "Measuring the bank in every survey", { line, ...pair.others() }, (found) => showYears({ first: earlier, ...found }));
  }

  // The edge on the line, in all scans of the site that were opened together.
  function showDays() {
    const [line] = lineDrawer.shapes;
    if (!state.site || !line || !state.results.retreat) return undefined;
    return step("siteHistory", "Measuring the edge on every day", { line }, (found) =>
      showYears({ first: siteBaseline(state.saved), scans: true, ...found }));
  }

  function showYears(history) {
    state.results.history = history;
    part("history").textContent = historyWords(history);
    drawHistory(part("history-chart"), history);
    button("history-csv").hidden = false;
    return ["history", "history-chart"];
  }

  // Each measuring line is 35 m long. The part around the bank is enough to see.
  // A black arrow the way the bank moved, or a grey line where that is too close to tell. Red and blue mean height on this map.
  function markFor([start, end], { mean_m, range_m }) {
    const along = (share) => [0, 1].map((i) => start[i] + share * (end[i] - start[i]));
    const clear = Math.abs(mean_m) > range_m;
    const [from, to] = wayMoved([along(0.15), along(0.9)], mean_m);
    return { from, to, colour: clear ? "#000000" : "#8a9299", head: clear };
  }

  function followed() {
    refresh();
    const [path] = bankDrawer.shapes;
    if (!path || bankDrawer.corners || state.measured.get(bankDrawer) === path) return;
    state.measured.set(bankDrawer, path);
    delete state.results.stretch;
    bankDrawer.marks = [];
    bankDrawer.draw();
    for (const name of ["stretch", "stretch-notes", "stretch-chart"]) part(name).replaceChildren();
    button("stretch-csv").hidden = true;
    step("followBank", "Measuring along the bank", { path }, showStretch);
  }

  function showStretch(result) {
    state.results.stretch = result;
    const { headline, detail, more } = stretchWords(result);
    part("stretch").textContent = `${headline}.`;
    part("stretch-notes").textContent = `${detail}${rateWords(result.whole, state.surveys)} ${more}`;
    drawStretch(part("stretch-chart"), result);
    button("stretch-csv").hidden = false;
    bankDrawer.marks = result.places.flatMap((place, i) => (place
      ? [markFor(result.lines[i], place)] : []));
    bankDrawer.draw();
    return ["stretch", "stretch-chart"];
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
    const size = rounded(Math.abs(net_m3), range_m3);
    const [low, high] = [net_m3 - range_m3, net_m3 + range_m3];
    part("volume").textContent = low <= 0 && high >= 0
      ? `No clear change in volume: ${net_m3 < 0 ? "−" : "+"}${size.value} ± ${size.range} m³.`
      : `${net_m3 < 0 ? "Lost" : "Gained"} ${size.value} ± ${size.range} m³.`;
    part("volume-notes").textContent = `Measured over ${Math.round(area_m2).toLocaleString("en-CA")} m².` +
      (covered < 0.95 ? ` Only ${(100 * covered).toFixed(0)}% of the outline was measured. The rest is not included.` : "") +
      (steep > 0.2 ? ` ${(100 * steep).toFixed(0)}% is steeper than 45°, where volume is less certain.` : "");
  }

  // Opens a comparison of two public surveys in the same place as a scan's result.
  function showPair(chosen, result) {
    state.surveys = chosen;
    state.pictures.baseline = result.baseline_picture;
    site.show("baseline", `Ground in ${chosen.earlier.year}`, result.baseline_picture);
    showResult(result);
    part(result.passed ? "measure" : "outcome").scrollIntoView();
  }

  // What to call the two dates: their years or days where they are known.
  function twoDates() {
    const { surveys, saved } = state;
    if (surveys) return [surveys.earlier.year, surveys.later.year];
    return saved?.baseline_date && saved.scan_date ? [saved.baseline_date, saved.scan_date] : ["Baseline", "Scan"];
  }

  function showRetreat(result) {
    drawSection(part("section"), result.section, twoDates());
    part("retreat-parts").textContent = partsWords(result.parts) || result.no_parts || "";
    part("retreat-parts").classList.toggle("fluxatlas-warning", Boolean(result.parts?.undercut));
    if (result.no_edge) {
      part("retreat").textContent = `Retreat not measured. ${result.no_edge}`;
      part("retreat-notes").textContent = "";
      return;
    }
    const { mean_m, range_m, least_m, most_m, profiles, missed } = result;
    const thing = state.surveys ? "bank" : "edge";
    const size = rounded(Math.abs(mean_m), range_m); // no finer than the range deserves, as in the report
    const digits = size.range.split(".")[1]?.length ?? 0;
    part("retreat").textContent = Math.abs(mean_m) <= range_m
      ? `No clear movement ${state.surveys ? "half way up the bank" : "of the edge"}: ${mean_m < 0 ? "−" : "+"}${size.value} ± ${size.range} m.`
      : `The ${thing} moved ${mean_m > 0 ? "back" : "forward"} ${size.value} ± ${size.range} m.`;
    part("retreat-notes").textContent = (state.surveys ? `Measured half way up its face.${rateWords(result, state.surveys)} ` : "") +
      `Average of ${profiles} profiles over 10 m of ${thing}, from ` +
      `${signed(least_m, digits)} to ${signed(most_m, digits)} m. Positive is back toward the start of the line.` +
      (missed ? ` The ${thing} was not found on ${missed} more.` : "");
    if (state.surveys) offerHistory();
  }

  function forgetBaseline() {
    pair.forget();
    state.baseline = state.saved = state.sourcesSaved = state.surveys = null;
    state.site = false;
    part("baseline-info").textContent = "";
    part("first-twice").hidden = true;
    input("undercut").checked = false;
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
    part("scan-twice").hidden = true;
    input("undercut").checked = false;
    part("sources").hidden = true;
    part("placed").hidden = true;
    part("structures").textContent = "";
    if (state.streetsForScan) setMap("streets", false);
    state.streetsForScan = false;
    input("whole").checked = false;
    for (const name of ["survey", "first", "scan-date", "first-date"]) input(name).value = "";
  }

  function warnTwice(name, words, more = "") {
    part(name).textContent = words ? words + more : "";
    part(name).hidden = !words;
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
      warnTwice("first-twice", result.twice);
    });
  }

  input("scan").addEventListener("change", ({ target }) => {
    const [file] = target.files;
    if (!file) return;
    forgetScan();
    input("project").value = "";
    showSteps("scan");
    input("scan-date").value = dateFromName(file.name);
    step("loadScan", "Reading the scan", { file }, (result) => {
      if (!result.unplaced) return showScan(result);
      state.scan = result;
      part("scan-info").textContent = `${(result.points / 1e6).toFixed(1)} million points.`;
    });
  });

  function showScan(result) {
    state.scan = result;
    site.show("scan", "Scan, as uploaded", result.picture);
    site.zoomTo(result.bounds);
    warnTwice("scan-twice", result.twice, " It is orange on the map. Lining up this scan will be refused, unless the bank really is undercut (see step 4). Otherwise scan again in one slow pass, without going back over the same ground.");
    part("scan-info").textContent = `${(result.points / 1e6).toFixed(1)} million points, ` +
      `${result.width_m.toFixed(0)} × ${result.height_m.toFixed(0)} m, about ${result.area_m2.toFixed(0)} m² of ground.` +
      (result.area_m2 < GOOD_SCAN_M2 ? ` We suggest ${GOOD_SCAN_M2} m² or more. A smaller scan is refused more often.` : "") +
      (result.thinning > 1 ? ` This is a large scan, so 1 in every ${result.thinning} points is used.` : "") +
      (state.lookedAt ? distanceWords(state.lookedAt, result.bounds) : "") +
      (input("scan-date").value ? " The day below comes from the file name. Please check it." : "");
  }

  // A scan that does not say where it is gets a baseline around the middle of the map. False when the map is too far out.
  async function nearHere() {
    if (!state.scan?.unplaced) return true;
    const map = app.getMap();
    if (map.getZoom() < CLOSE_ENOUGH) {
      part("status").textContent = "First zoom in on the map to where the scan was made, until only a kilometre or two of land shows.";
      return false;
    }
    const { lng, lat } = map.getCenter();
    state.scan.bounds = [lng, lat, lng, lat];
    await step("lookNear", "Looking around the middle of the map", { place: [lng, lat] }, () => {});
    return true;
  }

  button("place").addEventListener("click", () => step("placeScan", "Looking for the scan's place", {}, (result) => {
    showScan(result);
    part("placed").hidden = false;
    part("placed").textContent = (result.unique ? `Found. The next best place fits ${result.unique.toFixed(1)} times worse.`
      : "Found, but the baseline is hardly larger than the scan, so there was no other place to compare with.") +
      (result.lean_deg ? ` It leaned by ${result.lean_deg.toFixed(1)}° and was levelled to match the baseline.` : "") +
      " Is this where you scanned? Look at the map before you go on.";
  }));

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
    const files = [...target.files];
    const photos = files.filter(({ name }) => /\.jpe?g$/i.test(name));
    if (photos.length) {
      target.value = "";
      shore.openPhotos(photos, part("own-note"));
    }
    const file = files.find((one) => !photos.includes(one));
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

  input("survey").addEventListener("change", async ({ target }) => {
    const files = [...target.files];
    if (!files.length) return;
    input("first").value = "";
    const find = (...endings) => files.find(({ name }) => endings.some((end) => name.toLowerCase().endsWith(end)));
    const [tiff, grid, header] = [find(".tif", ".tiff"), find(".bin"), find(".hdr")];
    if (tiff && !(await nearHere())) target.value = "";
    else if (tiff) useBaseline("terrain", "Reading the survey", { source: tiff }, "Your survey");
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

  button("search").addEventListener("click", async () => {
    part("sources").hidden = true;
    if (!(await nearHere())) return;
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
        if (times === 2) done(!watch.failed("map-streets")); // a failure would look the same as "nothing here"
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
  button("find-moved").addEventListener("click", () => step("findMoved", "Looking at every bank", {}, showMoved));
  button("moved-csv").addEventListener("click", () =>
    download(`banks-${state.surveys.earlier.year}-to-${state.surveys.later.year}.csv`, movedCsv(state.results.moved.banks)));
  button("every").addEventListener("click", showHistory);
  button("history-csv").addEventListener("click", () =>
    download(historyFile(state.results.history), historyCsv(state.results.history)));
  button("follow").addEventListener("click", () => (bankDrawer.corners ? bankDrawer.finish() : bankDrawer.start()));
  button("stretch-csv").addEventListener("click", () => {
    const { earlier, later } = state.surveys;
    download(`bank-${earlier.year}-to-${later.year}.csv`, stretchCsv(state.results.stretch));
  });
  button("compare3d").addEventListener("click", compare3d);
  button("slice3d").addEventListener("click", () => (sliceDrawer.corners ? sliceDrawer.cancel() : sliceDrawer.start()));
  button("retreat").addEventListener("click", () => (lineDrawer.corners ? lineDrawer.cancel() : lineDrawer.start()));
  input("whole").addEventListener("change", () => { drawer.cancel(); forgetResult(); refresh(); });

  input("undercut").addEventListener("change", () => { forgetResult(); refresh(); });

  button("align").addEventListener("click", () => {
    forgetResult();
    const areas = input("whole").checked ? null : drawer.shapes;
    const undercut = input("undercut").checked && !part("undercut").hidden && !part("undercut-yes").hidden;
    if (undercut) state.want3d = true;
    step("align", "Aligning and checking", { areas, undercut }, showResult).then(() => {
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
    const { surveys } = result;
    part("turn").hidden = surveys;
    for (const name of ["result", "measure", "three"]) part(name).dataset.for = surveys ? "surveys" : "scan";
    part("measure-title").textContent = surveys || state.saved ? "Measure change" : "5. Measure change";
    showSteps(surveys ? "surveys" : "scan");
    part("save-note").textContent = surveys ? SAVE_SURVEYS : SAVE_SCAN;
    part("water-warning").textContent = `${waterWords(result.water)} Surveys only guess at its surface.`;
    part("water-warning").hidden = part("follow").hidden = part("find").hidden = !surveys;
    button("stretch-csv").hidden = true;
    part("sideways").textContent = surveys ? "How much this differs from place to place" : "Likely sideways error at the edge";
    part("left-out").textContent = surveys ? "Difference between two halves of the area" : "Typical gap on ground kept out as a test";
    part("ranges").textContent = surveys
      ? "Ranges are 95%. On real inland banks that should not have moved they held at least 93 times in 100. They do not include plants " +
        "mistaken for ground, or even sinking of the whole area."
      : "Ranges are 95%. In trials on real sea cliffs, those for an edge held only 83 to 91 times in 100, so allow a little more. " +
        "They do not include errors in the baseline, plants, or even sinking of the whole scan.";
    part("verdict").textContent = surveys
      ? (result.passed ? "Passed. The two surveys agree on ground that did not change." : "Refused. These two surveys do not line up well enough to measure change.")
      : result.passed
      ? "Passed. The scan fits its baseline."
      : "Refused. Do not measure change from this scan.";
    part("reasons").replaceChildren(...result.reasons.map((reason) => {
      const item = document.createElement("li");
      item.textContent = reason;
      return item;
    }));
    part("cautions").textContent = result.cautions.join(" ");
    part("cautions").hidden = !result.passed || !result.cautions.length;
    part("relative").hidden = !result.relative_only;
    part("help").hidden = result.passed || surveys;
    if (!result.passed) part("help").querySelector("a").href = refusalEmail(result);
    part("result").hidden = false;
    if (!result.passed) return;
    state.checked = result;
    state.pictures.change = result.picture;
    const [from, to] = twoDates();
    const title = surveys ? `Ground in ${to}` : "Scan, lined up";
    state.laterTitle = title;
    if (site.has("scan")) app.setLayerVisibility("fluxatlas-scan", false); // as uploaded, it lies on top and out of place
    site.show("later", title, result.later_picture, 0);
    part("fade-from").textContent = from;
    part("fade-to").textContent = to;
    input("fade").setAttribute("aria-label", `Fade the ground from ${from} to ${to}`);
    site.show("change", "Height change", result.picture, CHANGE_OPACITY);
    avoidConfusion();
    drawRamp();
    part("loss").textContent = `${result.change_scale_m} m lost`;
    part("gain").textContent = `${result.change_scale_m} m gained`;
    part("measure").hidden = false;
    part("three").hidden = surveys;
  }

  const shapesNow = () => ({ volume: areaDrawer.shapes[0], retreat: lineDrawer.shapes[0], stretch: bankDrawer.shapes[0] });
  const about = () => (state.saved ? { ...state.saved } : state.surveys ? {
    scan_date: state.surveys.later.year, baseline_name: surveyName(state.surveys.earlier), baseline_date: state.surveys.earlier.year,
  } : {
    scan_date: input("scan-date").value, baseline_name: state.baseline.name,
    baseline_date: state.baseline.relative_only ? input("first-date").value : "",
  });

  button("report").addEventListener("click", () => {
    const { scan_date, baseline_name, baseline_date } = about();
    const chosen = ["scan", "survey", "first"].flatMap((name) => [...input(name).files].map((file) =>
      ({ role: name === "scan" ? "scan" : "baseline", name: file.name })));
    openReport({ day: scan_date, baseline: baseline_name, baselineDay: baseline_date, checked: state.checked, surveys: state.surveys,
      results: { ...state.results }, shapes: shapesNow(), pictures: { ...state.pictures }, sources: state.sourcesSaved ?? chosen });
  });

  button("save").addEventListener("click", () => {
    const shapes = shapesNow();
    const details = about();
    details.measurements = Object.entries(state.results).map(([kind, { section, ...result }]) =>
      ({ kind, shape: shapes[kind], result }));
    if (state.surveys) details.surveys = { earlier: aboutSurvey(state.surveys.earlier), later: aboutSurvey(state.surveys.later) };
    const name = state.surveys ? `surveys-${details.baseline_date}-to-${details.scan_date}` : `scan-${details.scan_date}`;
    step("save", "Saving", { details }, ({ file }) => {
      download(`${name}.fluxatlas`, file);
      part("status").textContent = `Saved (${(file.length / 1e6).toFixed(1)} MB). Look in your downloads.`;
    });
  });

  input("fade").addEventListener("input", ({ target }) => {
    site.fade("later", state.laterTitle, Number(target.value) / 100);
  });
  input("colours").addEventListener("change", ({ target }) => { app.setLayerVisibility("fluxatlas-change", target.checked); avoidConfusion(); });

  input("project").addEventListener("change", ({ target }) => {
    const files = [...target.files];
    if (!files.length) return;
    forgetScan();
    input("scan").value = "";
    step("open", files.length > 1 ? "Opening the projects" : "Opening the project", { files }, (result) => {
      const { scan_date, baseline_name, baseline_date, about_surveys: surveys, dates } = result;
      state.site = Boolean(dates);
      if (surveys.later) state.surveys = surveys;
      state.saved = { scan_date, baseline_name, baseline_date };
      state.sourcesSaved = result.sources;
      state.pictures.baseline = result.baseline_picture;
      site.show("baseline", state.surveys ? `Ground in ${surveys.earlier.year}` : "Baseline", result.baseline_picture);
      showResult(result);
      site.zoomTo(result.bounds);
      part("project-info").textContent = state.surveys
        ? `Public surveys of ${surveys.earlier.year} and ${surveys.later.year}. ${[...new Set([surveys.earlier.credit, surveys.later.credit])].join(". ")}.`
        : dates ? `${dates.length} scans of one site, from ${dates[0]} to ${scan_date}, all compared with ${baseline_name}. ` +
          "The map shows the newest. Draw a line across the edge to see where it was on each day."
        : `Scan of ${scan_date}, compared with ${baseline_name}${baseline_date ? ` of ${baseline_date}` : ""}.`;
      const kinds = { volume: [areaDrawer, showVolume], retreat: [lineDrawer, showRetreat], stretch: [bankDrawer, showStretch],
        history: [null, showYears], moved: [null, showMoved] };
      for (const { kind, shape, result: numbers } of result.measurements) {
        const [measurer, show] = kinds[kind];
        if (!measurer) {
          show(numbers);
          continue;
        }
        state.measured.set(measurer, shape); // already measured
        state.results[kind] = numbers;
        measurer.shapes = [shape];
        measurer.draw();
        show(numbers);
      }
      part("project-info").scrollIntoView();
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
    if (data?.fluxatlasView) {
      showView(data.fluxatlasView);
      if (data.surveys === true) findSurveys(data.fluxatlasView.center);
      return;
    }
    if (!Array.isArray(data?.fluxatlasFiles)) return;
    await compareFiles(data.fluxatlasFiles);
    if (!state.scan) return;
    if (data.survey?.length) await choose("survey", ...data.survey);
    else if (data.search && !state.baseline) button("search").click();
  }

  // The place someone was looking at on the globe, with the same maps. null means no place in particular.
  function showView({ center, zoom, maps: wanted = ["satellite", "water"] }) {
    state.lookedAt = center;
    if (!center) return;
    if (!state.scan && !state.saved) app.getMap()?.jumpTo({ center, zoom });
    if (!maps.size) return; // they chose to have none
    setMap(BASES.find((name) => wanted.includes(name) && !(clash && name === "low")) ?? "satellite", true);
    for (const name of ["water", "streets"]) setMap(name, wanted.includes(name) && !clash);
    setShores(wanted.includes("shores"));
  }

  // Someone without a scan, sent from a place on the public page.
  function findSurveys(center) {
    if (!center || state.busy) return;
    const map = app.getMap();
    map?.jumpTo({ center, zoom: Math.max(map.getZoom(), 15) }); // close enough to see one bank
    showSteps("surveys");
    part("pair").scrollIntoView();
    pair.find();
  }

  async function compareFiles(files, in3d = false) {
    if (files.every(({ name }) => /\.fluxatlas$/i.test(name))) return choose("project", ...files);
    if (files.length === 1) return choose("scan", files[0]);
    // Two scans: the one from the earlier day is the baseline.
    const days = files.map(({ name }) => dateFromName(name));
    const [first, later] = days[0] && days[1] && days[0] > days[1] ? [files[1], files[0]] : files;
    await choose("scan", later);
    if (!state.scan) return;
    if (in3d) state.want3d = true; // the 3D view opens by itself once the check has passed
    await choose("first", first);
    if (state.baseline && !(days[0] && days[1])) {
      part("status").textContent = "The file names do not say which scan is older. Check both days above, and swap the files if needed.";
    }
  }
  window.addEventListener("message", receive);
  const warn = (event) => { if (state.unsaved) event.preventDefault(); }; // the browser asks whether to leave
  window.addEventListener("beforeunload", warn);
  if (window.parent !== window) window.parent.postMessage("fluxatlas-ready", location.origin);

  // The page around us says that an example is still loading: our own line for that is further down than people look.
  // The message must not be the function's last act: see tell() in landing/welcome.js.
  const exampleDone = () => {
    const failed = /^(Something went wrong|Refused)/.test(part("status").textContent);
    if (window.parent !== window) { window.parent.postMessage(`fluxatlas-example-${failed ? "failed" : "shown"}`, location.origin); }
  };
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
      await state.running;
    }).finally(exampleDone);
  } else if (/^[a-z]+$/.test(sample ?? "")) {
    fetch(`welcome/sample/${sample}.fluxatlas`).then(async (response) => {
      if (!response.ok) throw new Error("the example is missing");
      await choose("project", new File([await response.blob()], `${sample}.fluxatlas`));
    }).catch((error) => { part("status").textContent = `Something went wrong: ${error.message}`; }).finally(exampleDone);
  }

  refresh();
  return () => {
    window.removeEventListener("message", receive);
    window.removeEventListener("beforeunload", warn);
    watched?.off("styledata", drawRamp);
    helper.stop();
    for (const each of [drawer, ...measurers]) each.remove();
    watched?.off("styledata", redrawMaps);
    watched?.off("moveend", listPhotos);
    watched?.off("moveend", sayMaps);
    watched?.off("styledata", avoidConfusion);
    yearly.close();
    watch?.stop();
    clearTimeout(sharing.soon);
    sharing.asking?.abort();
    shore.close();
    maps.clear();
    pastNow = [];
    drawMaps();
    for (const forget of protocols) forget();
    site.clear();
    menu.remove();
  };
}
