// "What drives erosion" on the globe: a longer ice-free season, warming permafrost, sea level rise and floods.
// The pictures are made once by scripts/make_driver_tiles.py. See docs/what-drives-erosion.md before changing the words.
import { statusLine, watchMap } from "../plugins/fluxatlas/map-status.js";
import { emptyPicture, enlarged, keeper, pixels } from "../plugins/fluxatlas/smooth.js";

const MADE = "/driver-tiles";
// Colours, from little to much. The same lists are in scripts/make_driver_tiles.py.
export const ICE = ["#125a78", "#35b3c6", "#e2fdff"]; // 0 to 120 days
export const WATER = ["#123a78", "#2b7fe0", "#7fd4ff", "#ffffff"]; // 0 to 6 m, and 10 to 60 cm of sea level rise
export const [SOON, LATER] = ["#e3202f", "#ffa8a6"];
const NAMES = { ice: "ice-free season", frost: "permafrost", flood: "floods", coast: "sea level rise" };
const PICTURES = ["frost", "flood", "ice"]; // from the bottom up. The coast goes on top
export const TOO_CLOSE = 12; // from here on a visitor looks at one site, and these maps are far too coarse for that
export const ENLARGED = 3; // zooms past the last one made for which tiles are enlarged here. After that they are smooth enough for the map to do it
const COAST_GONE = 8; // the line gives way to the floods themselves

const bits = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const indexes = {};
function openIndex(folder) {
  indexes[folder] ??= (async () => {
    const response = await fetch(`${folder}/index.json`);
    if (!response.ok) throw new Error(`${folder}: error ${response.status}`);
    const { tiles } = await response.json();
    return Object.fromEntries(Object.entries(tiles).map(([name, zooms]) => [name, zooms.map(bits)]));
  })().catch((error) => { delete indexes[folder]; throw error; });
  return indexes[folder];
}

// A tile from a folder of made pictures, for addresses such as driver://flood/z/x/y. on-top.js uses it too. last is the closest
// zoom that was made. Closer in, the pictures are enlarged here, because the map itself would leave seams between them.
const kept = keeper(100);
export async function madeTile(folder, url, last) {
  const [name, ...at] = url.split("://")[1].split("/");
  const [z, x, y] = at.map(Number);
  const index = await openIndex(folder);
  const exists = (from, column, row) => { // where there is nothing, nobody is asked for it
    const place = row * 2 ** from + column;
    return index[name][from][place >> 3] & (128 >> (place & 7));
  };
  const file = async (from, column, row) => {
    const response = await fetch(`${folder}/${name}/${from}/${column}/${row}.webp`);
    if (!response.ok) throw new Error(`${folder}: error ${response.status}`);
    return response.blob();
  };
  if (z <= last) return { data: exists(z, x, y) ? await (await file(z, x, y)).arrayBuffer() : await emptyPicture() };
  return { data: await enlarged({ z, x, y, last }, (from, column, row) => (exists(from, column, row)
    ? kept(`${folder}/${name}/${from}/${column}/${row}`, async () => pixels(await file(from, column, row))) : null)) };
}
// For the map's protocol list.
const LAST = { ice: 5, frost: 6, flood: 8 }; // the closest zoom that was made
export const driverTile = ({ url }) => madeTile(MADE, url, LAST[url.split("/")[2]]);

// What the turning globe shows. A visitor finds the same two ticked in welcome.html (Isaac's decision, December 28, 2026).
const FRONT = ["flood", "ice"];
export const FRONT_LAYERS = FRONT.map((name) => `driver-${name}`);

