// Public terrain good enough to compare a phone scan with: cells of 1 m or less, a licence that allows any use,
// and a server that browsers may read. docs/data-sources.md lists the rest of the world, and why it is not here.
//
// To add a provider: its addresses go in hosts.js, its outline in areas.js, and its search below. A search
// returns sources: { label, year, credit, height_reference } and either url, for a file, or url and grid, for a
// map service that cuts out an area. {west} and so on in url are filled in by addressFor.
import { OUTLINES, inside } from "./areas.js";
import { knownHost } from "./hosts.js";

const GROUND = "bare ground";
const SURFACE = "surface with plants and buildings";
const MIXED = "Mosaic of surveys (mixed dates)";

// The search area is widened to whole hundredths of a degree (about 1 km), so a catalogue
// does not learn the exact site. Reading the terrain itself does reveal it to within about 500 m.
function blurred([west, south, east, north]) {
  const down = (v) => Math.floor(v * 100) / 100;
  const up = (v) => Math.ceil(v * 100) / 100;
  return [down(west), down(south), up(east), up(north)].map((v) => v.toFixed(2)).join(",");
}

const middle = ([west, south, east, north]) => [(west + east) / 2, (south + north) / 2];

async function ask(url, provider) {
  // The US catalogue answers within a second or not at all, so a silent request is worth repeating.
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: "error" });
      if (!response.ok) throw new Error(`${provider} answered with error ${response.status}`);
      return response;
    } catch (problem) {
      if (problem.name !== "TimeoutError" || attempt === 3) throw problem;
    }
  }
}
const getJson = async (url, provider) => (await ask(url, provider)).json();

// Map services ------------------------------------------------------------------------------

// The address that asks a service for an area, widened to whole cells so that nothing is resampled.
// grid is { epsg, cell, offset }: cell edges lie at offset plus whole cells.
export function addressFor({ url, grid: { cell, offset = 0 } }, [west, south, east, north]) {
  const down = (v) => Math.floor((v - offset) / cell) * cell + offset;
  const up = (v) => Math.ceil((v - offset) / cell) * cell + offset;
  const edges = { west: down(west), south: down(south), east: up(east), north: up(north) };
  const size = { columns: Math.round((edges.east - edges.west) / cell), rows: Math.round((edges.north - edges.south) / cell) };
  const address = url.replaceAll(/\{(\w+)\}/g, (_, name) => edges[name] ?? size[name]);
  return { address, cells: size.columns * size.rows };
}

const coverage = (server, name, x = "x", y = "y") => `${server}?service=WCS&version=2.0.1&request=GetCoverage` +
  `&coverageId=${name}&format=image/tiff&subset=${x}({west},{east})&subset=${y}({south},{north})`;

// For services that have one ground and one surface layer. Nothing is asked until one is chosen.
const layers = (...kinds) => () => kinds.map(([url, grid, meaning]) => ({ url, grid, year: null, label: `${MIXED} · ${meaning}` }));

const NETHERLANDS = "https://service.pdok.nl/rws/ahn/wcs/v1_0";
const HALF = { epsg: 28992, cell: 0.5 };
const FLANDERS = "https://geo.api.vlaanderen.be/DHMV/wcs";
const NORWAY = (kind) => `https://wcs.geonorge.no/skwms1/wcs.hoyde-${kind}-nhm-25833?service=WCS&version=1.0.0` +
  `&request=GetCoverage&coverage=nhm_${kind}_topo_25833&crs=EPSG:25833&bbox={west},{south},{east},{north}` +
  "&width={columns}&height={rows}&format=GeoTIFF";
const FRANCE = (kind) => "https://data.geopf.fr/wms-r/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap" +
  `&LAYERS=IGNF_LIDAR-HD_${kind}_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93&STYLES=&CRS=EPSG:2154` +
  "&BBOX={west},{south},{east},{north}&WIDTH={columns}&HEIGHT={rows}&FORMAT=image/geotiff";
const LAMBERT_93 = { epsg: 2154, cell: 0.5, offset: 0.25 }; // IGN puts cell middles, not edges, on whole half metres

