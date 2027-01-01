// Satellite pictures of a place since 1984, one for each year, from Microsoft's Planetary Computer. It needs no key.
// Its pictures are Landsat (30 m squares, US Geological Survey, public domain) and Sentinel-2 (10 m squares, since
// 2015, European Union). Microsoft calls it a preview and promises no service, so the page must work without it.
// Nothing here touches the page, so it can be tested without a browser. years.js has the buttons.
import { inside } from "./areas.js";
import { photosAt } from "./photos.js";
import { constantsAt, rangeOf, tideAt } from "./tides.js";

export const CATALOGUE = "https://planetarycomputer.microsoft.com/api/";
const KINDS = {
  "landsat-c2-l2": { name: "Landsat", metres: 30, maxzoom: 13, credit: "Landsat: U.S. Geological Survey, via Microsoft Planetary Computer",
    bands: ["red", "green", "blue"] },
  "sentinel-2-l2a": { name: "Sentinel-2", metres: 10, maxzoom: 14, credit: "Contains modified Copernicus Sentinel data, via Microsoft Planetary Computer",
    bands: ["B04", "B03", "B02"] },
};
// Every picture is drawn on one scale: the share of sunlight that the ground reflects, from none to BRIGHT. So a colour that differs
// between two years, of the land or of the sea, was measured to differ. Nothing is adjusted to make pictures look alike.
const BRIGHT = 0.25;
const GAMMA = 2; // lightens the dark end, where the sea and forests are
// The number in the file for a share of the light. Sentinel-2 files made since early 2022 (version 4) start at 1,000 and not at 0.
const inFile = (share, kind, version) => Math.round(kind === "landsat-c2-l2" ? (share + 0.2) / 0.0000275 : share * 10_000 + (version >= 4 ? 1000 : 0));
const look = ({ kind, version }) => `${KINDS[kind].bands.map((band) => `assets=${band}&`).join("")}nodata=0` +
  `&rescale=${inFile(0, kind, version)},${inFile(BRIGHT, kind, version)}&color_formula=gamma+RGB+${GAMMA}`;
const CLOUDY = 50; // percent of a whole picture, which is 100 to 185 km wide. lookForCloud looks at the place itself
const STRIPED = "2003-05-31"; // a part of Landsat 7 broke that day, and its pictures have had empty stripes since
const REACH_KM = 5; // a picture that covers this far around the place is preferred to one that ends nearer
const SEASON = 45; // days before and after the middle of the season that is compared
const MOST = 0.9; // a season or tide that nearly as many years have may be preferred for another reason
const TIDE_M = 0.25; // tides this close count as the same, or within a tenth of the range where that is more
export const CLEAR = 0.95; // share of the place that must show ground or water
const SMALL = 64; // pixels across in a cloud map
const TRIES = 5; // pictures of one year that are looked at for cloud
const LOOK_KM = 2.5; // how far around the place clouds matter

const FIELDS = { include: ["id", "collection", "geometry", "properties.datetime", "properties.eo:cloud_cover", "properties.platform", "properties.s2:processing_baseline"], exclude: ["assets", "links", "bbox"] };

async function search(body, signal) {
  const response = await fetch(`${CATALOGUE}stac/v1/search`, {
    method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ limit: 1000, fields: FIELDS, ...body }),
  });
  if (!response.ok) throw new Error(`error ${response.status}`);
  return (await response.json()).features;
}
// The catalogue gives 1,000 pictures at most, the clearest first. Landsat is asked in two parts, so that no year is crowded out.
const allYears = (coordinates, signal) => [["landsat-c2-l2", `../${STRIPED}T00:00:00Z`], ["landsat-c2-l2", `${STRIPED}T00:00:00Z/..`], ["sentinel-2-l2a"]]
  .map(([kind, datetime]) => search({ collections: [kind], ...(datetime && { datetime }), intersects: { type: "Point", coordinates },
    query: { "eo:cloud_cover": { lt: CLOUDY } }, sortby: [{ field: "eo:cloud_cover", direction: "asc" }] }, signal));