// below is the layer that these go under.
export function erosionDrivers(map, addProtocol, below) {
  const panel = document.querySelector("#drivers");
  const chosen = new Set([...panel.querySelectorAll("[data-driver]:checked")].map(({ dataset }) => dataset.driver));
  let on = false;
  let wet = false; // whether water change lies on top, so that its loading is told too
  let waiting = false; // they load, but front-fade.js decides whether they are seen
  addProtocol("driver", driverTile);

  const [status, words, again] = ["#drivers-status", "#drivers-status-text", "#drivers-again"].map((id) => document.querySelector(id));
  const say = statusLine(status, words, again);
  const watched = () => (on ? { ...Object.fromEntries([...chosen].map((name) => [`driver-${name}`, NAMES[name]])), ...(wet && { water: "water change" }) } : {});
  const watch = watchMap(map, watched, ({ loading, failed }) => {
    if (!on) return;
    if (loading.length) say("Loading…");
    else if (failed.length) say("Some of the map could not be loaded.", true);
    else tellZoom();
  }, 500);
  again.addEventListener("click", () => { say(""); watch.retry(); });

  function tellZoom() {
    const zoom = map.getZoom();
    say(!chosen.size ? "" : zoom >= TOO_CLOSE ? "Too coarse to show one site. Zoom out to see it."
      : zoom >= COAST_GONE && chosen.has("coast") ? "Zoom out to see sea level rise. Up close, floods show where the sea could reach." : "");
  }

  function addLayers() {
    const credit = { ice: "Sea ice: Copernicus ERA5", frost: "Permafrost: Karjalainen 2018",
      flood: "Floods: JRC, Deltares", coast: "Sea level: IPCC AR6" };
    for (const name of PICTURES) {
      map.addSource(`driver-${name}`, { type: "raster", tileSize: 256, maxzoom: LAST[name] + ENLARGED, tiles: [`driver://${name}/{z}/{x}/{y}`], attribution: credit[name] });
      map.addLayer({ id: `driver-${name}`, type: "raster", source: `driver-${name}`, maxzoom: TOO_CLOSE,
        paint: { "raster-fade-duration": 250 } }, below);
    }
    map.addSource("driver-coast", { type: "geojson", data: `${MADE}/coast.json`, attribution: credit.coast });
    map.addLayer({ id: "driver-coast", type: "line", source: "driver-coast", maxzoom: COAST_GONE, layout: { "line-join": "round", "line-cap": "round" }, paint: {
      "line-color": ["interpolate", ["linear"], ["get", "cm"], ...WATER.flatMap((colour, i) => [10 + 50 * i / (WATER.length - 1), colour])],
      "line-width": ["interpolate", ["linear"], ["zoom"], 1, 1.2, 6, 3],
      "line-opacity": ["interpolate", ["linear"], ["zoom"], COAST_GONE - 2, 1, COAST_GONE, 0] } }, below);
  }

  function show() {
    if ((on || waiting) && !map.getSource("driver-ice")) addLayers();
    if (!map.getSource("driver-ice")) return;
    for (const name of Object.keys(NAMES)) {
      map.setLayoutProperty(`driver-${name}`, "visibility", (waiting ? FRONT.includes(name) : on && chosen.has(name)) ? "visible" : "none");
    }
  }
  const across = (colours) => `linear-gradient(90deg, ${colours.join(", ")})`;
  for (const [id, colours] of [["#drivers-ice", ICE], ["#drivers-coast", WATER], ["#drivers-flood", WATER]]) {
    panel.querySelector(id).style.background = across(colours);
  }
  panel.style.setProperty("--soon", SOON);
  panel.style.setProperty("--later", LATER);
  for (const box of panel.querySelectorAll("[data-driver]")) {
    box.addEventListener("change", () => {
      chosen[box.checked ? "add" : "delete"](box.dataset.driver);
      say("");
      show();
      tellZoom();
      watch.check();
    });
  }
  return {
    set(value, water) {
      if (value !== on) say("");
      on = value;
      wet = water;
      panel.hidden = !on;
      show();
    },
    wait(value) { waiting = value; show(); },
    ready: () => FRONT_LAYERS.every((id) => map.isSourceLoaded(id) && !watch.failed(id)),
  };
}