// Files -------------------------------------------------------------------------------------

async function searchCanada(bounds, provider) {
  const url = "https://datacube.services.geo.ca/stac/api/search?limit=50" +
    `&collections=hrdem-lidar,hrdem-mosaic-1m&bbox=${blurred(bounds)}`;
  const { features } = await getJson(url, provider);
  return features.flatMap((item) => {
    const mosaic = item.collection !== "hrdem-lidar";
    const year = mosaic ? null : item.properties.datetime?.slice(0, 4) ?? null;
    const name = mosaic ? MIXED : item.id.replace(/[-_]/g, " ");
    return [["dsm", SURFACE], ["dtm", GROUND]]
      .filter(([kind]) => item.assets[kind])
      .map(([kind, meaning]) => ({ year, label: `${name} · ${meaning}`, url: item.assets[kind].href }));
  });
}

async function searchUnitedStates(bounds, provider) {
  const url = "https://tnmaccess.nationalmap.gov/api/v1/products?max=50&prodFormats=GeoTIFF" +
    `&datasets=${encodeURIComponent("Digital Elevation Model (DEM) 1 meter")}&bbox=${blurred(bounds)}`;
  const { items } = await getJson(url, provider);
  // The catalogue gives a publication date. The survey year is usually only in the title.
  return (items ?? []).map(({ title, downloadURL }) =>
    ({ year: title.match(/(?:19|20)\d\d/)?.[0] ?? null, label: `${title} · ${GROUND}`, url: downloadURL }));
}

// The catalogues below list files about 1 km wide, so blurring finds neighbours too. Keep those at the scan.
const covers = ([west, south, east, north], [x, y]) => x >= west && x <= east && y >= south && y <= north;

async function searchLowerSaxony(bounds, provider) {
  const found = await Promise.all([["dgm", "dgm1", GROUND], ["dom", "dom1", SURFACE]].map(async ([service, collection, meaning]) => {
    const { features } = await getJson(`https://${service}.stac.lgln.niedersachsen.de/collections/${collection}/items` +
      `?limit=100&bbox=${blurred(bounds)}`, provider);
    return features.filter(({ bbox }) => covers(bbox, middle(bounds))).map(({ assets, properties }) => {
      const year = properties.datetime?.slice(0, 4) ?? null;
      return { year, label: `Survey of ${properties.datetime?.slice(0, 10)} · ${meaning}`, url: assets[`${collection}-tif`]?.href };
    });
  }));
  return found.flat();
}

async function searchSwitzerland(bounds, provider) {
  const { features } = await getJson("https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissalti3d/items" +
    `?limit=100&bbox=${blurred(bounds)}`, provider);
  return features.filter(({ bbox }) => covers(bbox, middle(bounds))).map(({ id, assets }) => {
    const year = id.match(/_((?:19|20)\d\d)_/)?.[1] ?? null;
    return { year, label: `Edition of ${year} · ${GROUND}`, url: Object.values(assets).find(({ href }) => /_0\.5_2056_5728\.tif$/.test(href))?.href };
  });
}

// New Zealand Transverse Mercator, to about a metre: enough to name a map sheet.
function newZealandGrid([longitude, latitude]) {
  const [a, f] = [6378137, 1 / 298.257222101];
  const e2 = 2 * f - f * f;
  const phi = (latitude * Math.PI) / 180;
  const nu = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const t = Math.tan(phi) ** 2;
  const c = (e2 / (1 - e2)) * Math.cos(phi) ** 2;
  const w = (((longitude - 173) * Math.PI) / 180) * Math.cos(phi);
  const m = a * ((1 - e2 / 4 - (3 * e2 ** 2) / 64) * phi - ((3 * e2) / 8 + (3 * e2 ** 2) / 32) * Math.sin(2 * phi)
    + ((15 * e2 ** 2) / 256) * Math.sin(4 * phi));
  return [1_600_000 + 0.9996 * nu * (w + ((1 - t + c) * w ** 3) / 6),
    10_000_000 + 0.9996 * (m + nu * Math.tan(phi) * (w ** 2 / 2 + ((5 - t + 9 * c) * w ** 4) / 24))];
}

