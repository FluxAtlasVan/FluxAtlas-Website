// Finds the USGS's 1 m ground heights without its catalogue, which often takes 20 seconds or fails. us-lidar.txt, made by
// scripts/make_us_lidar.py, says which 10 km squares each project covers. The name of the file follows from that.
import { transverseMercator } from "./mercator.js";

const PROJECTS = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/";
const SQUARE_M = 10_000;
// How the files and their descriptions are named, by kind.
const NAMES = {
  "1M": (zone, square) => [`USGS_1M_${zone}_${square}_`, ".xml"],
  one: (_, square) => [`USGS_one_meter_${square}_`, "_meta.xml"],
  "1m": (_, square) => [`USGS_1m_${square}_`, ".xml"],
};

const inZone = (place, zone) => transverseMercator(place, { middle: 6 * zone - 183, east: 500_000, north: 0 });

// For hasHeights: a place in the coordinates of a USGS file, or null for a file that is not in UTM on the US datum.
export const usPosition = (place) => (epsg) => {
  const zone = epsg > 26900 && epsg < 26924 ? epsg - 26900 : epsg > 6329 && epsg < 6349 ? epsg - 6329 : 0;
  return zone ? inZone(place, zone) : null;
};

// The files whose square holds a place: { project, home, url, about }, where about is the address of its description.
// A project may store the same ground in two zones. The place's own zone comes first.
export function filesAt(list, place) {
  const home = Math.floor((place[0] + 180) / 6) + 1;
  // Near the edge of a zone, a file may be in the zone next door.
  const squares = Object.fromEntries([home - 1, home, home + 1].map((zone) => {
    const [east, north] = inZone(place, zone);
    return [zone, [Math.floor(east / SQUARE_M), Math.ceil(north / SQUARE_M)]]; // a square is named after its top left corner
  }));
  const files = list.split("\n").filter(Boolean).flatMap((line) => {
    const [project, ...parts] = line.split(" ");
    return parts.flatMap((part) => {
      const [, kind, zone, rows] = part.match(/^(\w+),(\d+):(.+)$/);
      if (!squares[zone]) return [];
      const [east, north] = squares[zone];
      const row = rows.split(";").find((one) => one.startsWith(`${north}=`));
      const covered = row?.split("=")[1].split(",").some((run) => {
        const [first, last = first] = run.split("-").map(Number);
        return east >= first && east <= last;
      });
      if (!covered) return [];
      const [start, ending] = NAMES[kind](zone, `x${east}y${north}`);
      return [{ project, home: Number(zone) === home, url: `${PROJECTS}${project}/TIFF/${start}${project}.tif`, about: `${PROJECTS}${project}/metadata/${start}${project}${ending}` }];
    });
  });
  return files.sort((a, b) => b.home - a.home);
}

// The first and last year of the flights, from the description beside the file, or [].
async function yearsFlown(about) {
  try {
    const response = await fetch(about, { signal: AbortSignal.timeout(8000), redirect: "error" });
    if (!response.ok) return [];
    const page = await response.text();
    return ["begdate", "enddate"].map((name) => page.match(new RegExp(`<${name}>\\s*((?:19|20)\\d\\d)`))?.[1]).filter(Boolean);
  } catch { return []; }
}

export async function searchUsLidar(place, ground) {
  const response = await fetch(new URL("./us-lidar.txt", import.meta.url));
  if (!response.ok) throw new Error(`the list of surveys is missing (error ${response.status})`);
  return Promise.all(filesAt(await response.text(), place).map(async ({ project, url, about }) => {
    const [first, last] = await yearsFlown(about);
    const name = project.replaceAll("_", " ").replaceAll(/([a-z]{2})([A-Z])/g, "$1 $2");
    // A project's name holds the year of the contract, if any. It will do when the description cannot be read.
    return { project, year: last ?? first ?? project.match(/(?:19|20)\d\d/)?.[0] ?? null, url,
      label: `${name}${last && last !== first ? `, flown ${first} to ${last}` : ""} · ${ground}` };
  }));
}

// The same project in two map zones is one survey: keeps the first, which is in the place's own zone.
export const once = (sources) => sources.filter(({ project }, i) => !project || sources.findIndex((other) => other.project === project) === i);