// What a picture is, and whether it covers the place. constants: the tide there, from tides.js, or null.
function picture({ id, collection, geometry, properties: { datetime, platform, "eo:cloud_cover": cloud, "s2:processing_baseline": version } }, [lng, lat], constants) {
  const [y, x] = [REACH_KM / 111, REACH_KM / 111 / Math.cos((lat * Math.PI) / 180)];
  const around = [[-x, -y], [x, -y], [x, y], [-x, y]].map(([east, north]) => [lng + east, lat + north]);
  const parts = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return { id, kind: collection, version: Number(version), day: datetime.slice(0, 10), cloud, striped: platform === "landsat-7" && datetime >= STRIPED,
    whole: parts.some((rings) => around.every((corner) => inside(rings, corner))),
    ofYear: (Date.parse(datetime) - Date.UTC(datetime.slice(0, 4), 0, 1)) / 86_400_000, tide: constants ? tideAt(constants, datetime) : null };
}

const apart = (a, b) => Math.abs(((a - b + 547.5) % 365) - 182.5); // days between two days of the year

// The value that the most years have a picture near. Among those that nearly as many have, the one with the least cost.
function usual(pictures, values, near, cost) {
  const counted = values.map((value) => ({ value, years: new Set(pictures.filter((one) => near(one, value)).map(({ day }) => day.slice(0, 4))).size }));
  const most = Math.max(...counted.map(({ years }) => years));
  return counted.filter(({ years }) => years >= MOST * most).sort((a, b) => cost(a.value) - cost(b.value))[0]?.value;
}

// From the catalogue's answers to { year: [pictures, best first] }. One season and one height of the tide are chosen for the whole
// place, so that what differs between two years is more likely to be the ground. off: how many metres a picture's tide is from that
// height, when it is too far from it to compare the water's edge.
export function choose(features, place, constants = null) {
  const pictures = features.map((one) => picture(one, place, constants)).filter(({ striped }) => !striped);
  const good = pictures.filter(({ whole, cloud }) => whole && cloud < CLOUDY / 2);
  // A month after the highest sun: short shadows, and the last snow is gone.
  const middle = usual(good, Array.from({ length: 36 }, (_, i) => i * 10), ({ ofYear }, day) => apart(ofYear, day) <= SEASON,
    (day) => apart(day, place[1] < 0 ? 20 : 202)) ?? 202;
  const inSeason = ({ ofYear }) => apart(ofYear, middle) <= SEASON;
  const range = constants ? rangeOf(constants) : 0;
  const same = Math.max(TIDE_M, range / 10);
  const comparable = pictures.filter((one) => one.whole && inSeason(one));
  const level = range > 2 * same ? usual(comparable, comparable.map(({ tide }) => tide), ({ tide }, height) => Math.abs(tide - height) <= same, Math.abs) : undefined;
  const years = {};
  for (const one of pictures) {
    const far = level === undefined ? 0 : Math.abs(one.tide - level);
    (years[one.day.slice(0, 4)] ??= []).push({ id: one.id, kind: one.kind, version: one.version, day: one.day, cloud: one.cloud, tide: range > TIDE_M ? one.tide : null,
      off: far > same ? one.tide - level : 0, other: !inSeason(one),
      rank: [!one.whole, (inSeason(one) ? 0 : 2) + Math.min(3, Math.floor(far / same)), -1 / KINDS[one.kind].metres, one.cloud] });
  }
  for (const list of Object.values(years)) list.sort((a, b) => a.rank.map((value, i) => value - b.rank[i]).find(Boolean) ?? 0);
  return years;
}

