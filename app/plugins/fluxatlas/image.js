// Reads a picture the client bought or flew, from a GeoTIFF on their computer, for showing on the map.
// Runs in the worker. A satellite file can be gigabytes, so only as many pixels as the screen needs are read.
import "./geotiff/geotiff.js"; // defines globalThis.GeoTIFF

const { fromBlob } = globalThis.GeoTIFF;
const MOST = 2400; // pixels along the longer side
const [PALETTE, YCBCR] = [3, 6]; // ways to store colour that need converting
const refuse = (refused) => ({ refused });

// The value below which this share of the known pixels lies, from a sample of them.
function percentile(band, known, share) {
  const step = Math.max(1, Math.floor(band.length / 200_000));
  const sample = [];
  for (let i = 0; i < band.length; i += step) if (known[i]) sample.push(band[i]);
  return sample.sort((a, b) => a - b)[Math.floor(share * (sample.length - 1))] ?? 0;
}

// Three bands of any kind of number, as RGBA pixels. Satellite pictures hold brightness in 11 to 16 bits, which
// looks black unless it is stretched. Ordinary 8-bit pictures are left alone.
export function toPixels(bands, known) {
  const pixels = new Uint8ClampedArray(4 * known.length);
  bands.forEach((band, b) => {
    const plain = band instanceof Uint8Array || band instanceof Uint8ClampedArray;
    const [low, high] = plain ? [0, 255] : [percentile(band, known, 0.02), percentile(band, known, 0.98)];
    const scale = 255 / (high - low || 1);
    for (let i = 0; i < band.length; i++) pixels[4 * i + b] = (band[i] - low) * scale;
  });
  for (let i = 0; i < known.length; i++) pixels[4 * i + 3] = known[i] ? 255 : 0;
  return pixels;
}

// findWindow(epsg) gives the wanted area in the file's own coordinates, [west, south, east, north], or null for all.
// swap exchanges red and blue: satellite files often start with blue, and do not say so.
export async function readImage(file, findWindow, swap = false) {
  const tiff = await fromBlob(file);
  const full = await tiff.getImage();
  const keys = full.getGeoKeys() ?? {};
  const epsg = keys.ProjectedCSTypeGeoKey ?? keys.GeographicTypeGeoKey ?? 0;
  let origin, step;
  try { [origin, step] = [full.getOrigin(), full.getResolution()]; } catch { /* it has no position */ }
  if (!origin || !epsg || epsg === 32767) {
    return refuse("This picture does not say where it is. Ask for an orthorectified GeoTIFF with an EPSG code.");
  }
  if (!(step[0] > 0 && step[1] < 0)) return refuse("The picture must have north at the top. Ask for an orthorectified GeoTIFF.");
  if (keys.GTRasterTypeGeoKey === 2) origin = [origin[0] - step[0] / 2, origin[1] - step[1] / 2]; // cell middles, not corners
  const [width, height] = [full.getWidth(), full.getHeight()];
  const all = [origin[0], origin[1] + height * step[1], origin[0] + width * step[0], origin[1]];
  const asked = findWindow(epsg);
  if (asked?.refused) return asked;
  const area = asked ? [Math.max(asked[0], all[0]), Math.max(asked[1], all[1]), Math.min(asked[2], all[2]), Math.min(asked[3], all[3])] : all;
  if (area[0] >= area[2] || area[1] >= area[3]) return refuse("The picture does not reach this part of the map.");

  // Files often hold smaller copies of themselves. Use the smallest that is still sharp enough.
  const needed = Math.max((area[2] - area[0]) / step[0], (area[3] - area[1]) / -step[1]) / MOST; // pixels per screen pixel
  let image = full;
  for (let i = 1; i < await tiff.getImageCount(); i++) {
    const copy = await tiff.getImage(i);
    const smaller = width / copy.getWidth();
    const isMask = copy.getSamplesPerPixel() !== full.getSamplesPerPixel();
    if (!isMask && smaller <= Math.max(needed, 1) && copy.getWidth() < image.getWidth()
      && Math.abs(smaller - height / copy.getHeight()) < 0.05 * smaller) image = copy;
  }
  const [across, down] = [(all[2] - all[0]) / image.getWidth(), (all[3] - all[1]) / image.getHeight()];
  const left = Math.max(0, Math.floor((area[0] - all[0]) / across));
  const top = Math.max(0, Math.floor((all[3] - area[3]) / down));
  const right = Math.min(image.getWidth(), Math.ceil((area[2] - all[0]) / across));
  const bottom = Math.min(image.getHeight(), Math.ceil((all[3] - area[1]) / down));
  const shrink = Math.min(1, MOST / Math.max(right - left, bottom - top));
  const [columns, rows] = [right - left, bottom - top].map((size) => Math.max(1, Math.round(size * shrink)));
  const place = { window: [left, top, right, bottom], width: columns, height: rows };

  const count = full.getSamplesPerPixel();
  const photometric = full.fileDirectory.getValue?.("PhotometricInterpretation") ?? full.fileDirectory.PhotometricInterpretation;
  let bands;
  if (photometric === YCBCR || photometric === PALETTE) {
    bands = [...await image.readRGB(place)];
  } else {
    const wanted = count >= 3 ? [0, 1, 2] : [0];
    const read = [...await image.readRasters({ ...place, samples: wanted })];
    bands = count >= 3 ? read : [read[0], read[0], read[0]];
  }
  const extra = full.fileDirectory.getValue?.("ExtraSamples") ?? full.fileDirectory.ExtraSamples;
  const missing = full.getGDALNoData();
  const known = new Uint8Array(rows * columns);
  if ((count === 2 || count === 4) && [1, 2].includes(extra?.[0])) { // the last band says which pixels are real
    const [alpha] = await image.readRasters({ ...place, samples: [count - 1] });
    for (let i = 0; i < known.length; i++) known[i] = alpha[i] > 0;
  } else {
    // Otherwise the space around a slanted picture is filled with one value, usually 0.
    for (let i = 0; i < known.length; i++) known[i] = bands.some((band) => band[i] !== (missing ?? 0) && !Number.isNaN(band[i]));
  }
  if (!known.includes(1)) return refuse("The picture is empty here.");
  return {
    pixels: toPixels(swap ? bands.toReversed() : bands, known), rows, columns, epsg, sharpest: Math.abs(step[0]),
    west: all[0] + left * across, north: all[3] - top * down,
    across: ((right - left) * across) / columns, down: ((bottom - top) * down) / rows,
  };
}
