// "Height above water" on the globe: how far each place is above the river, lake or sea it drains to, alone or with
// where water moved or where people live. Working that out needs the whole river basin, not one map tile, so it is
// read, not calculated here. Far out, tiles made once by scripts/make_globe_tiles.py. From LIVE on, the public files.
import { statusLine, watchMap } from "../plugins/fluxatlas/map-status.js";
import { SIZE, asPicture, cellPixels, crop, emptyPicture, gather, keeper, marginFor, pixels, smooth } from "../plugins/fluxatlas/smooth.js";
import { LIDAR } from "../plugins/fluxatlas/surroundings.js";

const BAKED = "/globe-tiles";
const HEIGHTS = "https://glo-30-hand.s3.us-west-2.amazonaws.com/v1/2021/Copernicus_DSM_COG_10_";
const PEOPLE = "https://jrc-ghsl.s3.amazonaws.com/ghs-pop/r2023a/4326/3asec/2020/GHS_POP_E2020_GLOBE_R2023A_4326_3ss_V1_0.tif";
const OFTEN_WATER = "https://storage.googleapis.com/global-surface-water/tiles2021/occurrence";
// Most phones and Macs have two or more dots per pixel of the page. They get tiles of the next zoom, drawn at half the size.
const FINER = globalThis.devicePixelRatio > 1 ? 1 : 0;
const FROM = 8; // the zoom of the map from which the public files are read. Before it, the made tiles are enlarged
const LIVE = FROM + 1 + FINER; // the same as a zoom of tiles
const DETAIL = 0.6; // source cells per map pixel, at least. More would look a little sharper and cost four times the data

// Lower edge of each height class, in metres. The same list is in scripts/make_globe_tiles.py.
export const EDGES = [0, .1, .25, .5, .75, 1, 1.3, 1.6, 2, 2.5, 3, 3.6, 4.3, 5, 6, 7, 8.5, 10, 12, 14.5, 17, 20, 25, 32, 40, 50, 70, 100, 150, 250];
export const NO_DATA = 30, SEA = 31;
const [TWO, FIVE] = [2, 5].map((metres) => EDGES.indexOf(metres));

export function heightClass(metres) {
  if (!Number.isFinite(metres)) return NO_DATA;
  let i = EDGES.length - 1;
  while (i > 0 && metres < EDGES[i]) i--;
  return i;
}
// The same with parts of a class, so that heights can be averaged and coloured without steps. Classes grow with height, so halfway
// between 1 m and 100 m is about 10 m, as the eye expects of this scale.
export function heightStep(metres) {
  const i = heightClass(metres);
  return i >= EDGES.length - 1 ? i : i + (Math.max(0, metres) - EDGES[i]) / (EDGES[i + 1] - EDGES[i]);
}
// People per km2 in 31 steps of about 40% each, as in the made tiles.
export const peopleClass = (perKm2) => (perKm2 >= 1 ? Math.min(31, Math.round(2 * Math.log2(perKm2))) : 0);
const perKm2 = (step) => (step ? 2 ** (step / 2) : 0);

// Colours. One scale at every zoom, so a colour always means the same height.
const BRIGHT = [[0, [236, 255, 246]], [1, [120, 230, 216]], [2, [50, 180, 198]], [5, [22, 116, 164]], [10, [20, 76, 128]], [20, [24, 58, 104]], [50, [22, 36, 70]], [250, [14, 19, 38]]];
const QUIET = [[0, [62, 104, 116]], [5, [30, 60, 84]], [20, [20, 36, 60]], [250, [12, 16, 32]]]; // under the other two
const colours = (stops) => EDGES.map((metres) => {
  const next = stops.findIndex(([edge]) => edge > metres);
  if (next < 0) return stops.at(-1)[1];
  const [[a, from], [b, to]] = [stops[next - 1], stops[next]];
  const share = Math.log((metres + .5) / (a + .5)) / Math.log((b + .5) / (a + .5));
  return from.map((c, k) => Math.round(c + (to[k] - c) * share));
});
const SCALES = { height: colours(BRIGHT), change: colours(QUIET), people: colours(QUIET) };
const FOLK = [[255, 92, 64], [255, 190, 92], [150, 156, 176]]; // under 2 m, 2 to 5 m, higher
const WATER = [5, 14, 28];

