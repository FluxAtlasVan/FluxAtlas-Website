// Public background maps, shared by the workbench and the public page. Each provider can see which
// area is being looked at, which the workbench says beside its switches for them.
// They are for finding your way, not for comparing scans with. Aerial photos are in photos.js.
import { LOW_SHADE, SEA_LAYER, SEA_SOURCE, lowSource } from "./above-water.js";
import { WATER_MAX_ZOOM } from "./water.js";

const GEM15 = "https://data.source.coop/portolan-mirrors/gem-15-catalog/gem-15/terrain/gem-15-dsm-terrarium.pmtiles";
const GEBCO = "https://wms.gebco.net/mapserv?service=WMS&request=GetMap&version=1.3.0&layers=GEBCO_LATEST_2&styles=" +
  "&crs=EPSG:3857&width=256&height=256&format=image/png&bbox=";
const TILE = 256; // pixels

// The Earth from far away. The sharper pictures below take over between zoom 7 and 9.
export const EARTH = {
  type: "raster", tileSize: 256, maxzoom: 8,
  tiles: ["https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg"],
  attribution: "NASA Blue Marble",
};
export const SATELLITE = {
  type: "raster", tileSize: 256, minzoom: 7, maxzoom: 14,
  tiles: ["https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg"],
  attribution: "Sentinel-2 cloudless 2016 by EOX",
};
// Ground, plants and buildings at 15 m. Gaps are filled from the 30 m Copernicus map.
export const RELIEF = {
  type: "raster-dem", tileSize: TILE, maxzoom: 14, encoding: "terrarium", tiles: ["gem15://{z}/{x}/{y}"],
  attribution: "Relief: GEM-15, produced by Google (CC BY 4.0), gaps from Copernicus WorldDEM-30",
};
// Bare ground from public lidar, 0.25 to 5 m, in about 40 countries. Elsewhere it is the 30 m Copernicus map.
// Surveys of different years are joined in it, so it is not offered as a baseline.
export const LIDAR = {
  type: "raster-dem", tileSize: 512, maxzoom: 17, encoding: "terrarium", tiles: ["https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"],
  attribution: '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>',
};
// Where water spread or withdrew, in 30 m squares. The tiles are drawn at half size, to look sharp.
export const WATER = {
  type: "raster", tileSize: 128, maxzoom: WATER_MAX_ZOOM, tiles: ["water://{z}/{x}/{y}"],
  attribution: "Water change: EC JRC/Google",
};
// The sea floor in cells of about 450 m. Much of it is worked out from gravity, not measured.
// shade is dark or light: how to draw its land, which shows only where the relief has none.
export const depth = (shade) => ({
  type: "raster", tileSize: TILE, maxzoom: 9, tiles: [`gebco://${shade}/{bbox-epsg-3857}`],
  attribution: "Sea floor: GEBCO Compilation Group (2026)",
});
// The relief's own colours. reliefTile puts water at -1 m, which is left clear so that the sea floor shows.
export const landColours = (stops) => ["interpolate", ["linear"], ["elevation"], -1, "rgba(0,0,0,0)",
  ...stops.flatMap(([metres, colour]) => [metres, colour])];

// The workbench's maps, bottom to top. choice is the switch in the panel that each belongs to, or a list of them.
// One of BASES shows at a time, as on the globe. The others go on top.
export const BASES = ["satellite", "relief", "low", "years"];
export const MAP_SOURCES = { "map-earth": EARTH, "map-satellite": SATELLITE, "map-relief": RELIEF, "map-depth": depth("light"), "map-water": WATER, "map-lidar": LIDAR,
  "map-low": lowSource("height"), "map-sea": SEA_SOURCE, "map-low-relief": LIDAR,
  "map-streets": { type: "vector", url: "https://tiles.openfreemap.org/planet" } }; // roads and buildings from OpenStreetMap
export const MAP_LAYERS = [
  { choice: "relief", id: "map-depth", type: "raster", source: "map-depth" },
  { choice: "relief", id: "map-land", type: "color-relief", source: "map-relief", paint: {
    "color-relief-color": landColours([[0, "#d9dfd0"], [300, "#e4dfcb"], [1500, "#cfc2ab"], [4000, "#f4f3f1"]]) } },
  { choice: ["satellite", "years"], id: "map-earth", type: "raster", source: "map-earth" },
  // This one is only sharp enough to be useful from closer in.
  { choice: ["satellite", "years"], id: "map-satellite", type: "raster", source: "map-satellite", minzoom: 7, paint: {
    "raster-opacity": ["interpolate", ["linear"], ["zoom"], 7, 0, 9, 1] } },
  { choice: "low", id: "map-low-earth", type: "raster", source: "map-earth", paint: { "raster-brightness-max": 0.45 } }, // where there are no heights
  { choice: "low", id: "map-low", type: "raster", source: "map-low" },
  { choice: "low", id: "map-sea", source: "map-sea", ...SEA_LAYER },
  { choice: "low", id: "map-low-shade", source: "map-low-relief", ...LOW_SHADE },
  { choice: "relief", id: "map-shade", type: "hillshade", source: "map-relief", paint: { "hillshade-exaggeration": 0.35 } },
  { choice: "lidar", id: "map-lidar", type: "hillshade", source: "map-lidar", minzoom: 11, paint: { "hillshade-exaggeration": 0.5 } },
  { choice: "water", id: "map-water", type: "raster", source: "map-water" },
  { choice: "streets", id: "map-roads", type: "line", source: "map-streets", "source-layer": "transportation", minzoom: 13,
    paint: { "line-color": "#b45309", "line-width": 3, "line-dasharray": [2, 1] } },
  { choice: "streets", id: "map-buildings", type: "line", source: "map-streets", "source-layer": "building", minzoom: 13,
    paint: { "line-color": "#b45309", "line-width": 2 } },
];

