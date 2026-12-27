// Compares photos of the same ground, and opens the client's own drone photos. A worker, because it takes seconds.
// The page sends one of these, and gets the answer or { failed }:
//   { point, photos: [photo, photo] }         how far apart two agencies' aerial photos are, from photoShift()
//   { point, photos, edges, land }            the same for drone pictures, which cover less ground, from fitPhoto()
//   { open: file }                            a drone photo laid on the map: { day, corners, centre, picture, cell_m, within_m }
import { photoDetails } from "./photo-details.js";
import { fitPhoto } from "./photo-fit.js";
import { matchPatches, photoShift } from "./photo-match.js";
import { layOut, metresPerDegree } from "./photo-place.js";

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

const [ACROSS, CELL_M] = [300, 1]; // of the square in which drone pictures are compared
const HEAD = 512 * 1024; // bytes. What the drone writes is at the start of the file

// Opens a drone photo and lays it on the map from its own record.
async function openPhoto(file) {
  const details = photoDetails(new Uint8Array(await file.slice(0, HEAD).arrayBuffer()));
  const plan = layOut(details);
  if (plan.refused) return plan;
  const { columns, rows, source, corners, cell_m, within_m } = plan;
  const shrink = Math.min(1, 3000 / Math.max(details.width, details.height));
  const [w, h] = [details.width, details.height].map((side) => Math.round(side * shrink));
  const bitmap = await createImageBitmap(file, { resizeWidth: w, resizeHeight: h, resizeQuality: "medium", imageOrientation: "none" });
  const from = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
  from.drawImage(bitmap, 0, 0);
  bitmap.close();
  const pixels = new Uint32Array(from.getImageData(0, 0, w, h).data.buffer);
  const drawn = new Uint32Array(columns * rows);
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const at = source(column, row);
    if (at) drawn[row * columns + column] = pixels[Math.floor(at[1] * shrink) * w + Math.min(w - 1, Math.floor(at[0] * shrink))];
  }
  const canvas = new OffscreenCanvas(columns, rows);
  canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(drawn.buffer), columns, rows), 0, 0);
  const [[west, north], , [east, south]] = corners;
  return { day: details.day, corners, centre: [(west + east) / 2, (south + north) / 2], picture: await canvas.convertToBlob({ type: "image/webp", quality: 0.9 }), cell_m, within_m };
}

// The ground around a point in square cells, as brightness, north up. NaN where the photo does not reach.
async function square(photo, [lng, lat]) {
  const canvas = new OffscreenCanvas(ACROSS, ACROSS).getContext("2d", { willReadFrequently: true });
  canvas.imageSmoothingQuality = "high";
  if (photo.picture) {
    const [perLng, perLat] = metresPerDegree(lat);
    const spot = ([x, y]) => [((x - lng) * perLng) / CELL_M + ACROSS / 2, ((lat - y) * perLat) / CELL_M + ACROSS / 2];
    const [[left, top], [right, bottom]] = [spot(photo.corners[0]), spot(photo.corners[2])];
    canvas.drawImage(await createImageBitmap(photo.picture), left, top, right - left, bottom - top);
  } else {
    const zoom = Math.min(photo.maxzoom, 18);
    const count = 2 ** zoom;
    const [x, y] = [((lng + 180) / 360) * count, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * count];
    const wide = (2 * HALF_WORLD * Math.cos((lat * Math.PI) / 180)) / count / CELL_M; // cells a tile covers
    const reach = ACROSS / 2 / wide;
    const jobs = [];
    for (let row = Math.floor(y - reach); row <= y + reach; row++) for (let column = Math.floor(x - reach); column <= x + reach; column++) {
      jobs.push(fetch(tileAddress(photo, column, row, zoom), { signal: AbortSignal.timeout(30_000) })
        .then(async (answer) => answer.ok && canvas.drawImage(await createImageBitmap(await answer.blob()), ACROSS / 2 + (column - x) * wide, ACROSS / 2 + (row - y) * wide, wide, wide))
        .catch(() => {})); // beyond the edge of the photo
    }
    await Promise.all(jobs);
  }
  const { data } = canvas.getImageData(0, 0, ACROSS, ACROSS);
  // Drone pictures are black where nothing was flown.
  return Float64Array.from({ length: ACROSS ** 2 }, (_, i) => (data[4 * i + 3] < 250 || data[4 * i] + data[4 * i + 1] + data[4 * i + 2] < 12 ? NaN
    : (data[4 * i] + data[4 * i + 1] + data[4 * i + 2]) / 3));
}

async function compare({ point, photos, edges, land }) {
  if (edges) {
    const [ground, photo] = await Promise.all(photos.map((one) => square(one, point)));
    const [perLng, perLat] = metresPerDegree(point[1]);
    const cell = ([lng, lat]) => [((lng - point[0]) * perLng) / CELL_M + ACROSS / 2, ((point[1] - lat) * perLat) / CELL_M + ACROSS / 2];
    return fitPhoto(photo, ground, { size: ACROSS, cell_m: CELL_M, edges: edges.map((edge) => edge.map(cell)), land: cell(land) });
  }
  const around = tilesAround(point);
  const [a, b] = await Promise.all(photos.map((photo) => picture(photo, around)));
  if (!a || !b) return { failed: "a photo could not be loaded" };
  const size = { width: TILES * SIZE, height: TILES * SIZE, metres: around.metres };
  return photoShift(matchPatches(a, b, size), around.metres);
}

if (typeof WorkerGlobalScope !== "undefined") {
  self.onmessage = async ({ data }) => {
    try { self.postMessage(await (data.open ? openPhoto(data.open) : compare(data))); } catch (error) { self.postMessage({ failed: error.message }); }
  };
}