// One value per pixel. steps: heights as from heightStep(). cover: 0 where nothing is known, 1 where all is. people: three lists of
// people per km2, living under 2 m, at 2 to 5 m, and higher. wet: 1 where water is seen most of the time.
export function paint(choice, { steps, cover, people, wet }) {
  const out = new Uint8ClampedArray(steps.length * 4);
  const scale = SCALES[choice];
  for (let i = 0; i < steps.length; i++) {
    if (!(cover[i] > 0.01)) continue; // see-through, so the picture of the Earth shows
    const step = Math.min(scale.length - 1, Math.max(0, steps[i]));
    const [below, above] = [scale[Math.floor(step)], scale[Math.min(scale.length - 1, Math.floor(step) + 1)]];
    const [under, middle, over] = people ? [people[0][i], people[1][i], people[2][i]] : [0, 0, 0];
    const all = under + middle + over;
    const strength = all > 30 ? Math.min(1, Math.log10(all / 30) / 2.6) : 0; // from 30 to 12,000 people per km2
    const crowd = strength && strength * (1 - 0.4 * over / all);
    for (let k = 0; k < 3; k++) {
      let colour = below[k] + (above[k] - below[k]) * (step % 1);
      if (wet) colour += (WATER[k] - colour) * wet[i];
      if (crowd) colour += ((under * FOLK[0][k] + middle * FOLK[1][k] + over * FOLK[2][k]) / all - colour) * crowd;
      out[4 * i + k] = colour;
    }
    out[4 * i + 3] = 255 * Math.min(1, cover[i]);
  }
  return out;
}

// Which files and tiles exist --------------------------------------------------------------

const bits = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const has = (list, position) => Boolean(list[position >> 3] & (128 >> (position & 7)));
export const cellName = (west, south) => `${south < 0 ? "S" : "N"}${String(Math.abs(south)).padStart(2, "0")}_00_${
  west < 0 ? "W" : "E"}${String(Math.abs(west)).padStart(3, "0")}_00`;
let index;
function openIndex() {
  index ??= (async () => {
    const response = await fetch(`${BAKED}/index.json`);
    if (!response.ok) throw new Error(`Height above water: error ${response.status}`);
    const { last, files, height, people } = await response.json();
    return { last, files: bits(files), height: height.map(bits), people: people.map(bits) };
  })().catch((error) => { index = undefined; throw error; });
  return index;
}

// The made tiles --------------------------------------------------------------------------

const tiles = keeper(150);
const madeTile = (kind) => async (z, x, y) => {
  const known = await openIndex();
  if (!has(known[kind][z], y * 2 ** z + x)) return null;
  return tiles(`${kind}/${z}/${x}/${y}`, async () => {
    const response = await fetch(`${BAKED}/${kind}/${z}/${x}/${y}.webp`);
    if (!response.ok) throw new Error(`Height above water: error ${response.status}`);
    return pixels(await response.blob());
  });
};
// All values in the files are times 8. A class stands for the middle of its heights.
const madeHeights = (at, steps) => gather(at, madeTile("height"), (i, data, from) => {
  const step = Math.round(data[from] / 8);
  if (step < NO_DATA) steps[i] = step + 0.5;
});
const madePeople = (at, people) => gather(at, madeTile("people"), (i, data, from) => {
  for (let k = 0; k < 3; k++) people[k][i] = perKm2(Math.round(data[from + k] / 8));
});

// The public files ------------------------------------------------------------------------

const files = keeper(60);
const blocks = keeper(120);
const open = (url) => files(url, async () => {
  await import("../plugins/fluxatlas/geotiff/geotiff.js"); // defines globalThis.GeoTIFF. Only here, because it is half a megabyte
  const tiff = await globalThis.GeoTIFF.fromUrl(url, { blockSize: 65_536, cacheSize: 60 });
  return Promise.all(Array.from({ length: await tiff.getImageCount() }, (_, i) => tiff.getImage(i)));
});

