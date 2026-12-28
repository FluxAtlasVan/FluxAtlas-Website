// Satellite pictures of a place since 1984, one for each year, from Microsoft's Planetary Computer. It needs no key.
// Its pictures are Landsat (30 m squares, US Geological Survey, public domain) and Sentinel-2 (10 m squares, since
// 2015, European Union). Microsoft calls it a preview and promises no service, so the page must work without it.
// Nothing here touches the page, so it can be tested without a browser. landing/history.js has the buttons.
import { inside } from "./areas.js";
import { photosAt } from "./photos.js";

export const CATALOGUE = "https://planetarycomputer.microsoft.com/api/";
const KINDS = {
  "landsat-c2-l2": { name: "Landsat", metres: 30, maxzoom: 13, credit: "Landsat: U.S. Geological Survey, via Microsoft Planetary Computer",
    look: "assets=red&assets=green&assets=blue&nodata=0&color_formula=gamma+RGB+2.7%2C+saturation+1.5%2C+sigmoidal+RGB+15+0.55" },
  "sentinel-2-l2a": { name: "Sentinel-2", metres: 10, maxzoom: 14, credit: "Contains modified Copernicus Sentinel data, via Microsoft Planetary Computer",
    look: "assets=visual&asset_bidx=visual%7C1%2C2%2C3&nodata=0" },
};
const CLOUDY = 20; // percent of a whole picture, which is 100 to 185 km wide, so a small cloud can still hide the site
const STRIPED = "2003-05-31"; // a part of Landsat 7 broke that day, and its pictures have had empty stripes since
const REACH_KM = 5; // a picture that covers this far around the place is preferred to one that ends nearer

async function search(kind, point, signal) {
  const response = await fetch(`${CATALOGUE}stac/v1/search`, {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      collections: [kind], intersects: { type: "Point", coordinates: point }, limit: 1000,
      query: { "eo:cloud_cover": { lt: CLOUDY } }, sortby: [{ field: "eo:cloud_cover", direction: "asc" }],
      fields: { include: ["id", "collection", "geometry", "properties.datetime", "properties.eo:cloud_cover", "properties.platform"], exclude: ["assets", "links", "bbox"] },
    }),
  });
  if (!response.ok) throw new Error(`error ${response.status}`);
  return (await response.json()).features;
}

// From the catalogue's answers to { year: [pictures, best first] }.
export function choose(features, [lng, lat]) {
  const [y, x] = [REACH_KM / 111, REACH_KM / 111 / Math.cos((lat * Math.PI) / 180)];
  const around = [[-x, -y], [x, -y], [x, y], [-x, y]].map(([east, north]) => [lng + east, lat + north]);
  const years = {};
  for (const { id, collection, geometry, properties: { datetime, platform, "eo:cloud_cover": cloud } } of features) {
    if (platform === "landsat-7" && datetime >= STRIPED) continue;
    const parts = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    const month = Number(datetime.slice(5, 7));
    // Away from the tropics, the half of the year with more light and less snow.
    const summer = Math.abs(lat) < 23.5 || (month >= 5 && month <= 10) === lat > 0;
    const whole = parts.some((rings) => around.every((corner) => inside(rings, corner)));
    (years[datetime.slice(0, 4)] ??= []).push({ id, kind: collection, day: datetime.slice(0, 10), cloud,
      rank: [!whole, !summer, -1 / KINDS[collection].metres, cloud] });
  }
  for (const pictures of Object.values(years)) {
    pictures.sort((a, b) => a.rank.map((value, i) => value - b.rank[i]).find(Boolean) ?? 0);
  }
  return years;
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

// Returns { stops, failed }. failed says that satellites could not be asked, or not all of them.
export async function picturesAt(point, signal) {
  const answers = await Promise.allSettled(Object.keys(KINDS).map((kind) => search(kind, point, signal)));
  signal?.throwIfAborted();
  const features = answers.flatMap(({ value }) => value ?? []);
  return { stops: stops(choose(features, point), photosAt(point)), failed: answers.some(({ status }) => status === "rejected") };
}

// How the map shows a stop, and what to say about it. day chooses among a year's pictures.
export function view({ pictures, photo }, day = 0) {
  if (photo) {
    const { id, label, address, maxzoom, scheme, credit } = photo;
    return { id, about: `Aerial photo: ${label}. Blank areas were not flown.`,
      source: { type: "raster", tiles: [address], tileSize: 256, minzoom: 12, maxzoom, scheme, attribution: credit } };
  }
  const { id, kind, day: date } = pictures[day % pictures.length];
  const { name, metres, maxzoom, credit, look } = KINDS[kind];
  const written = new Date(`${date}T00:00Z`).toLocaleDateString("en-CA", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
  return { id, metres, about: `${name} satellite, ${written}. Each square is ${metres} m wide.`,
    source: { type: "raster", tileSize: 512, maxzoom, attribution: credit,
      tiles: [`${CATALOGUE}data/v1/item/tiles/WebMercatorQuad/{z}/{x}/{y}@2x?collection=${kind}&item=${encodeURIComponent(id)}&${look}`] } };
}