// Looks at the cloud map that comes with every picture. Afterwards one.clear is how much of the place the picture shows, from 0
// (all cloud) to 1.
export async function lookForCloud(one, [lng, lat], signal) {
  const [y, x] = [LOOK_KM / 111, LOOK_KM / 111 / Math.cos((lat * Math.PI) / 180)];
  const box = [lng - x, lat - y, lng + x, lat + y].map((value) => value.toFixed(4)).join(",");
  const landsat = one.kind === "landsat-c2-l2";
  const response = await fetch(`${CATALOGUE}data/v1/item/bbox/${box}/${SMALL}x${SMALL}.npy?collection=${one.kind}` +
    `&item=${encodeURIComponent(one.id)}&assets=${landsat ? "qa_pixel" : "SCL"}&resampling=nearest`, { signal });
  if (!response.ok) throw new Error(`error ${response.status}`);
  one.clear = readCloud(await response.arrayBuffer(), landsat);
}

// The cloud map is a NumPy file: a short text that says what follows, then a number for each pixel, and last a mask we do not need.
export function readCloud(file, landsat) {
  const from = 10 + new DataView(file).getUint16(8, true);
  const wide = /descr[^,]*[ui]2/.test(new TextDecoder().decode(file.slice(10, from)));
  const values = wide ? new Uint16Array(file.slice(from, from + SMALL * SMALL * 2)) : new Uint8Array(file, from, SMALL * SMALL);
  const empty = landsat ? (value) => value & 1 : (value) => value === 0;
  // Landsat: near a cloud, thin cloud, cloud, shadow. Sentinel-2: faulty, shadow, cloud twice, thin cloud.
  const hidden = landsat ? (value) => value & 0b11110 : (value) => [1, 3, 8, 9, 10].includes(value);
  const known = values.filter((value) => !empty(value));
  return known.length < values.length / 2 ? 0 : known.filter((value) => !hidden(value)).length / known.length;
}

// Puts a year's first picture that is clear at the place in front, or else the clearest of the first few.
export async function settle(stop, place, signal) {
  if (!stop.pictures || stop.settled) return stop;
  for (const one of stop.pictures.slice(0, TRIES)) {
    if (one.clear === undefined) await lookForCloud(one, place, signal).catch(() => signal?.throwIfAborted());
    if (one.clear >= CLEAR) break;
  }
  const looked = stop.pictures.filter(({ clear }) => clear !== undefined);
  if (looked.length) {
    const best = looked.reduce((a, b) => (b.clear > a.clear + 0.02 ? b : a)); // the order already counts season and tide
    stop.pictures.sort((a, b) => (b === best) - (a === best));
  }
  stop.settled = true;
  return stop;
}

const newest = (label) => !/\d{4}/.test(label);
const middle = (label) => {
  const years = label.match(/\d{4}/g).map(Number);
  return (years[0] + years.at(-1)) / 2 + 0.6; // after the satellite picture of the same year
};

// Everything there is to look at, oldest first: { when, title, pictures } from satellites and { when, title, photo }
// from aeroplanes. An agency's newest photo has no date, so it goes last.
export function stops(years, photos) {
  return [
    ...Object.entries(years).map(([year, pictures]) => ({ when: Number(year) + 0.5, title: year, pictures })),
    ...photos.map((photo) => ({ when: newest(photo.label) ? Infinity : middle(photo.label),
      title: newest(photo.label) ? "Newest photo" : photo.label.match(/\d{4}( to \d{4})?/)[0], photo })),
  ].sort((a, b) => (a.when === b.when ? 0 : a.when - b.when));
}

// Returns { stops, failed, tideless }. failed says that satellites could not be asked, or not all of them. tideless says that
// there is a sea, but that its tide is not known well enough. Then the pictures still come.
export async function picturesAt(point, signal) {
  const [tide, ...answers] = await Promise.allSettled([tidesAt(point, signal), ...allYears(point, signal)]);
  signal?.throwIfAborted();
  const features = answers.flatMap(({ value }) => value ?? []);
  return { stops: stops(choose(features, point, tide.value.constants), photosAt(point)), tideless: tide.value.tideless, failed: answers.some(({ status }) => status === "rejected") };
}

const tidesAt = (place, signal) => constantsAt(place, signal).then(
  (found) => (found === "doubtful" ? { constants: null, tideless: true } : { constants: found, tideless: false }),
  () => ({ constants: null, tideless: true }));

