// Drone, kite and aeroplane pictures that people share on OpenAerialMap, for the place in the middle of the map.
// It holds about 22,000, with real dates and detail of a few centimetres. Each picture has its own licence, and some do
// not allow commercial use, so those and the ones that name no licence are left out. Checked on December 26, 2026.
const SEARCH = "https://api.imagery.hotosm.org/stac/search";
const TILES = "https://api.imagery.hotosm.org/raster/collections/openaerialmap/items/";
export const SHARED_HOSTS = [SEARCH, TILES];
const LICENCES = { "CC-BY-4.0": "CC BY 4.0", "CC-BY-SA-4.0": "CC BY-SA 4.0" };
const COARSEST = 1; // metres. Satellite pictures with larger cells show less than the agencies' photos
const MOST = 40; // in the list. The newest are kept
export const CLOSEST = 13; // zoom from which the list is asked for, so that moving about the world asks nothing

// The day it was taken, or null. Some give a first and a last day; the first is used if both are in one month.
export function dayTaken({ datetime, start_datetime: first, end_datetime: last }, today = new Date().toISOString()) {
  if (!datetime && first && last && (Date.parse(last) - Date.parse(first)) / 864e5 > 31) return null;
  const day = (datetime ?? first ?? "").slice(0, 10);
  return /^\d{4}-\d\d-\d\d$/.test(day) && !Number.isNaN(Date.parse(day)) && day >= "1900" && day <= today.slice(0, 10) ? day : null;
}

const detail = (metres) => (metres < 0.095 ? `${Math.max(1, Math.round(metres * 100))} cm` : `${metres.toFixed(1)} m`);

// One entry of the catalogue as a choice for the list of photos, or null when it cannot be used.
export function asPhoto({ id, bbox, properties = {} }, today) {
  const { gsd, license, title, providers } = properties;
  const day = dayTaken(properties, today);
  if (!/^[\w-]+$/.test(id ?? "") || !LICENCES[license] || !day || !(gsd > 0 && gsd <= COARSEST) || bbox?.length !== 4) return null;
  const who = providers?.find(({ name }) => name && !name.includes("@"))?.name; // some give an address, which is not ours to show
  const closest = Math.log2((156543 * Math.cos((bbox[1] * Math.PI) / 180)) / gsd); // where one tile pixel is one of the picture's
  return {
    id: `shared-${id}`, day, bounds: bbox, scheme: "xyz", maxzoom: Math.min(22, Math.max(14, Math.round(closest))),
    label: `Shared, ${day}, ${detail(gsd)} detail${title ? `: ${title.slice(0, 40)}` : ""}`,
    credit: `${who ? `${who}, ` : ""}OpenAerialMap, ${LICENCES[license]}`,
    address: `${TILES}${id}/tiles/WebMercatorQuad/{z}/{x}/{y}?assets=visual`,
  };
}

// Every picture that covers a point, newest first.
export async function sharedAt([lng, lat], signal, ask = fetch) {
  const include = ["id", "bbox", ...["datetime", "start_datetime", "end_datetime", "gsd", "license", "title", "providers"].map((name) => `properties.${name}`)];
  const answer = await ask(SEARCH, { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    collections: ["openaerialmap"], intersects: { type: "Point", coordinates: [lng, lat] }, limit: 200,
    fields: { include, exclude: ["assets", "links", "geometry"] } }) });
  if (!answer.ok) throw new Error(`OpenAerialMap answered ${answer.status}`);
  const { features = [] } = await answer.json();
  return features.map((entry) => asPhoto(entry)).filter(Boolean).sort((a, b) => b.day.localeCompare(a.day)).slice(0, MOST);
}

// For the map. The credit comes from whoever shared the picture, and MapLibre shows credits as HTML.
const plain = (text) => text.replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`);
export const sharedSource = ({ address, maxzoom, bounds, credit, source }) => // the client's own photos bring their source
  (source ?? { type: "raster", tileSize: 256, minzoom: 12, maxzoom, bounds, tiles: [address], attribution: plain(credit) });
export const sharedLayer = ({ id }) => ({ choice: id, id: `map-${id}`, type: "raster", source: `map-${id}`, ...(!id.startsWith("own-") && { minzoom: 12 }) });