// The national files are named after the Topo50 map sheets, such as BQ31.
export function newZealandSheet(point) {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // no I or O
  const [east, north] = newZealandGrid(point);
  const row = Math.floor((6_234_000 - north) / 36_000) + letters.indexOf("S"); // the top row is AS
  const column = Math.floor((east - 988_000) / 24_000);
  return `${letters[Math.floor(row / letters.length)]}${letters[row % letters.length]}${String(column).padStart(2, "0")}`;
}

async function searchNewZealand(bounds, provider) {
  const sheet = newZealandSheet(middle(bounds));
  const server = "https://nz-elevation.s3-ap-southeast-2.amazonaws.com/new-zealand/new-zealand";
  const found = await Promise.all([["dem_1m", GROUND], ["dsm_1m", SURFACE]].map(async ([kind, meaning]) => {
    const folder = `${server}/${kind}/2193`;
    const response = await fetch(`${folder}/${sheet}.json`, { signal: AbortSignal.timeout(20_000), redirect: "error" });
    if (response.status === 404 || response.status === 403) return null; // no lidar on this sheet
    if (!response.ok) throw new Error(`${provider} answered with error ${response.status}`);
    return { year: null, label: `${MIXED} · ${meaning}`, url: `${folder}/${sheet}.tiff` };
  }));
  return found.filter(Boolean);
}

// Ordnance Survey's grid, to a few metres. The scan's own conversion is as rough: see docs/data-sources.md.
export function britishGrid([longitude, latitude]) {
  const rad = Math.PI / 180;
  // From the ellipsoid of GPS to Airy's, through three dimensions.
  const [a1, e1] = [6378137, 0.00669437999];
  const nu1 = a1 / Math.sqrt(1 - e1 * Math.sin(latitude * rad) ** 2);
  const x = nu1 * Math.cos(latitude * rad) * Math.cos(longitude * rad) - 446.448;
  const y = nu1 * Math.cos(latitude * rad) * Math.sin(longitude * rad) + 125.157;
  const z = nu1 * (1 - e1) * Math.sin(latitude * rad) - 542.06;
  const [rx, ry, rz, s] = [-0.1502, -0.247, -0.8421, 1 + 20.4894e-6].map((v, i) => (i < 3 ? (v / 3600) * rad : v));
  const [x2, y2, z2] = [s * x - rz * y + ry * z, rz * x + s * y - rx * z, -ry * x + rx * y + s * z];
  const [a, b, f0] = [6377563.396, 6356256.909, 0.9996012717];
  const e2 = 1 - (b * b) / (a * a);
  const p = Math.hypot(x2, y2);
  let phi = Math.atan2(z2, p * (1 - e2));
  for (let i = 0; i < 6; i++) phi = Math.atan2(z2 + e2 * (a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2)) * Math.sin(phi), p);
  const lambda = Math.atan2(y2, x2);
  // And onto the flat grid.
  const n = (a - b) / (a + b);
  const [phi0, lambda0] = [49 * rad, -2 * rad];
  const nu = (a * f0) / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const rho = (nu * (1 - e2)) / (1 - e2 * Math.sin(phi) ** 2);
  const eta = nu / rho - 1;
  const [d, sum] = [phi - phi0, phi + phi0];
  const m = b * f0 * ((1 + n + 1.25 * n ** 2 + 1.25 * n ** 3) * d - (3 * n + 3 * n ** 2 + 2.625 * n ** 3) * Math.sin(d) * Math.cos(sum)
    + (1.875 * n ** 2 + 1.875 * n ** 3) * Math.sin(2 * d) * Math.cos(2 * sum) - (35 / 24) * n ** 3 * Math.sin(3 * d) * Math.cos(3 * sum));
  const [sin, cos, tan2, l] = [Math.sin(phi), Math.cos(phi), Math.tan(phi) ** 2, lambda - lambda0];
  return [400_000 + nu * cos * l + (nu / 6) * cos ** 3 * (nu / rho - tan2) * l ** 3,
    m - 100_000 + (nu / 2) * sin * cos * l ** 2 + (nu / 24) * sin * cos ** 3 * (5 - tan2 + 9 * eta) * l ** 4];
}

