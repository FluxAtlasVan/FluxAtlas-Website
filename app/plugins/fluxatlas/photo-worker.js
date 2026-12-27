// Compares photos of the same ground, and opens the client's own drone photos. A worker, because it takes seconds.
// The page sends one of these, and gets the answer or { failed }:
//   { point, photos: [photo, photo] }         how far apart two agencies' aerial photos are, from photoShift()
//   { point, photos, edges, land }            the same for drone pictures, which cover less ground, from fitPhoto()
//   { open: file }                            a drone photo laid on the map: { day, corners, centre, picture, cell_m, within_m, placed }
//     It is lined up with a recent public picture of the place if there is one. placed: { on } or { not }, the names or why not.
//     Until then { doing } says what is being done.
import { photoDetails } from "./photo-details.js";
import { fitPhoto, placePhoto } from "./photo-fit.js";
import { heightsAround, shapeOf } from "./photo-ground.js";
import { matchPatches, photoShift } from "./photo-match.js";
import { layOut, metresPerDegree, moveAbout } from "./photo-place.js";
import { ACROSS as SMALL, findWater } from "./photo-water.js";
import { recentAt } from "./photos.js";
import { sharedAt } from "./shared-pictures.js";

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

const SHARED = 2; // shared pictures to try, newest first. Each takes about 10 seconds

// A picture halved until it is less than twice as wide or high as asked. Draw the result at the size you need.
// Told to shrink a picture to less than half, browsers skip pixels instead of averaging them: Firefox always, Chrome and Safari
// depending on how it is asked. What is left is mostly noise, and photos then do not match. Halving averages in all of them.
export function halved(image, wide, high) {
  let from = image;
  while (from.width >= 2 * wide && from.height >= 2 * high && from.width > 1 && from.height > 1) {
    const half = new OffscreenCanvas(Math.ceil(from.width / 2), Math.ceil(from.height / 2));
    half.getContext("2d").drawImage(from, 0, 0, half.width, half.height);
    from = half;
  }
  return from;
}

// A photo made smaller, as { pixels, w, h, shrink }.
async function reduced(file, { width, height }, most) {
  const shrink = Math.min(1, most / Math.max(width, height));
  const [w, h] = [width, height].map((side) => Math.round(side * shrink));
  const bitmap = await createImageBitmap(file, { imageOrientation: "none" });
  const canvas = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
  canvas.drawImage(halved(bitmap, w, h), 0, 0, w, h);
  bitmap.close();
  return { pixels: canvas.getImageData(0, 0, w, h).data, w, h, shrink };
}
// Which pixel of a reduced photo holds a place of the whole one.
const pixelAt = ({ w, h, shrink }, [x, y]) => Math.min(h - 1, Math.floor(y * shrink)) * w + Math.min(w - 1, Math.floor(x * shrink));

// The photo as it is drawn on the map.
async function drawn({ columns, rows, source, corners, cell_m, within_m }, photo) {
  const from = new Uint32Array(photo.pixels.buffer);
  const to = new Uint32Array(columns * rows);
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const at = source(column, row);
    if (at) to[row * columns + column] = from[pixelAt(photo, at)];
  }
  const canvas = new OffscreenCanvas(columns, rows);
  canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(to.buffer), columns, rows), 0, 0);
  const [[west, north], , [east, south]] = corners;
  return { corners, centre: [(west + east) / 2, (south + north) / 2], picture: await canvas.convertToBlob({ type: "image/webp", quality: 0.9 }), cell_m, within_m };
}

// Which cells of the square around a place show water. small: the photo at the size that findWater was made for. The place is in
// metres [east, north] of the camera.
function waterCells({ columns, rows, source, cell_m, west, north }, small, [e, n]) {
  const wet = findWater(small.pixels, small.w, small.h);
  return Uint8Array.from({ length: ACROSS ** 2 }, (_, i) => {
    const column = (e + ((i % ACROSS) + 0.5 - ACROSS / 2) * CELL_M - west) / cell_m - 0.5;
    const row = (north - n + (Math.floor(i / ACROSS) + 0.5 - ACROSS / 2) * CELL_M) / cell_m - 0.5;
    const at = column >= 0 && row >= 0 && column < columns && row < rows && source(column, row);
    return at ? wet[pixelAt(small, at)] : 0;
  });
}

// The ways to lay a photo down before comparing it, best first: [{ details, shape }]. The drone writes its height above the place where
// it took off, which can be far above or below the ground in the photo. It also writes its height above sea level. With lidar that
// gives the height above the ground itself. Sea level can be out by tens of metres in some drones, so the first height is tried too.
export function waysToLay(details, heights, middle) {
  const shape = heights && shapeOf(heights, middle);
  if (!shape) return [{ details }];
  const above = details.altitude - shape.middle; // NaN when the drone did not write it
  const ways = [{ details, shape: shape.ground }];
  if (above > 5 && above < 3 * details.above) ways.unshift({ details: { ...details, above }, shape: shape.ground });
  return Math.abs(above / details.above - 1) < 0.03 ? ways.slice(0, 1) : ways;
}