// The newest picture that is clear at the place, whatever the season or tide, as a stop of its own. null: none lately.
const LATELY_DAYS = 120;
const LATELY = 24; // pictures that are looked at, newest first
export async function lastClear(place, signal, now = Date.now()) {
  const from = new Date(now - LATELY_DAYS * 86_400_000).toISOString();
  const [tide, ...answers] = await Promise.allSettled([tidesAt(place, signal), ...Object.keys(KINDS).map((kind) => search({
    collections: [kind], datetime: `${from}/..`, limit: 100, intersects: { type: "Point", coordinates: place },
    query: { "eo:cloud_cover": { lt: 95 } }, sortby: [{ field: "datetime", direction: "desc" }] }, signal))]);
  signal?.throwIfAborted();
  if (answers.every(({ status }) => status === "rejected")) throw new Error("The picture catalogue did not answer.");
  const found = answers.flatMap(({ value }) => value ?? []).map((one) => ({ ...picture(one, place, tide.value.constants), off: 0 }))
    .filter(({ whole, striped }) => whole && !striped).sort((a, b) => b.day.localeCompare(a.day) || KINDS[a.kind].metres - KINDS[b.kind].metres).slice(0, LATELY);
  for (let i = 0; i < found.length; i += 4) { // four at a time, because most are cloudy
    const some = found.slice(i, i + 4);
    await Promise.all(some.map(async (one) => { await lookForCloud(one, place, signal).catch(() => { one.clear = 0; }); }));
    signal?.throwIfAborted();
    const one = some.find(({ clear }) => clear >= CLEAR);
    if (one) return { title: "Last clear look", pictures: [one], settled: true, days: Math.floor((now - Date.parse(one.day)) / 86_400_000) };
  }
  return null;
}

// Whether a year can be compared with most others: the same season, a similar tide, and no cloud over the place.
export const comparable = ({ pictures }) => Boolean(pictures) && !pictures[0].other && !pictures[0].off && !(pictures[0].clear < CLEAR - 0.1);

const metresOf = (value) => Math.abs(value).toFixed(1);
function tideWords({ tide, off }) {
  if (tide === null || tide === undefined) return "";
  const height = metresOf(tide) === "0.0" ? "near average sea level" : `${metresOf(tide)} m ${tide > 0 ? "above" : "below"} average sea level`;
  return ` Predicted tide at sea: ${height}${off ? `, ${metresOf(off)} m ${off > 0 ? "higher" : "lower"} than in most years here, so the water's edge cannot be compared` : ""}.`;
}
const seasonWords = ({ other }) => (other ? " Another season than most years here, so plants and snow differ." : "");
const cloudWords = ({ clear }) => (clear < CLEAR ? ` Cloud or haze may hide about ${Math.max(5, Math.round((1 - clear) * 20) * 5)}% of this place.` : "");

// How the map shows a stop, and what to say about it. day chooses among a year's pictures.
export function view({ pictures, photo }, day = 0) {
  if (photo) {
    const { id, label, address, maxzoom, scheme, credit } = photo;
    return { id, about: `Aerial photo: ${label}. Blank areas were not flown.`,
      source: { type: "raster", tiles: [address], tileSize: 256, minzoom: 12, maxzoom, scheme, attribution: credit } };
  }
  const one = pictures[day % pictures.length];
  const { id, kind, day: date } = one;
  const { name, metres, maxzoom, credit } = KINDS[kind];
  const written = new Date(`${date}T00:00Z`).toLocaleDateString("en-CA", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
  return { id, metres, about: `${name} satellite, ${written}.${tideWords(one)}${seasonWords(one)}${cloudWords(one)} Each square is ${metres} m wide.`,
    source: { type: "raster", tileSize: 512, maxzoom, attribution: credit,
      tiles: [`${CATALOGUE}data/v1/item/tiles/WebMercatorQuad/{z}/{x}/{y}@2x?collection=${kind}&item=${encodeURIComponent(id)}&${look(one)}`] } };
}