// The names of the 10, 5 and 1 km squares a point is in, such as { ten: "HU32", five: "HU32SW", one: "HU3127" }.
export function britishSquares(point) {
  const [east, north] = britishGrid(point);
  const letters = "ABCDEFGHJKLMNOPQRSTUVWXYZ"; // no I
  const [e, n] = [Math.floor(east / 100_000) + 10, Math.floor(north / 100_000) + 5]; // counted from the corner of square V
  const big = letters[(4 - Math.floor(n / 5)) * 5 + Math.floor(e / 5)];
  const small = letters[(4 - (n % 5)) * 5 + (e % 5)];
  const digit = (value, unit) => Math.floor(value / unit) % 10;
  const ten = `${big}${small}${digit(east, 10_000)}${digit(north, 10_000)}`;
  const one = `${big}${small}${digit(east, 10_000)}${digit(east, 1000)}${digit(north, 10_000)}${digit(north, 1000)}`;
  return { ten, one, five: `${ten}${digit(north, 1000) < 5 ? "S" : "N"}${digit(east, 1000) < 5 ? "W" : "E"}` };
}

const SCOTLAND = [ // folder, name of the survey, its year if known, and the size of its files
  ["coastal/coastal-2025-2026/KIND", "Coastal survey 2025 to 2026", "2025", "one"],
  ["national-lidar-programme/KIND", "National lidar programme", null, "one"],
  ["orkney-islands-council-23/KIND", "Orkney 2023", "2023", "one"],
  ["outer-hebrides/2019/KIND/25cm", "Outer Hebrides 2019, 25 cm", "2019", "one"],
  ["outer-hebrides/2019/KIND/50cm", "Outer Hebrides 2019, 50 cm", "2019", "one"],
  ...[6, 5, 4, 3].map((phase) => [`phase-${phase}/KIND`, `Phase ${phase}`, null, "five"]),
  ...[2, 1].map((phase) => [`phase-${phase}/KIND`, `Phase ${phase}`, null, "ten"]),
];
async function searchScotland(bounds, provider) {
  const squares = britishSquares(middle(bounds));
  const server = "https://srsp-open-data.s3.eu-west-2.amazonaws.com";
  const found = await Promise.all(SCOTLAND.flatMap(([folder, name, year, size]) =>
    [["dtm", GROUND], ["dsm", SURFACE]].map(async ([kind, meaning]) => {
      const start = `lidar/${folder.replace("KIND", kind)}/27700/gridded/${squares[size]}_`;
      const list = await (await ask(`${server}/?list-type=2&max-keys=5&prefix=${encodeURIComponent(start)}`, provider)).text();
      const file = list.match(/<Key>([^<&]+\.tif)<\/Key>/)?.[1];
      return file && { year, label: `${name} · ${meaning}`, url: `${server}/${file}` };
    })));
  return found.filter(Boolean);
}

// -------------------------------------------------------------------------------------------