// Finds where a photo belongs on a recent public picture of the same ground: { found, on, way } or { not }.
async function onOthers(centre, ways, tell) {
  const recent = recentAt(centre);
  let not = "nobody we ask shares a recent picture of this place";
  const attempt = async (picture) => {
    tell(`comparing it with ${picture.label}`);
    const ground = await square(picture, centre);
    for (const way of ways) {
      const found = placePhoto(way.mine, ground, { size: ACROSS, cell_m: CELL_M, water: way.water });
      if (!found.refused) return { found, on: picture.label, way };
      not = found.refused;
    }
  };
  // The agency's first, because it is placed more carefully.
  const placed = recent && await attempt(recent);
  if (placed) return placed;
  let shared = [];
  try { shared = await sharedAt(centre, AbortSignal.timeout(20_000)); } catch { /* the photo stays where it is */ }
  for (const picture of shared.slice(0, SHARED)) {
    const placed = await attempt(picture);
    if (placed) return placed;
  }
  return { not };
}

// Opens a drone photo and lays it on the map from its own record, or better, where it fits on another picture.
async function openPhoto(file, tell) {
  const details = photoDetails(new Uint8Array(await file.slice(0, HEAD).arrayBuffer()));
  const plan = layOut(details);
  if (plan.refused) return plan;
  const photo = await reduced(file, details, 3000);
  const laid = { day: details.day, ...await drawn(plan, photo) };
  const { centre } = laid;
  const [perLng, perLat] = metresPerDegree(centre[1]);
  const middle = [(centre[0] - details.lng) * perLng, (centre[1] - details.lat) * perLat]; // from the camera
  tell("looking for ground heights");
  const small = await reduced(file, details, SMALL);
  const ways = [];
  for (const way of waysToLay(details, await heightsAround([details.lng, details.lat]), middle)) {
    const plan = layOut(way.details, way);
    if (!plan.refused) ways.push({ ...way, mine: await square(await drawn(plan, photo), centre), water: waterCells(plan, small, middle) });
  }
  const { found, on, way, not } = await onOthers(centre, ways, tell);
  if (!found) return { ...laid, placed: { not } };
  const { turn, east, north, apart } = found;
  const better = layOut(way.details, { ...way, move: moveAbout(middle, found) });
  return { ...laid, ...await drawn(better, photo), within_m: Math.max(1, apart), placed: { on, terrain: Boolean(way.shape), water: way.water.includes(1), turn, east, north } };
}

// The ground around a point in square cells, as brightness, north up. NaN where the photo does not reach.
async function square(photo, [lng, lat]) {
  const canvas = new OffscreenCanvas(ACROSS, ACROSS).getContext("2d", { willReadFrequently: true });
  const draw = (image, left, top, wide, high) => canvas.drawImage(halved(image, wide, high), left, top, wide, high);
  if (photo.picture) {
    const [perLng, perLat] = metresPerDegree(lat);
    const spot = ([x, y]) => [((x - lng) * perLng) / CELL_M + ACROSS / 2, ((lat - y) * perLat) / CELL_M + ACROSS / 2];
    const [[left, top], [right, bottom]] = [spot(photo.corners[0]), spot(photo.corners[2])];
    draw(await createImageBitmap(photo.picture), left, top, right - left, bottom - top);
  } else {
    const zoom = Math.min(photo.maxzoom, 18);
    const count = 2 ** zoom;
    const [x, y] = [((lng + 180) / 360) * count, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * count];
    const wide = (2 * HALF_WORLD * Math.cos((lat * Math.PI) / 180)) / count / CELL_M; // cells a tile covers
    const reach = ACROSS / 2 / wide;
    const [first, top] = [Math.floor(x - reach), Math.floor(y - reach)];
    const [columns, rows] = [Math.floor(x + reach) - first + 1, Math.floor(y + reach) - top + 1];
    const tiles = await Promise.all(Array.from({ length: columns * rows }, async (_, i) => {
      try {
        const answer = await fetch(tileAddress(photo, first + (i % columns), top + Math.floor(i / columns), zoom), { signal: AbortSignal.timeout(30_000) });
        return answer.ok && await createImageBitmap(await answer.blob());
      } catch { return null; } // beyond the edge of the photo
    }));
    // Joined at whole pixels first. Drawn one by one at their final size, they leave see-through seams in Firefox.
    const side = Math.max(1, ...tiles.map((tile) => tile?.width || 0));
    const joined = new OffscreenCanvas(columns * side, rows * side);
    const whole = joined.getContext("2d");
    tiles.forEach((tile, i) => tile && whole.drawImage(tile, (i % columns) * side, Math.floor(i / columns) * side, side, side));
    draw(joined, ACROSS / 2 + (first - x) * wide, ACROSS / 2 + (top - y) * wide, columns * wide, rows * wide);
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
    try { self.postMessage(await (data.open ? openPhoto(data.open, (doing) => self.postMessage({ doing })) : compare(data))); } catch (error) { self.postMessage({ failed: error.message }); }
  };
}
