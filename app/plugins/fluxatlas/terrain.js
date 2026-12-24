// Finds and reads terrain: public sources over the network, and GeoTIFF files the client chooses.
// Runs in the worker. Only the small window around the scan is downloaded.
//
// Every address used here must also be listed in the security policy in scripts/serve.mjs.
import "./geotiff/geotiff.js"; // defines globalThis.GeoTIFF
import { knownHost } from "./hosts.js";

const { fromBlob, fromCustomClient } = globalThis.GeoTIFF;
const MAX_CELLS = 25_000_000;
const ATTEMPTS = 4; // in a row without receiving anything
const STALLED_MS = 3000;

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
function steadyClient(url, stalledMs) {
  return {
    url,
    async request({ headers, signal } = {}) {
      const [, first, last] = headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
      const pieces = [];
      let total = "*";
      let failures = 0;
      for (;;) {
        const received = pieces.reduce((sum, { length }) => sum + length, 0);
        try {
          const range = await download(url, `bytes=${first + received}-${last}`, pieces, signal, stalledMs);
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
      const data = await new Blob(pieces).arrayBuffer();
      const answer = { "content-type": "image/tiff", "content-range": `bytes ${first}-${first + data.byteLength - 1}/${total}` };
      return { ok: true, status: 206, getHeader: (name) => answer[name.toLowerCase()] ?? "", getData: async () => data };
    },
  };
}

// The search area is widened to whole hundredths of a degree (about 1 km), so the catalogue
// does not learn the exact site. Reading the terrain itself does reveal it to within about 500 m.
function blurred([west, south, east, north]) {
  const down = (v) => Math.floor(v * 100) / 100;
  const up = (v) => Math.ceil(v * 100) / 100;
  return [down(west), down(south), up(east), up(north)].map((v) => v.toFixed(2)).join(",");
}

async function getJson(url, provider) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "error" });
  if (!response.ok) throw new Error(`${provider} answered with error ${response.status}`);
  return response.json();
}

async function searchCanada(bounds) {
  const url = "https://datacube.services.geo.ca/stac/api/search?limit=50" +
    `&collections=hrdem-lidar,hrdem-mosaic-1m&bbox=${blurred(bounds)}`;
  const { features } = await getJson(url, "Natural Resources Canada");
  return features.flatMap((item) => {
    const mosaic = item.collection !== "hrdem-lidar";
    const year = mosaic ? null : item.properties.datetime?.slice(0, 4) ?? null;
    const name = mosaic ? "Mosaic of surveys (mixed dates)" : item.id.replace(/[-_]/g, " ");
    return [["dsm", "surface with plants and buildings"], ["dtm", "bare ground"]]
      .filter(([kind]) => item.assets[kind])
      .map(([kind, meaning]) => ({
        provider: "Natural Resources Canada", year, label: `${year ?? "–"} · ${name} · ${meaning}`,
        url: item.assets[kind].href, height_reference: "CGVD2013",
      }));
  });
}

async function searchUnitedStates(bounds) {
  const url = "https://tnmaccess.nationalmap.gov/api/v1/products?max=50&prodFormats=GeoTIFF" +
    `&datasets=${encodeURIComponent("Digital Elevation Model (DEM) 1 meter")}&bbox=${blurred(bounds)}`;
  const { items } = await getJson(url, "USGS");
  return (items ?? []).map((item) => {
    // The catalogue gives a publication date. The survey year is usually only in the title.
    const year = item.title.match(/(?:19|20)\d\d/)?.[0] ?? null;
    return {
      provider: "USGS", year, label: `${year ?? "–"} · ${item.title} · bare ground`,
      url: item.downloadURL, height_reference: "NAVD88",
    };
  });
}

// Returns every source found, newest first, and the providers that could not be reached.
export async function searchTerrain(bounds) {
  const searches = [["Natural Resources Canada", searchCanada], ["USGS", searchUnitedStates]];
  const answers = await Promise.allSettled(searches.map(([, search]) => search(bounds)));
  return {
    // A catalogue must not be able to send the browser somewhere else.
    sources: answers.flatMap((a) => a.value ?? []).filter(({ url }) => knownHost(url))
      .sort((a, b) => (b.year ?? "0").localeCompare(a.year ?? "0")),
    failed: searches.filter((_, i) => answers[i].status === "rejected").map(([name]) => name),
  };
}

// Whether a terrain file has any heights in the tile around a point, from its index alone.
// position(epsg) gives the point in the file's coordinates, or null if it cannot.
export async function hasHeights(url, position, stalledMs = STALLED_MS) {
  const image = await (await fromCustomClient(steadyClient(url, stalledMs))).getImage();
  const keys = image.getGeoKeys() ?? {};
  const point = position(keys.ProjectedCSTypeGeoKey ?? 0);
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

// Reads the part of a GeoTIFF that findWindow(epsg) asks for: [west, south, east, north].
// source is a File or an address.
export async function readTerrain(source, findWindow, stalledMs = STALLED_MS) {
  const tiff = await (typeof source === "string"
    ? fromCustomClient(steadyClient(source, stalledMs)) : fromBlob(source));
  const image = await tiff.getImage();
  const keys = image.getGeoKeys() ?? {};
  const epsg = keys.ProjectedCSTypeGeoKey ?? keys.GeographicTypeGeoKey ?? 0;
  const area = findWindow(epsg);
  if (area.refused) return area;
  const refuse = (refused) => ({ refused });

  const [stepX, stepY] = image.getResolution();
  if (!(stepX > 0) || Math.abs(stepX + stepY) > 1e-6 * stepX) {
    return refuse("The terrain file must have square cells with north at the top.");
  }
  let [west, north] = image.getOrigin();
  if (keys.GTRasterTypeGeoKey === 2) { // positions refer to cell centres, not corners
    west -= stepX / 2;
    north += stepX / 2;
  }
  const left = Math.max(0, Math.floor((area[0] - west) / stepX));
  const top = Math.max(0, Math.floor((north - area[3]) / stepX));
  const right = Math.min(image.getWidth(), Math.ceil((area[2] - west) / stepX));
  const bottom = Math.min(image.getHeight(), Math.ceil((north - area[1]) / stepX));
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
    west: west + left * stepX, north: north - top * stepX,
    vertical: keys.VerticalCitationGeoKey ?? null,
  };
}
