// The shape of the ground around a drone photo, from the public lidar that the map also shades (surroundings.js). A photo that is
// drawn as if the ground were level has its hills and hollows out of place. Used only to line a photo up, never to measure from.
import { LIDAR } from "./surroundings.js";
import { metresPerDegree } from "./photo-place.js";

// How closely the tiles were made depends on the survey. At 15 a pixel is about 1.5 m in southern Canada, and at 13 it is 6 m. From 12
// out they show the 30 m map of the whole world, which is too coarse for this.
const ZOOMS = [15, 14, 13];
const TILE = 512;
const [HALF_M, CELL_M] = [300, 2];
export const WIDE = (2 * HALF_M) / CELL_M; // cells across
// The bank may have moved between the lidar and the photo. On lidar flown after the photo the old top of the bank is beach, and an
// edge drawn at that height would be metres off. So each place gets the highest ground within this distance.
const HIGHEST_WITHIN_M = 10;

// One row or column at a time: the highest value within reach cells. NaN is unknown.
export function highest(heights, wide, reach) {
  let from = heights;
  for (const [step, jump] of [[1, wide], [wide, 1]]) {
    const to = new Float32Array(from.length).fill(NaN);
    for (let j = 0; j < wide; j++) for (let i = 0; i < wide; i++) {
      for (let k = Math.max(0, i - reach); k <= Math.min(wide - 1, i + reach); k++) {
        const v = from[j * jump + k * step];
        if (!(to[j * jump + i * step] >= v) && !Number.isNaN(v)) to[j * jump + i * step] = v;
      }
    }
    from = to;
  }
  return from;
}

// Turns a grid of heights, north up around the camera, into what layOut needs: { ground, middle, varies }.
// middle: the usual height of the ground near `about`, metres [east, north] of the camera. varies: how much it differs there.
// ground(east, north): metres above middle. Unknown ground counts as level.
export function shapeOf(heights, about, reach = 75) {
  const top = highest(heights, WIDE, Math.round(HIGHEST_WITHIN_M / CELL_M));
  const cell = (east, north) => [Math.floor((east + HALF_M) / CELL_M), Math.floor((HALF_M - north) / CELL_M)];
  const near = [];
  const [x, y] = cell(...about);
  const far = reach / CELL_M;
  for (let row = Math.max(0, y - far); row <= Math.min(WIDE - 1, y + far); row++) for (let column = Math.max(0, x - far); column <= Math.min(WIDE - 1, x + far); column++) {
    const v = top[Math.floor(row) * WIDE + Math.floor(column)];
    if (!Number.isNaN(v)) near.push(v);
  }
  if (near.length < 0.5 * (2 * far) ** 2) return null;
  near.sort((a, b) => a - b);
  const [low, middle, high] = [0.05, 0.5, 0.95].map((share) => near[Math.floor(share * (near.length - 1))]);
  return { middle, varies: high - low, ground: (east, north) => {
    const [column, row] = cell(east, north);
    const v = column >= 0 && row >= 0 && column < WIDE && row < WIDE ? top[row * WIDE + column] : NaN;
    return Number.isNaN(v) ? 0 : v - middle;
  } };
}

// The heights around a point as such a grid, or null where there is no survey.
export async function heightsAround(point) {
  for (const zoom of ZOOMS) {
    const heights = await heightsAt(point, zoom);
    if (heights) return heights;
  }
  return null;
}

async function heightsAt([lng, lat], zoom) {
  const count = 2 ** zoom;
  const [perLng, perLat] = metresPerDegree(lat);
  const across = (east) => ((lng + east / perLng + 180) / 360) * count * TILE;
  const down = (north) => ((1 - Math.asinh(Math.tan(((lat + north / perLat) * Math.PI) / 180)) / Math.PI) / 2) * count * TILE;
  const [left, right, top, bottom] = [across(-HALF_M), across(HALF_M), down(HALF_M), down(-HALF_M)].map((v) => Math.floor(v / TILE));
  const tiles = new Map();
  await Promise.all(Array.from({ length: (right - left + 1) * (bottom - top + 1) }, async (_, i) => {
    const [x, y] = [left + (i % (right - left + 1)), top + Math.floor(i / (right - left + 1))];
    try {
      const answer = await fetch(LIDAR.tiles[0].replace("{z}", zoom).replace("{x}", x).replace("{y}", y), { signal: AbortSignal.timeout(20_000) });
      if (!answer.ok) return;
      const canvas = new OffscreenCanvas(TILE, TILE).getContext("2d", { willReadFrequently: true });
      canvas.drawImage(await createImageBitmap(await answer.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" }), 0, 0);
      tiles.set(`${x}/${y}`, canvas.getImageData(0, 0, TILE, TILE).data);
    } catch { /* no lidar, or no answer. The photo is then drawn as on level ground */ }
  }));
  if (!tiles.size) return null;
  return Float32Array.from({ length: WIDE ** 2 }, (_, i) => {
    const [px, py] = [across(((i % WIDE) + 0.5) * CELL_M - HALF_M), down(HALF_M - (Math.floor(i / WIDE) + 0.5) * CELL_M)].map(Math.floor);
    const data = tiles.get(`${Math.floor(px / TILE)}/${Math.floor(py / TILE)}`);
    if (!data) return NaN;
    const at = 4 * ((py % TILE) * TILE + (px % TILE));
    return data[at] * 256 + data[at + 1] + data[at + 2] / 256 - 32768;
  });
}
