// Recolours the EU's Global Surface Water change tiles so that they read well on a map.
// Their colours: green where water became more common between 1984-1999 and 2000-2021, red where it
// became less common, black where nothing changed, white where there is no water.
import { SIZE, asPicture, cellPixels, crop, emptyPicture, gather, keeper, marginFor, pixels, smooth } from "./smooth.js";

const TILES = "https://storage.googleapis.com/global-surface-water/tiles2021/change";
export const WATER_MAX_ZOOM = 13;
const SPREAD = [255, 95, 75];
const WITHDREW = [255, 208, 105];

const kept = keeper(80);
// The colours of a tile as the EU made it, or null where there is none: the open sea.
const original = (z, x, y) => kept(`${z}/${x}/${y}`, async () => {
  const response = await fetch(`${TILES}/${z}/${x}/${y}.png`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Water map: error ${response.status}`);
  return pixels(await response.blob());
});

// Positive where water spread, negative where it withdrew, from -1 to 1.
function change(data, i) {
  const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
  if (a < 128 || b > Math.min(r, g) + 60 || Math.min(r, g, b) > 90) return 0; // white, grey or see-through
  return Math.abs(g - r) < 40 ? 0 : (g - r) / 255;
}

// From far away rivers are thinner than a pixel, so they are drawn wider and stronger, less and less until zoom 8.
const GLOW = [[4, 6], [4, 6], [4, 6], [3.6, 6], [3.2, 5], [2.8, 4], [2.4, 3], [2, 2]]; // width in pixels, and strength
export function drawnAs(z, y) {
  if (GLOW[z]) return { width: GLOW[z][0], strength: GLOW[z][1] };
  // Up close a 30 m square is more than one pixel, and more so away from the equator. Smoothing over a little more than a
  // square hides the steps along a shore that runs at an angle.
  const latitude = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y + 1) / 2 ** z))) * 180) / Math.PI;
  return { width: Math.max(1.5, 1.4 * cellPixels(30, z, latitude)), strength: 1 };
}

// For map.addProtocol: addresses look like water://z/x/y
export async function waterTile({ url }) {
  const [z, x, y] = url.slice("water://".length).split("/").map(Number);
  const { width, strength } = drawnAs(z, y);
  const margin = marginFor(width);
  const side = SIZE + 2 * margin;
  const [spread, withdrew] = [new Float32Array(side * side), new Float32Array(side * side)];
  let any = false;
  await gather({ z, x, y, last: WATER_MAX_ZOOM, margin }, original, (i, data, at) => {
    const amount = change(data, at);
    if (!amount) return;
    any = true;
    (amount > 0 ? spread : withdrew)[i] = 0.43 + 0.57 * Math.abs(amount);
  });
  if (!any) return { data: await emptyPicture() };
  const [more, less] = [spread, withdrew].map((field) => crop(smooth(field, side, width), side));
  const out = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let i = 0; i < more.length; i++) {
    const both = more[i] + less[i];
    if (both < 0.002) continue;
    for (let k = 0; k < 3; k++) out[4 * i + k] = (SPREAD[k] * more[i] + WITHDREW[k] * less[i]) / both;
    out[4 * i + 3] = 255 * Math.min(1, both * strength);
  }
  return { data: await asPicture(out) };
}

// Looks at the real pixels within about 500 m: how many show change, and which way.
export async function waterNear(longitude, latitude, signal) {
  const n = 2 ** WATER_MAX_ZOOM * 256;
  const px = ((longitude + 180) / 360) * n;
  const lat = (latitude * Math.PI) / 180;
  const py = ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n;
  const reach = Math.ceil(500 / ((40_075_017 * Math.cos(lat)) / n));
  const counts = { spread: 0, withdrew: 0 };
  const tiles = new Map();
  const late = new Promise((_, reject) => { signal?.addEventListener("abort", () => reject(signal.reason)); });
  for (let y = Math.floor((py - reach) / 256); y <= Math.floor((py + reach) / 256); y++) {
    for (let x = Math.floor((px - reach) / 256); x <= Math.floor((px + reach) / 256); x++) {
      tiles.set([x, y], original(WATER_MAX_ZOOM, x, y));
    }
  }
  for (const [[x, y], promise] of tiles) {
    const tile = await Promise.race([promise, late]);
    if (!tile) continue;
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      if (Math.hypot(x * 256 + i - px, y * 256 + j - py) > reach) continue;
      const amount = change(tile, (j * 256 + i) * 4);
      if (amount > 0) counts.spread++;
      if (amount < 0) counts.withdrew++;
    }
  }
  return counts;
}