// where is the outline to check. credit is what the licence asks us to show.
export const PROVIDERS = [
  { name: "Natural Resources Canada", place: "Canada", where: "canada", heights: "CGVD2013", search: searchCanada,
    credit: "Contains information licensed under the Open Government Licence – Canada" },
  { name: "USGS", place: "the United States", where: "unitedStates", heights: "NAVD88", search: searchUnitedStates,
    credit: "U.S. Geological Survey, public domain" },
  { name: "Scottish Remote Sensing Portal", place: "Scotland", where: "scotland", heights: "Ordnance Datum Newlyn", search: searchScotland,
    credit: "Crown copyright Scottish Government and others, Open Government Licence v3.0" },
  { name: "PDOK", place: "the Netherlands", where: "netherlands", heights: "NAP",
    search: layers([coverage(NETHERLANDS, "dtm_05m"), HALF, GROUND], [coverage(NETHERLANDS, "dsm_05m"), HALF, SURFACE]),
    credit: "Actueel Hoogtebestand Nederland (AHN), public domain" },
  { name: "Digitaal Vlaanderen", place: "Flanders", where: "flanders", heights: "TAW",
    search: layers(...[["DHMVII_DTM_1m", GROUND], ["DHMVII_DSM_1m", SURFACE]].map(([name, meaning]) =>
      [coverage(FLANDERS, name), { epsg: 31370, cell: 1 }, meaning])),
    credit: "Digitaal Hoogtemodel Vlaanderen II, agentschap Digitaal Vlaanderen" },
  { name: "IGN", place: "France", where: "france", heights: "NGF-IGN69 (IGN78 in Corsica)",
    search: layers([FRANCE("MNT"), LAMBERT_93, GROUND], [FRANCE("MNS"), LAMBERT_93, SURFACE]),
    credit: "IGN LiDAR HD, Licence Ouverte 2.0" },
  { name: "LGLN", place: "Lower Saxony", where: "lowerSaxony", heights: "DHHN2016", search: searchLowerSaxony,
    credit: "LGLN Niedersachsen, CC BY 4.0" },
  { name: "GeoBasis-DE/M-V", place: "Mecklenburg-Vorpommern", where: "mecklenburg", heights: "DHHN2016",
    search: layers([coverage("https://www.geodaten-mv.de/dienste/dgm_wcs", "mv_dgm"), { epsg: 25833, cell: 1 }, GROUND],
      [coverage("https://www.geodaten-mv.de/dienste/dom_wcs", "mv_dom1"), { epsg: 25833, cell: 1 }, SURFACE]),
    credit: "© GeoBasis-DE/M-V 2026, CC BY 4.0" },
  { name: "Kartverket", place: "Norway", where: "norway", heights: "NN2000",
    search: layers([NORWAY("dtm"), { epsg: 25833, cell: 1 }, GROUND], [NORWAY("dom"), { epsg: 25833, cell: 1 }, SURFACE]),
    credit: "Kartverket, CC BY 4.0" },
  { name: "Estonian Land and Spatial Development Board", place: "Estonia", where: "estonia", heights: "EH2000",
    search: layers([coverage("https://teenus.maaamet.ee/ows/wcs-dtm", "dtm-1"), { epsg: 3301, cell: 1 }, GROUND]),
    credit: "Republic of Estonia Land and Spatial Development Board" },
  { name: "swisstopo", place: "Switzerland", where: "switzerland", heights: "LN02", search: searchSwitzerland,
    credit: "© swisstopo" },
  { name: "Land Information New Zealand", place: "New Zealand", where: "newZealand", heights: "NZVD2016", search: searchNewZealand,
    credit: "Toitū Te Whenua Land Information New Zealand, CC BY 4.0" },
];

export const providersAt = (point) => PROVIDERS.filter(({ where }) => inside(OUTLINES[where], point));

// Returns every source found, newest first, and the providers that could not be reached. Only providers
// that cover the place are contacted.
export async function searchTerrain(bounds) {
  const near = providersAt(middle(bounds));
  const answers = await Promise.allSettled(near.map(({ name, search }) => search(bounds, name)));
  const sources = answers.flatMap(({ value = [] }, i) => value.map((source) => ({
    ...source, provider: near[i].name, credit: near[i].credit, height_reference: near[i].heights,
    label: `${source.year ?? "–"} · ${near.length > 1 ? `${near[i].place} · ` : ""}${source.label}`,
  })));
  return {
    // A catalogue must not be able to send the browser somewhere else.
    sources: sources.filter(({ url }) => knownHost(url)).sort((a, b) => (b.year ?? "0").localeCompare(a.year ?? "0")),
    failed: near.filter((_, i) => answers[i].status === "rejected").map(({ name }) => name),
    asked: near.map(({ name }) => name),
  };
}
