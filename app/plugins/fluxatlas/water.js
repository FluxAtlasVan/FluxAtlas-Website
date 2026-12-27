// Recolours the EU's Global Surface Water change tiles so that they read well on a map.
// Their colours: green where water became more common between 1984-1999 and 2000-2021, red where it
// became less common, black where nothing changed, white where there is no water.
const TILES = "https://storage.googleapis.com/global-surface-water/tiles2021/change";
export const WATER_MAX_ZOOM = 13;
const SPREAD = [255, 95, 75];
const WITHDREW = [255, 208, 105];

async function pixels(z, x, y, signal) {
  const response = await fetch(`${TILES}/${z}/${x}/${y}.png`, { signal });
  if (response.status === 404) return null; // open sea has no tiles
  if (!response.ok) throw new Error(`Water map: error ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  return { canvas, context, image: context.getImageData(0, 0, bitmap.width, bitmap.height) };
}

// Positive where water spread, negative where it withdrew, from -1 to 1.
function change(data, i) {
  const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
  if (a < 128 || b > Math.min(r, g) + 60 || Math.min(r, g, b) > 90) return 0; // white, grey or see-through
  return Math.abs(g - r) < 40 ? 0 : (g - r) / 255;
}

// For map.addProtocol: addresses look like water://z/x/y
export async function waterTile({ url }, { signal }) {
  const [z, x, y] = url.slice("water://".length).split("/").map(Number);
  const tile = await pixels(z, x, y, signal);
  const out = new OffscreenCanvas(256, 256);
  const context = out.getContext("2d");
  if (tile) {
    const { data } = tile.image;
    for (let i = 0; i < data.length; i += 4) {
      const amount = change(data, i);
      const colour = amount > 0 ? SPREAD : WITHDREW;
      [data[i], data[i + 1], data[i + 2]] = colour;
      data[i + 3] = amount ? 110 + 145 * Math.abs(amount) : 0;
    }
    tile.context.putImageData(tile.image, 0, 0);
    if (z <= 7) { // from far away, rivers are thinner than a pixel, so give them a glow
      context.globalCompositeOperation = "lighter";
      for (const [size, times] of z <= 4 ? [[3, 3], [1.2, 3]] : [[1.2, 2]]) {
        context.filter = `blur(${size}px)`;
        for (let i = 0; i < times; i++) context.drawImage(tile.canvas, 0, 0);
      }
      context.filter = "none";
    }
    context.drawImage(tile.canvas, 0, 0);
  }
  return { data: await (await out.convertToBlob()).arrayBuffer() };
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
  for (let y = Math.floor((py - reach) / 256); y <= Math.floor((py + reach) / 256); y++) {
    for (let x = Math.floor((px - reach) / 256); x <= Math.floor((px + reach) / 256); x++) {
      tiles.set([x, y], pixels(WATER_MAX_ZOOM, x, y, signal));
    }
  }
  for (const [[x, y], promise] of tiles) {
    const tile = await promise;
    if (!tile) continue;
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      if (Math.hypot(x * 256 + i - px, y * 256 + j - py) > reach) continue;
      const amount = change(tile.image.data, (j * 256 + i) * 4);
      if (amount > 0) counts.spread++;
      if (amount < 0) counts.withdrew++;
    }
  }
  return counts;
}