// Longitude of each column and latitude of each row of pixels, at their centres, with margin more on every side.
export function pixelPlaces(z, x, y, margin = 0) {
  const places = (start, turn) => Float64Array.from({ length: SIZE + 2 * margin }, (_, i) => turn((start + (i - margin + 0.5) / SIZE) / 2 ** z));
  return {
    lon: places(x, (share) => share * 360 - 180),
    lat: places(y, (share) => Math.atan(Math.sinh(Math.PI * (1 - 2 * share))) * 180 / Math.PI),
  };
}

// Calls put(pixel, value, row) with the nearest cell of a file in degrees, from its coarsest version that is fine enough.
async function sample(url, z, { lon, lat }, put) {
  const versions = await open(url);
  const [west, south, east, north] = versions[0].getBoundingBox();
  const wanted = DETAIL * SIZE * 2 ** z / 360 * (north - south); // rows, which the far north keeps at full detail
  const level = versions.reduce((best, v, i) => (v.getHeight() >= wanted && v.getHeight() < versions[best].getHeight() ? i : best), 0);
  const image = versions[level];
  const [width, height, step] = [image.getWidth(), image.getHeight(), image.getTileWidth()];
  const columns = Array.from(lon, (v) => Math.floor((v - west) / (east - west) * width));
  const rows = Array.from(lat, (v) => Math.floor((north - v) / (north - south) * height));
  const across = [...new Set(columns.filter((c) => c >= 0 && c < width).map((c) => Math.floor(c / step)))];
  const down = [...new Set(rows.filter((r) => r >= 0 && r < height).map((r) => Math.floor(r / step)))];
  const side = lon.length;
  await Promise.all(down.flatMap((by) => across.map(async (bx) => {
    const box = [bx * step, by * step, Math.min(width, (bx + 1) * step), Math.min(height, (by + 1) * step)];
    const data = await blocks(`${url} ${level} ${bx} ${by}`, () => image.readRasters({ window: box, interleave: true }));
    for (let j = 0; j < side; j++) {
      if (rows[j] < box[1] || rows[j] >= box[3]) continue;
      for (let i = 0; i < side; i++) {
        if (columns[i] >= box[0] && columns[i] < box[2]) put(j * side + i, data[(rows[j] - box[1]) * (box[2] - box[0]) + columns[i] - box[0]], j);
      }
    }
  })));
}

async function liveHeights(z, places, steps) {
  const known = await openIndex();
  const jobs = [];
  for (let west = Math.floor(places.lon[0]); west <= places.lon.at(-1); west++) {
    for (let south = Math.floor(places.lat.at(-1)); south <= places.lat[0]; south++) {
      if (!has(known.files, (south + 90) * 360 + west + 180)) continue; // open sea, or a country without data
      jobs.push(sample(`${HEIGHTS}${cellName(west, south)}_HAND.tif`, z, places, (i, metres) => { if (Number.isFinite(metres)) steps[i] = heightStep(metres); }));
    }
  }
  await Promise.all(jobs);
}

// Each person counts at the height of the cell they live in, so this needs the heights before they are smoothed.
async function livePeople(z, places, steps, people) {
  // The file counts people per cell of 3 seconds, and its coarser versions hold averages of those counts.
  const cellKm2 = Array.from(places.lat, (v) => 111.32 / 1200 * 110.57 / 1200 * Math.cos(v * Math.PI / 180));
  await sample(PEOPLE, z, places, (i, count, row) => {
    if (count > 0 && steps[i] < NO_DATA) people[steps[i] < TWO ? 0 : steps[i] < FIVE ? 1 : 2][i] = count / cellKm2[row];
  });
}

// How many pixels wide a cell is in the version of a file that sample() picks. Each version has cells twice as wide as the last.
export function drawnCell(metres, z, latitude) {
  let cell = cellPixels(metres, z, 0);
  while (2 * cell <= 1 / DETAIL) cell *= 2;
  return cell / Math.cos((latitude * Math.PI) / 180);
}

