// Loads two aerial photos of the same ground and says how far apart they are. A worker, because it takes 5 to 10 seconds.
// The page sends { point, photos: [photo, photo] } and gets the result of photoShift(), or { failed }.
import { matchPatches, photoShift } from "./photo-match.js";

const ZOOM = 17; // about 0.8 m a pixel in southern Canada. Closer in, most old photos have nothing more to show
const TILES = 6; // across, so 900 m to 1.2 km of ground
const SIZE = 256;
const HALF_WORLD = 20037508.342789244; // metres, in web map coordinates

export function tileAddress({ address, scheme }, x, y, zoom = ZOOM) {
  const count = 2 ** zoom;
  const across = (2 * HALF_WORLD) / count;
  const west = x * across - HALF_WORLD;
  const north = HALF_WORLD - y * across;
  return address.replace("{z}", zoom).replace("{x}", x).replace("{y}", scheme === "tms" ? count - 1 - y : y)
    .replace("{bbox-epsg-3857}", [west, north - across, west + across, north].join(","));
}

// The tiles around a point, and how many metres of ground a pixel covers there.
export function tilesAround([lng, lat], zoom = ZOOM) {
  const count = 2 ** zoom;
  const rad = (lat * Math.PI) / 180;
  const left = Math.round(((lng + 180) / 360) * count - TILES / 2);
  const top = Math.round(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * count - TILES / 2);
  return { left, top, metres: (2 * HALF_WORLD * Math.cos(rad)) / count / SIZE };
}

// Brightness of the ground around a point, from 0 to 255. Tiles that do not come stay black, which counts as blank.
async function picture(photo, { left, top }) {
  const across = TILES * SIZE;
  const canvas = new OffscreenCanvas(across, across);
  const draw = canvas.getContext("2d", { willReadFrequently: true });
  let came = 0;
  await Promise.all(Array.from({ length: TILES ** 2 }, async (_, i) => {
    const [column, row] = [i % TILES, Math.floor(i / TILES)];
    try {
      const answer = await fetch(tileAddress(photo, left + column, top + row), { signal: AbortSignal.timeout(30_000) });
      if (!answer.ok) return;
      draw.drawImage(await createImageBitmap(await answer.blob()), column * SIZE, row * SIZE, SIZE, SIZE);
      came++;
    } catch { /* beyond the edge of the photo, or the agency did not answer */ }
  }));
  if (!came) return null;
  const { data } = draw.getImageData(0, 0, across, across);
  return Float32Array.from({ length: across ** 2 }, (_, i) => 0.299 * data[4 * i] + 0.587 * data[4 * i + 1] + 0.114 * data[4 * i + 2]);
}

if (typeof WorkerGlobalScope !== "undefined") {
  self.onmessage = async ({ data: { point, photos } }) => {
    try {
      const around = tilesAround(point);
      const [a, b] = await Promise.all(photos.map((photo) => picture(photo, around)));
      if (!a || !b) return self.postMessage({ failed: "a photo could not be loaded" });
      const size = { width: TILES * SIZE, height: TILES * SIZE, metres: around.metres };
      self.postMessage(photoShift(matchPatches(a, b, size), around.metres));
    } catch (error) {
      self.postMessage({ failed: error.message });
    }
  };
}
