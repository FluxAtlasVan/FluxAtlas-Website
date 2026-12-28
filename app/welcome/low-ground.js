// "Height above water" on the globe: how far each place is above the river, lake or sea it drains to, alone or with
// where water moved or where people live. Working that out needs the whole river basin, not one map tile, so it is
// read, not calculated here. Far out, tiles made once by scripts/make_globe_tiles.py. From LIVE on, the public files.
import { statusLine, watchMap } from "../plugins/fluxatlas/map-status.js";
import "../plugins/fluxatlas/geotiff/geotiff.js"; // defines globalThis.GeoTIFF
import { LIDAR } from "../plugins/fluxatlas/surroundings.js";

const BAKED = "/globe-tiles";
const HEIGHTS = "https://glo-30-hand.s3.us-west-2.amazonaws.com/v1/2021/Copernicus_DSM_COG_10_";
const PEOPLE = "https://jrc-ghsl.s3.amazonaws.com/ghs-pop/r2023a/4326/3asec/2020/GHS_POP_E2020_GLOBE_R2023A_4326_3ss_V1_0.tif";
const OFTEN_WATER = "https://storage.googleapis.com/global-surface-water/tiles2021/occurrence";
const LIVE = 9; // the zoom from which the public files are read. One step before it, the made tiles are enlarged
const DETAIL = 0.6; // source cells per map pixel, at least. More would look a little sharper and cost four times the data
const SIZE = 256;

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

// heights and people: classes, one per pixel, people three bands. wet: 1 where water is seen most of the time.
export function paint(choice, heights, people, wet) {
  const out = new Uint8ClampedArray(heights.length * 4);
  for (let i = 0; i < heights.length; i++) {
    if (heights[i] >= NO_DATA) continue; // see-through, so the picture of the Earth shows
    let colour = wet?.[i] ? WATER : SCALES[choice][heights[i]];
    if (people) {
      const bands = [perKm2(people[3 * i]), perKm2(people[3 * i + 1]), perKm2(people[3 * i + 2])];
      const all = bands[0] + bands[1] + bands[2];
      const strength = Math.min(1, Math.max(0, Math.log10(all / 30) / 2.6)); // from 30 to 12,000 people per km2
      if (strength > 0) {
        const mixed = [0, 1, 2].map((k) => bands.reduce((sum, n, band) => sum + n * FOLK[band][k], 0) / all);
        const cover = strength * (1 - .4 * bands[2] / all);
        colour = colour.map((c, k) => c + (mixed[k] - c) * cover);
      }
    }
    out.set([...colour, 255], 4 * i);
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

const context = () => new OffscreenCanvas(SIZE, SIZE).getContext("2d", { willReadFrequently: true });
async function pixels(blob) {
  const canvas = context();
  canvas.drawImage(await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" }), 0, 0, SIZE, SIZE);
  return canvas.getImageData(0, 0, SIZE, SIZE).data;
}

// One value per channel and pixel, from a made tile or the matching part of a coarser one. Null if there is none.
async function made(kind, z, x, y, signal) {
  const known = await openIndex();
  const up = Math.max(0, z - known.last);
  const [from, column, row] = [z - up, x >> up, y >> up];
  if (!has(known[kind][from], row * 2 ** from + column)) return null;
  const response = await fetch(`${BAKED}/${kind}/${from}/${column}/${row}.webp`, { signal });
  if (!response.ok) throw new Error(`Height above water: error ${response.status}`);
  const data = await pixels(await response.blob());
  const channels = kind === "people" ? 3 : 1;
  const out = new Uint8Array(SIZE * SIZE * channels);
  const [left, top] = [(x - column * 2 ** up) * SIZE, (y - row * 2 ** up) * SIZE];
  for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) {
    const at = 4 * (((top + j) >> up) * SIZE + ((left + i) >> up));
    for (let c = 0; c < channels; c++) out[(j * SIZE + i) * channels + c] = Math.round(data[at + c] / 8);
  }
  return out;
}

// The public files ------------------------------------------------------------------------

// Keeps what neighbouring tiles share, and forgets the oldest, and anything that failed.
function keeper(most) {
  const kept = new Map();
  return (key, make) => {
    let value = kept.get(key);
    kept.delete(key);
    value ??= make().catch((error) => { kept.delete(key); throw error; });
    kept.set(key, value);
    if (kept.size > most) kept.delete(kept.keys().next().value);
    return value;
  };
}
const files = keeper(60);
const blocks = keeper(120);
const open = (url) => files(url, async () => {
  const tiff = await globalThis.GeoTIFF.fromUrl(url, { blockSize: 65_536, cacheSize: 60 });
  return Promise.all(Array.from({ length: await tiff.getImageCount() }, (_, i) => tiff.getImage(i)));
});

// Longitude of each column and latitude of each row of pixels, at their centres.
export function pixelPlaces(z, x, y) {
  const middle = (i) => (i + .5) / SIZE;
  return {
    lon: Float64Array.from({ length: SIZE }, (_, i) => (x + middle(i)) / 2 ** z * 360 - 180),
    lat: Float64Array.from({ length: SIZE }, (_, i) => Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + middle(i)) / 2 ** z))) * 180 / Math.PI),
  };
}

