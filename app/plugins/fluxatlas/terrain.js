// Finds and reads terrain: public sources over the network, and GeoTIFF files the client chooses.
// Runs in the worker. Only the small window around the scan is downloaded.
//
// providers.js says where public terrain comes from. This file reads it.
import "./geotiff/geotiff.js"; // defines globalThis.GeoTIFF
import { addressFor } from "./providers.js";

const { fromArrayBuffer, fromBlob, fromCustomClient } = globalThis.GeoTIFF;
const MAX_CELLS = 25_000_000;
const ATTEMPTS = 4; // in a row without receiving anything
const STALLED_MS = 3000;

// A browser makes six downloads from one server at a time and holds back the rest. Waiting there would look like a download
// that has stalled, so they wait here instead.
const AT_ONCE = 6;
const waiting = [];
let running = 0;
async function inTurn(work) {
  if (running === AT_ONCE) await new Promise((go) => { waiting.push(go); });
  else running++;
  try { return await work(); } finally {
    const next = waiting.shift(); // takes over this place
    if (next) next();
    else running--;
  }
}

// Adds to pieces until the answer is complete. Gives up when nothing arrives for stalledMs.
async function download(url, range, pieces, signal, stalledMs) {
  const stop = new AbortController();
  const cancel = () => stop.abort(signal.reason);
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel);
  let timer;
  const waitAgain = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(new Error("the download stopped partway")), stalledMs);
  };
  try {
    waitAgain();
    const response = await fetch(url, { headers: { Range: range }, signal: stop.signal, redirect: "error" });
    if (response.status !== 206) {
      stop.abort(); // never download a whole survey: they are tens of gigabytes
      throw Object.assign(new Error(response.ok ? "it sent the whole file" : `error ${response.status}`),
        { final: response.status < 500 });
    }
    const reader = response.body.getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      pieces.push(part.value);
      waitAgain();
    }
    return response.headers.get("Content-Range") ?? "";
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

// Reads parts of a file for geotiff.js. The Canadian server sometimes stops partway through an
// answer and never finishes, so a download that goes quiet is continued with a new request.
function steadyReader(url, stalledMs) {
  return async (first, last, signal) => {
    const pieces = [];
    let total = "*";
    let failures = 0;
    for (;;) {
      const received = pieces.reduce((sum, { length }) => sum + length, 0);
      try {
        const range = await inTurn(() => download(url, `bytes=${first + received}-${last}`, pieces, signal, stalledMs));
        total = range.split("/")[1] ?? "*";
        break;
      } catch (problem) {
        if (signal?.aborted) throw problem;
        const progress = pieces.reduce((sum, { length }) => sum + length, 0) > received;
        failures = progress ? 0 : failures + 1;
        if (problem.final || failures === ATTEMPTS) {
          throw new Error(`The terrain provider did not send the area (${problem.message}). Try again later.`);
        }
      }
    }
    return { data: await new Blob(pieces).arrayBuffer(), total };
  };
}

// geotiff.js asks for the place of every block of heights in a request of its own, and some NOAA files have a block for
// every row. So small parts are taken from pieces of 64 kB that are kept. (Its own way of reading ahead loses the reason
// when a download fails.)
const PIECE = 65_536;
function steadyClient(url, stalledMs) {
  const read = steadyReader(url, stalledMs);
  const pieces = new Map();
  const piece = (i) => {
    if (!pieces.has(i)) pieces.set(i, read(i * PIECE, (i + 1) * PIECE - 1));
    return pieces.get(i);
  };
  async function readAhead(first, last) {
    const found = [];
    for (let i = Math.floor(first / PIECE); i * PIECE <= last; i++) {
      found.push(await piece(i));
      if ((i + 1) * PIECE >= Number(found[0].total)) break; // the end of the file
    }
    const start = first % PIECE;
    return { data: await new Blob(found.map(({ data }) => data)).slice(start, start + last - first + 1).arrayBuffer(), total: found[0].total };
  }
  return {
    url,
    async request({ headers, signal } = {}) {
      const [, first, last] = headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
      const { data, total } = await (last - first < PIECE ? readAhead(first, last) : read(first, last, signal));
      const answer = { "content-type": "image/tiff", "content-range": `bytes ${first}-${first + data.byteLength - 1}/${total}` };
      return { ok: true, status: 206, getHeader: (name) => answer[name.toLowerCase()] ?? "", getData: async () => data };
    },
  };
}

const openAt = (url, stalledMs) => fromCustomClient(steadyClient(url, stalledMs));

// Whether a terrain file has any heights in the tile around a point, from its index alone.
// position(epsg) gives the point in the file's coordinates, or null if it cannot.
export async function hasHeights(url, position, stalledMs = STALLED_MS) {
  const image = await (await openAt(url, stalledMs)).getImage();
  const keys = image.getGeoKeys() ?? {};
  const point = position(keys.ProjectedCSTypeGeoKey ?? keys.GeographicTypeGeoKey ?? 0);
  if (!point) return false;
  const [west, north] = image.getOrigin();
  const [step] = image.getResolution();
  const [column, row] = [Math.floor((point[0] - west) / step), Math.floor((north - point[1]) / step)];
  if (column < 0 || row < 0 || column >= image.getWidth() || row >= image.getHeight()) return false;
  const [width, height] = [image.getTileWidth(), image.getTileHeight()];
  const tile = Math.floor(row / height) * Math.ceil(image.getWidth() / width) + Math.floor(column / width);
  const size = Number(await image.fileDirectory.loadValueIndexed(image.isTiled ? "TileByteCounts" : "StripByteCounts", tile));
  // An empty tile is left out, or is one repeated value, which packs to about a thousandth of its size.
  return size > (width * height * image.getBytesPerPixel()) / 100;
}

