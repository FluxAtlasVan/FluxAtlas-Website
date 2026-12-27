// Satellite surveys of heights in the Arctic: ArcticDEM strips, from the Polar Geospatial Center. Each was made from two
// photos taken minutes apart, in cells of 2 m, and many places have dozens. docs/satellite-bluffs.md says what they are good for.
import { knownHost } from "./hosts.js";
import { blurred, getJson } from "./providers.js";

export const CREDIT = "ArcticDEM, Polar Geospatial Center, University of Minnesota. Made from Maxar imagery";
export const EPSG = 3413; // all strips share one grid in this system, with heights above the WGS84 ellipsoid
export const SOUTHERNMOST = 50; // degrees north. Below this there are none
const COLLECTION = "arcticdem-strips-s2s041-2m";
const [FIRST_DAY, LAST_DAY] = ["06-15", "10-15"]; // snow hides the edge of a bluff in other months
const PER_YEAR = 4; // some places have dozens from one summer, which say little more about the rate
const MOST = 30;

export const address = ([longitude, latitude]) => `https://stac.pgc.umn.edu/api/v1/search?collections=${COLLECTION}&limit=300` +
  `&bbox=${blurred([longitude, latitude, longitude, latitude])}`;

// The strips worth downloading: from summer, clearest first within a year, and no more than a browser can hold.
export function choose(features) {
  const years = new Map();
  for (const { id, properties, assets } of features) {
    const day = (properties.start_datetime ?? properties.datetime ?? "").slice(0, 10);
    const [dem, mask] = [assets.dem?.href, assets.mask?.href];
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || day.slice(5) < FIRST_DAY || day.slice(5) > LAST_DAY) continue;
    if (properties["proj:code"] !== `EPSG:${EPSG}` || properties.gsd !== 2 || !knownHost(dem) || !knownHost(mask)) continue;
    const year = day.slice(0, 4);
    years.set(year, [...(years.get(year) ?? []), { id, day, dem, mask, clear: properties["pgc:valid_area_percent"] ?? 0 }]);
  }
  for (const [year, strips] of years) years.set(year, strips.sort((a, b) => b.clear - a.clear));
  // One from every year first, then the second of every year, so that the limit never costs a year.
  const turns = Array.from({ length: PER_YEAR }, (_, turn) => [...years.values()].flatMap((strips) => strips[turn] ?? []));
  return turns.flat().slice(0, MOST).sort((a, b) => a.day.localeCompare(b.day));
}

export const findStrips = async (place) => choose((await getJson(address(place), "The ArcticDEM catalogue")).features);