// Calls put(pixel, value) with the nearest cell of a file in degrees, from its coarsest version that is fine enough.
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
  await Promise.all(down.flatMap((by) => across.map(async (bx) => {
    const box = [bx * step, by * step, Math.min(width, (bx + 1) * step), Math.min(height, (by + 1) * step)];
    const data = await blocks(`${url} ${level} ${bx} ${by}`, () => image.readRasters({ window: box, interleave: true }));
    for (let j = 0; j < SIZE; j++) {
      if (rows[j] < box[1] || rows[j] >= box[3]) continue;
      for (let i = 0; i < SIZE; i++) {
        if (columns[i] >= box[0] && columns[i] < box[2]) put(j * SIZE + i, data[(rows[j] - box[1]) * (box[2] - box[0]) + columns[i] - box[0]], j);
      }
    }
  })));
}

async function liveHeights(z, x, y) {
  const known = await openIndex();
  const places = pixelPlaces(z, x, y);
  const out = new Uint8Array(SIZE * SIZE).fill(NO_DATA);
  const jobs = [];
  for (let west = Math.floor(places.lon[0]); west <= places.lon[SIZE - 1]; west++) {
    for (let south = Math.floor(places.lat[SIZE - 1]); south <= places.lat[0]; south++) {
      if (!has(known.files, (south + 90) * 360 + west + 180)) continue; // open sea, or a country without data
      jobs.push(sample(`${HEIGHTS}${cellName(west, south)}_HAND.tif`, z, places, (i, metres) => { out[i] = heightClass(metres); }));
    }
  }
  await Promise.all(jobs);
  return out;
}

async function livePeople(z, x, y, heights) {
  const places = pixelPlaces(z, x, y);
  const out = new Uint8Array(SIZE * SIZE * 3);
  // The file counts people per cell of 3 seconds, and its coarser versions hold averages of those counts.
  const cellKm2 = Array.from(places.lat, (v) => 111.32 / 1200 * 110.57 / 1200 * Math.cos(v * Math.PI / 180));
  await sample(PEOPLE, z, places, (i, count, row) => {
    if (count > 0 && heights[i] < NO_DATA) out[3 * i + (heights[i] < TWO ? 0 : heights[i] < FIVE ? 1 : 2)] = peopleClass(count / cellKm2[row]);
  });
  return out;
}

async function oftenWater(z, x, y, signal) {
  const response = await fetch(`${OFTEN_WATER}/${z}/${x}/${y}.png`, { signal });
  if (!response.ok) return null; // open sea has no tiles
  const data = await pixels(await response.blob());
  return Uint8Array.from({ length: SIZE * SIZE }, (_, i) => (data[4 * i + 3] > 100 && data[4 * i] < 120 ? 1 : 0));
}

// For the map's protocol list: addresses look like low://people/z/x/y
export async function lowTile({ url }, { signal }) {
  const [choice, ...at] = url.slice("low://".length).split("/");
  const [z, x, y] = at.map(Number);
  const live = z >= LIVE;
  const heightsComing = live ? liveHeights(z, x, y) : made("height", z, x, y, signal);
  const [heights, wet, people] = await Promise.all([heightsComing,
    oftenWater(z, x, y, signal).catch(() => null),
    choice !== "people" ? null : live ? heightsComing.then((found) => livePeople(z, x, y, found)) : made("people", z, x, y, signal)]);
  const canvas = context();
  if (heights) canvas.putImageData(new ImageData(paint(choice, heights, people, wet), SIZE, SIZE), 0, 0);
  return { data: await (await canvas.canvas.convertToBlob()).arrayBuffer() };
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
    if (map.getZoom() < LIVE - 1 || !map.isSourceLoaded("low-coast")) return false;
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
      map.addSource(`low-${name}`, { type: "raster", tileSize: SIZE, maxzoom: 13, tiles: [`low://${name}/{z}/{x}/{y}`],
        attribution: name === "people" ? `${attribution}. People: GHS-POP, EC JRC` : attribution });
      map.addLayer({ id: `low-${name}`, type: "raster", source: `low-${name}`, layout: { visibility: "none" },
        paint: { "raster-resampling": "nearest", "raster-fade-duration": 150 } }, below);
    }
    map.addSource("low-coast", { type: "vector", url: "https://tiles.openfreemap.org/planet" });
    map.addSource("low-relief", LIDAR);
    // The public files do not say where the sea is. OpenStreetMap does.
    map.addLayer({ id: "low-sea", type: "fill", source: "low-coast", "source-layer": "water", minzoom: LIVE - 1,
      filter: ["==", ["get", "class"], "ocean"], paint: { "fill-color": "#050e1c" } }, below);
    map.addLayer({ id: "low-shade", type: "hillshade", source: "low-relief", minzoom: 7, paint: { "hillshade-exaggeration": 0.3,
      "hillshade-shadow-color": "#02040a", "hillshade-highlight-color": "#9fb4c8", "hillshade-accent-color": "#0b1220" } }, below);
  }

  function show() {
    if ((on || waiting) && !map.getSource("low-height")) addLayers();
    if (!map.getSource("low-height")) return;
    for (const name of CHOICES) map.setLayoutProperty(`low-${name}`, "visibility",
      (on ? name === choice : waiting && name === "height") ? "visible" : "none");
    for (const id of ["low-sea", "low-shade"]) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    const part = 100 / EDGES.length;
    scale.style.background = `linear-gradient(90deg, ${SCALES[choice].map((c, i) => `rgb(${c}) ${i * part}% ${(i + 1) * part}%`)})`;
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
