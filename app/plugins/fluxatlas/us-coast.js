// Dated surveys of the US coast, for comparing two of them. NOAA keeps some 500 sets of small files, each set with an
// index that names its files and their places. us-coast.json, made by scripts/make_us_coast.py, says which sets are fit to
// compare and roughly where they are. This reads the indexes of the sets near a place, and picks the files there.
import { knownHost } from "./hosts.js";

const STORE = "https://noaa-nos-coastal-lidar-pds.s3.us-east-1.amazonaws.com/dem/";
const PER_DEGREE = 10; // squares, as in make_us_coast.py
const MAX_FILES = 40;
const INDEX_MS = 25_000; // the largest is 4 MB

export const usCoastSets = async () => (await fetch(new URL("./us-coast.json", import.meta.url))).json();

// The sets with files in the same tenth of a degree. It takes an index to know whether they reach the place itself.
export function setsAt(sets, [longitude, latitude]) {
  const wanted = Math.floor(longitude * PER_DEGREE) + 1800 + 3600 * (Math.floor(latitude * PER_DEGREE) + 900);
  return sets.filter(({ squares }) => {
    let square = 0;
    return squares.some((step) => (square += step) === wanted);
  });
}

// The files of an index that reach into an area: [west, south, east, north] in the index's own coordinates.
export function filesIn(index, [west, south, east, north]) {
  const [left, across, , top, , down] = index.match(/<GeoTransform>([^<]+)/)[1].split(",").map(Number);
  const entry = /<SourceFilename[^>]*>([^<]+)<\/SourceFilename>[\s\S]*?<DstRect xOff="([^"]+)" yOff="([^"]+)" xSize="([^"]+)" ySize="([^"]+)"/g;
  return [...index.matchAll(entry)].flatMap(([, name, ...numbers]) => {
    const [x, y, wide, high] = numbers.map(Number);
    const box = [left + x * across, top + (y + high) * down, left + (x + wide) * across, top + y * down];
    return box[0] < east && box[2] > west && box[1] < north && box[3] > south ? [{ name: name.replaceAll("&amp;", "&"), box }] : [];
  });
}

// Surveys with files at the place: { year, label, files, here }, where here are the files that hold the place itself.
// windowFor(epsg) and spotFor(epsg) give the area to read, and the place, in a file's coordinates.
export async function searchUsCoast(place, windowFor, spotFor, ground) {
  let sets;
  try { sets = setsAt(await usCoastSets(), place); } catch { return { asked: true, failed: true, sources: [] }; }
  const answers = await Promise.allSettled(sets.map(async ({ folder, title, year, indexes }) => {
    const parts = await Promise.all(indexes.map(async (name) => {
      const address = `${STORE}${folder}/${name}`;
      const epsg = Number(name.match(/EPSG-(\d+)/)[1]);
      const [area, spot] = [windowFor(epsg), spotFor(epsg)];
      if (!Array.isArray(area) || !spot) return [];
      const response = await fetch(address, { signal: AbortSignal.timeout(INDEX_MS), redirect: "error" });
      if (!response.ok) throw new Error(`NOAA answered with error ${response.status}`);
      return filesIn(await response.text(), area).map(({ name: file, box }) => ({ url: new URL(file, address).href,
        here: spot[0] >= box[0] && spot[0] <= box[2] && spot[1] >= box[1] && spot[1] <= box[3] }));
    }));
    // An index must not be able to send the browser somewhere else.
    const files = parts.flat().filter(({ url }) => knownHost(url));
    const here = files.filter((file) => file.here).map(({ url }) => url);
    if (!here.length || files.length > MAX_FILES) return [];
    return [{ year, label: `${year} · ${title} · ${ground}`, files: files.map(({ url }) => url), here, provider: "NOAA",
      credit: "NOAA Office for Coastal Management, public domain",
      height_reference: "NAVD88, or IGLD 85 on the Great Lakes" }];
  }));
  return { asked: sets.length > 0, failed: answers.some(({ status }) => status === "rejected"), sources: answers.flatMap(({ value }) => value ?? []) };
}