const waters = keeper(150);
const oftenWater = (z, x, y) => waters(`${z}/${x}/${y}`, async () => {
  const response = await fetch(`${OFTEN_WATER}/${z}/${x}/${y}.png`);
  return response.ok ? pixels(await response.blob()) : null; // open sea has no tiles
});

// For the map's protocol list: addresses look like low://people/z/x/y
export async function lowTile({ url }) {
  const [choice, ...at] = url.slice("low://".length).split("/");
  const [z, x, y] = at.map(Number);
  const live = z >= LIVE;
  const { last } = await openIndex();
  const latitude = pixelPlaces(z, x, y).lat[SIZE / 2];
  // Averaged over exactly one cell, and not at all where cells are no wider than a pixel. Any wider looks out of focus.
  const width = live ? drawnCell(30.9, z, latitude) : 2 ** (z - last);
  const crowdWidth = live ? Math.max(width, drawnCell(92.8, z, latitude)) : width;
  const wetWidth = Math.max(1.5, cellPixels(30, z, latitude)); // water is either there or not, so its edge needs a little more
  const margin = marginFor(Math.max(choice === "people" ? crowdWidth : width, wetWidth));
  const side = SIZE + 2 * margin;
  const places = pixelPlaces(z, x, y, margin);
  const steps = new Float32Array(side * side).fill(NO_DATA);
  const here = { z, x, y, last, margin };
  const people = choice === "people" && [0, 1, 2].map(() => new Float32Array(side * side));
  const wet = new Float32Array(side * side);
  await Promise.all([
    (live ? liveHeights(z, places, steps) : madeHeights(here, steps)).then(() => people && live && livePeople(z, places, steps, people)),
    people && !live && madePeople(here, people),
    gather({ ...here, last: 13 }, oftenWater, (i, data, from) => { if (data[from + 3] > 100 && data[from] < 120) wet[i] = 1; }).catch(() => {}),
  ]);
  const cover = new Float32Array(side * side);
  for (let i = 0; i < steps.length; i++) {
    if (steps[i] < NO_DATA) cover[i] = 1;
    else steps[i] = 0;
  }
  if (!cover.includes(1)) return { data: await emptyPicture() };
  const middle = (field, cell) => crop(cell > 1 ? smooth(field, side, cell) : field, side);
  const [height, known] = [middle(steps, width), middle(cover, width)];
  for (let i = 0; i < height.length; i++) if (known[i] > 0) height[i] /= known[i]; // places without data do not count
  return { data: await asPicture(paint(choice, { steps: height, cover: known, wet: middle(wet, wetWidth),
    people: people && people.map((band) => middle(band, crowdWidth)) })) };
}

// The panel and the map layers ------------------------------------------------------------

