// Finds the dated lidar surveys of New Zealand. nz-lidar.txt, made by scripts/make_nz_lidar.py, says which tiles of which
// map sheets each survey covers. The names of the files follow from that, so no catalogue is asked.
import { transverseMercator } from "./mercator.js";

const STORE = "https://nz-elevation.s3-ap-southeast-2.amazonaws.com/";
const TILE = { wide: 4800, high: 7200 }; // metres. 5 by 5 of them make a sheet
const AROUND_M = 700; // enough for the 1 km by 1 km that is read around a place

const flat = (point) => transverseMercator(point, { middle: 173, east: 1_600_000, north: 10_000_000 });

// For hasHeights: a place in the coordinates of a New Zealand file, or null for another file.
export const nzPosition = (point) => (epsg) => (epsg === 2193 ? flat(point) : null);

// The Topo50 map sheet that holds a spot in metres, such as BQ31, and which of its 25 tiles, counted from the top left.
function tileAt([east, north]) {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // no I or O
  const [right, down] = [Math.floor((east - 988_000) / TILE.wide), Math.floor((6_234_000 - north) / TILE.high)];
  const row = Math.floor(down / 5) + letters.indexOf("S"); // the top row is AS
  const sheet = `${letters[Math.floor(row / letters.length)]}${letters[row % letters.length]}${String(Math.floor(right / 5)).padStart(2, "0")}`;
  return { sheet, row: down % 5, column: right % 5 };
}
export const newZealandSheet = (point) => tileAt(flat(point)).sheet;

// The surveys with a file at a place: { folder, first, last, here, files }, where files also reach the ground around it.
export function nzSurveysAt(list, point) {
  const [east, north] = flat(point);
  const spots = [[0, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]].map(([x, y]) => tileAt([east + x * AROUND_M, north + y * AROUND_M]));
  return list.trim().split("\n").flatMap((line) => {
    const [folder, first, last, ...parts] = line.split(" ");
    const sheets = Object.fromEntries(parts.map((part) => part.split(":")));
    const [here, ...around] = spots.map(({ sheet, row, column }) =>
      (sheets[sheet] && (parseInt(sheets[sheet], 36) >> (5 * row + column)) & 1
        ? `${STORE}${folder}/dem_1m/2193/${sheet}_10000_0${row + 1}0${column + 1}.tiff` : null));
    return here ? [{ folder, first, last, here, files: [...new Set([here, ...around.filter(Boolean)])] }] : [];
  });
}

export async function searchNzLidar(place, ground) {
  const response = await fetch(new URL("./nz-lidar.txt", import.meta.url));
  if (!response.ok) throw new Error(`the list of surveys is missing (error ${response.status})`);
  return nzSurveysAt(await response.text(), place).map(({ folder, first, last, here, files }) => {
    const name = folder.split("/")[1].split("_")[0].replaceAll("-", " ").replace(/^./, (letter) => letter.toUpperCase());
    // The last year, as for the other countries. The label says when the flights took longer.
    return { year: last, label: `${name}${first !== last ? `, flown ${first} to ${last}` : ""} · ${ground}`, url: here,
      ...(files.length > 1 ? { files, here: [here] } : {}) };
  });
}