// Asks a map service to cut out a small GeoTIFF. Unlike a file, its answer comes whole.
async function cutOut(address, stalledMs) {
  const stop = new AbortController();
  const pieces = [];
  let size = 0;
  // A service may think for a while before it starts to answer.
  let timer = setTimeout(() => stop.abort(new Error("it took too long")), 20 * stalledMs);
  try {
    const response = await fetch(address, { signal: stop.signal, redirect: "error" });
    if (response.status === 429) throw new Error("it is limiting requests");
    if (!response.ok) throw new Error(`error ${response.status}`);
    const reader = response.body.getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      size += part.value.length;
      if (size > 8 * MAX_CELLS) throw new Error("it sent too much");
      pieces.push(part.value);
      clearTimeout(timer);
      timer = setTimeout(() => stop.abort(new Error("the download stopped partway")), 5 * stalledMs);
    }
  } catch (problem) {
    stop.abort();
    throw new Error(`The terrain provider did not send the area (${problem.message}). Try again later.`);
  } finally {
    clearTimeout(timer);
  }
  const bytes = new Uint8Array(await new Blob(pieces).arrayBuffer());
  // Some services put a description in front of the picture, in one answer. A TIFF starts with II*0.
  const start = bytes.subarray(0, 20_000).findIndex((_, i) => bytes[i] === 0x49 && bytes[i + 1] === 0x49 && bytes[i + 2] === 42 && bytes[i + 3] === 0);
  if (start < 0) return null; // services explain problems as text, usually that nothing is there
  return fromArrayBuffer(bytes.buffer.slice(start));
}

// Reads the part of a GeoTIFF that findWindow(epsg) asks for: [west, south, east, north].
// source is a File, or { url } for a file on a server, or { url, grid } for a map service (see providers.js).
export async function readTerrain(source, findWindow, stalledMs = STALLED_MS) {
  let tiff;
  if (source.grid) {
    const area = findWindow(source.grid.epsg);
    if (area.refused) return area;
    const { address, cells, tooWide } = addressFor(source, area);
    if (cells > MAX_CELLS || tooWide) return { refused: "The scan covers too large an area for this terrain." };
    tiff = await cutOut(address, stalledMs);
    if (!tiff) return { refused: "This terrain has nothing where the scan is." };
  } else {
    tiff = await (source.url ? openAt(source.url, stalledMs) : fromBlob(source));
  }
  const image = await tiff.getImage();
  const keys = image.getGeoKeys() ?? {};
  const named = keys.ProjectedCSTypeGeoKey ?? keys.GeographicTypeGeoKey ?? 0;
  // A service was asked for one system by number. If it names another, the heights would land in the wrong place.
  if (source.grid && named !== source.grid.epsg && named !== 0 && named !== 32767) {
    return { refused: `The terrain provider answered in another coordinate system (EPSG:${named}).` };
  }
  const epsg = source.grid?.epsg ?? named;
  const area = findWindow(epsg);
  if (area.refused) return area;
  const refuse = (refused) => ({ refused });

  const [stepX, down] = image.getResolution();
  const stepY = -down;
  // Some Scottish files have cells of 1.000002 by 0.999993 m, from rounding. That is harmless while it adds up to
  // less than a tenth of a cell across the whole file.
  if (!(stepX > 0) || Math.abs(stepX - stepY) * Math.max(image.getWidth(), image.getHeight()) > 0.1 * stepX) {
    return refuse("The terrain file must have square cells with north at the top.");
  }
  let [west, north] = image.getOrigin();
  if (keys.GTRasterTypeGeoKey === 2) { // positions refer to cell centres, not corners
    west -= stepX / 2;
    north += stepY / 2;
  }
  const left = Math.max(0, Math.floor((area[0] - west) / stepX));
  const top = Math.max(0, Math.floor((north - area[3]) / stepY));
  const right = Math.min(image.getWidth(), Math.ceil((area[2] - west) / stepX));
  const bottom = Math.min(image.getHeight(), Math.ceil((north - area[1]) / stepY));
  if (right - left < 2 || bottom - top < 2) return refuse("This terrain does not cover the scan.");
  if ((right - left) * (bottom - top) > MAX_CELLS) return refuse("The scan covers too large an area for this terrain.");

  const [band] = await image.readRasters({ window: [left, top, right, bottom], samples: [0] });
  const heights = Float32Array.from(band);
  const missing = image.getGDALNoData();
  if (missing !== null) {
    const value = Math.fround(missing);
    for (let i = 0; i < heights.length; i++) if (heights[i] === value) heights[i] = NaN;
  }
  return {
    heights, rows: bottom - top, columns: right - left, cell: stepX, epsg,
    west: west + left * stepX, north: north - top * stepY,
    vertical: keys.VerticalCitationGeoKey ?? null,
  };
}