const CHOICES = ["height", "change", "people"];
// below is the layer that these go under. changed is told when the visitor picks something else to show.
export function lowGround(map, addProtocol, below, changed) {
  const bar = document.querySelector("#low");
  const scale = document.querySelector("#low-scale");
  let on = false;
  let waiting = false; // the heights load, but front-fade.js decides whether they are seen
  let choice = "height";
  addProtocol("low", lowTile);

  // The line that says what the map is waiting for, or why part of it is blank.
  const [status, words, again] = ["#low-status", "#low-status-text", "#low-again"].map((id) => document.querySelector(id));
  const say = statusLine(status, words, again);
  // Close in only: from far away the middle of the map says little about the rest.
  async function withoutData() {
    if (map.getZoom() < FROM || !map.isSourceLoaded("low-coast")) return false;
    const { lng, lat } = map.getCenter().wrap();
    const { files: known } = await openIndex();
    if (has(known, (Math.floor(lat) + 90) * 360 + Math.floor(lng) + 180)) return false;
    return !map.queryRenderedFeatures(map.project([lng, lat]), { layers: ["low-sea"] }).length; // the sea has none either
  }
  const watched = () => (on ? { [`low-${choice}`]: "heights", ...(choice === "change" && { water: "water change" }) } : {});
  const watch = watchMap(map, watched, async ({ loading, failed }) => {
    if (!on) return;
    if (loading.length) return say({ height: "Loading heights…", change: "Loading heights and water change…", people: "Loading heights and people…" }[choice]);
    if (failed.length) return say("Some of the map could not be loaded.", true);
    const [before, middle] = [choice, map.getCenter().toString()];
    const blank = await withoutData().catch(() => false);
    if (on && choice === before && map.getCenter().toString() === middle && map.isSourceLoaded(`low-${choice}`) && !Object.keys(watched()).some(watch.failed)) {
      say(blank ? "There is no height data here." : "");
    }
  }, 500);
  again.addEventListener("click", () => { say(""); watch.retry(); });

  function addLayers() {
    const attribution = "Height above water: ASF, from Copernicus WorldDEM-30";
    for (const name of CHOICES) {
      map.addSource(`low-${name}`, { type: "raster", tileSize: SIZE >> FINER, maxzoom: 13 + FINER, tiles: [`low://${name}/{z}/{x}/{y}`],
        attribution: name === "people" ? `${attribution}. People: GHS-POP, EC JRC` : attribution });
      map.addLayer({ id: `low-${name}`, type: "raster", source: `low-${name}`, layout: { visibility: "none" },
        paint: { "raster-fade-duration": 250 } }, below);
    }
    map.addSource("low-coast", { type: "vector", url: "https://tiles.openfreemap.org/planet" });
    map.addSource("low-relief", LIDAR);
    // The public files do not say where the sea is. OpenStreetMap does.
    map.addLayer({ id: "low-sea", type: "fill", source: "low-coast", "source-layer": "water", minzoom: FROM,
      filter: ["==", ["get", "class"], "ocean"], paint: { "fill-color": "#050e1c" } }, below);
    map.addLayer({ id: "low-shade", type: "hillshade", source: "low-relief", minzoom: 6, paint: {
      "hillshade-exaggeration": ["interpolate", ["linear"], ["zoom"], 6, 0, 9, 0.3], // so that hills do not appear all at once
      "hillshade-shadow-color": "#02040a", "hillshade-highlight-color": "#9fb4c8", "hillshade-accent-color": "#0b1220" } }, below);
  }

  function show() {
    if ((on || waiting) && !map.getSource("low-height")) addLayers();
    if (!map.getSource("low-height")) return;
    for (const name of CHOICES) map.setLayoutProperty(`low-${name}`, "visibility",
      (on ? name === choice : waiting && name === "height") ? "visible" : "none");
    for (const id of ["low-sea", "low-shade"]) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    const part = 100 / EDGES.length;
    scale.style.background = `linear-gradient(90deg, ${SCALES[choice].map((c, i) => `rgb(${c}) ${i * part}%`)})`;
    bar.dataset.show = choice;
  }
  for (const [i, metres] of [0, 1, 2, 5, 10, 20, 50].entries()) {
    const label = Object.assign(document.createElement("span"), { textContent: i === 6 ? `${metres} m` : metres });
    label.style.left = `${EDGES.indexOf(metres) * 100 / EDGES.length}%`;
    document.querySelector("#low-marks").append(label);
  }
  function choose(name) {
    choice = name;
    say("");
    for (const button of bar.querySelectorAll("[data-low]")) button.setAttribute("aria-pressed", button.dataset.low === name);
    show();
  }
  for (const button of bar.querySelectorAll("[data-low]")) {
    button.addEventListener("click", () => {
      choose(button.dataset.low);
      changed();
    });
  }
  return {
    set(value) {
      if (value !== on) say("");
      on = value;
      bar.hidden = !on;
      show();
    },
    wait(value) { waiting = value; show(); },
    ready: () => map.isSourceLoaded("low-height") && !watch.failed("low-height"),
    heightOnly: () => choose("height"),
    get showsMore() { return on && choice !== "height"; }, // something in warm colours over the height
    get showsChange() { return on && choice === "change"; },
  };
}