let archive;
function openArchive() {
  archive ??= new Promise((resolve, reject) => {
    const script = document.createElement("script"); // this library is not a module
    script.src = new URL("pmtiles/pmtiles.js", import.meta.url).href;
    script.onload = () => resolve(new window.pmtiles.PMTiles(GEM15));
    script.onerror = () => { archive = undefined; reject(new Error("the relief reader could not load")); };
    document.head.append(script);
  });
  return archive;
}

// Without a blob, it starts from an empty tile.
async function editPixels(blob, edit) {
  const canvas = new OffscreenCanvas(TILE, TILE);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (blob) context.drawImage(await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" }), 0, 0);
  const image = context.getImageData(0, 0, TILE, TILE);
  edit(image.data);
  context.putImageData(image, 0, 0);
  return (await canvas.convertToBlob()).arrayBuffer();
}

// Marks water as -1 m. Heights are whole metres here, and the sea is perfectly flat, at 0 to 2 m depending
// on the place. So a low cell level with its neighbours is water, or land too flat to matter in a background.
// Three of the four are enough: where two surveys meet at sea, one can say 0 m and the other 1 m, which drew a box in the sea.
// data is RGBA in the terrarium encoding: metres + 32768 = red * 256 + green + blue / 256.
export function clearWater(data, width = TILE) {
  const cells = data.length / 4;
  const metres = new Float32Array(cells);
  for (let i = 0; i < cells; i++) metres[i] = data[4 * i] * 256 + data[4 * i + 1] + data[4 * i + 2] / 256 - 32768;
  const water = new Uint8Array(cells);
  const clear = (enough) => {
    const found = [];
    for (let i = 0; i < cells; i++) {
      if (metres[i] > 3 || water[i]) continue;
      const column = i % width;
      const near = [column ? i - 1 : i, column < width - 1 ? i + 1 : i, i >= width ? i - width : i, i + width < cells ? i + width : i];
      if (enough(i, near)) found.push(i);
    }
    for (const i of found) {
      water[i] = 1;
      data.set([127, 255, 0, 255], 4 * i);
    }
  };
  clear((i, near) => metres[i] <= 0 || near.filter((j) => metres[j] === metres[i]).length >= 3);
  clear((i, near) => near.every((j) => j === i || water[j])); // the corners of such a box
}

// GEBCO's bright land colours become a quiet grey green. Its sea is always bluer.
export function quietLand(data, shade) {
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    if (b > r && b >= 0.75 * g) continue;
    const light = 0.3 * r + 0.59 * g + 0.11 * b;
    data.set(shade === "dark" ? [0.52 * light, 0.6 * light, 0.53 * light] : [185 + 0.2 * light, 190 + 0.2 * light, 178 + 0.2 * light], i);
  }
}

// Both are for the map's protocol list, under the names gem15 and gebco. Addresses look like gem15://z/x/y
export async function reliefTile({ url }, { signal }) {
  const [z, x, y] = url.slice("gem15://".length).split("/").map(Number);
  const opened = openArchive();
  const tile = await (await opened).getZxy(z, x, y, signal).catch((error) => {
    if (!signal?.aborted && archive === opened) archive = undefined; // the reader does not recover, so the next try starts a new one
    throw error;
  });
  // An empty pixel reads as far below 0 m, so a missing tile is cleared like water.
  return { data: await editPixels(tile && new Blob([tile.data]), (data) => clearWater(data)) };
}

// and gebco://dark/west,south,east,north
export async function depthTile({ url }, { signal }) {
  const [shade, bounds] = url.slice("gebco://".length).split("/");
  const response = await fetch(GEBCO + bounds, { signal });
  const isPicture = response.headers.get("content-type")?.startsWith("image/"); // problems can arrive as text
  if (!response.ok || !isPicture) throw new Error(`Sea floor map: error ${response.status}`);
  return { data: await editPixels(await response.blob(), (data) => quietLand(data, shade)) };
}

// Roads and buildings from OpenStreetMap -----------------------------------------------------

const PAVED = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service", "rail"]);

// Whether any part of a line or outline is inside [west, south, east, north].
export function touches(geometry, [west, south, east, north]) {
  const parts = { LineString: (c) => [c], MultiLineString: (c) => c, Polygon: (c) => c, MultiPolygon: (c) => c.flat() }[geometry.type];
  if (!parts) return false;
  return parts(geometry.coordinates).some((line) => line.some((end, i) => {
    const start = line[Math.max(i - 1, 0)];
    // Cut the stretch down to the box, one side at a time (Liang-Barsky).
    let [from, to] = [0, 1];
    for (const [axis, low, high] of [[0, west, east], [1, south, north]]) {
      const step = end[axis] - start[axis];
      if (step === 0) {
        if (start[axis] < low || start[axis] > high) return false;
        continue;
      }
      const [near, far] = [(low - start[axis]) / step, (high - start[axis]) / step].sort((a, b) => a - b);
      [from, to] = [Math.max(from, near), Math.min(to, far)];
    }
    return from <= to;
  }));
}

// What OpenStreetMap shows inside the bounds, among features read from its tiles.
export function structuresIn(bounds, buildings, roads) {
  return {
    buildings: buildings.some(({ geometry }) => touches(geometry, bounds)),
    roads: roads.some(({ geometry, properties }) => PAVED.has(properties.class) && touches(geometry, bounds)),
  };
}
