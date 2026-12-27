// Aerial photos that national agencies share, by year where they have several. They show detail of 0.1 to 1 m, and
// the old ones show where the edge was decades ago. A licence that allows any use was checked for each one on
// December 25, 2026; docs/data-sources.md says which services were left out, and why.
import { OUTLINES, inside } from "./areas.js";

const TILES = "{z}/{x}/{y}";
const wms = (server, layer, version = "1.3.0") => `${server}?SERVICE=WMS&VERSION=${version}&REQUEST=GetMap&LAYERS=${layer}` +
  "&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/jpeg";
const wmts = (server, layer, set, style = "", format = "image/jpeg") => `${server}?SERVICE=WMTS&VERSION=1.0.0&REQUEST=GetTile` +
  `&LAYER=${layer}&STYLE=${style}&FORMAT=${format}&TILEMATRIXSET=${set}&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`;

const dutch = (layer) => `https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/${layer}/EPSG:3857/${TILES}.jpeg`;
const french = (layer, format, style = "normal") => wmts("https://data.geopf.fr/wmts", `ORTHOIMAGERY.ORTHOPHOTOS${layer}`, "PM", style, format);
const OLD = "BDORTHOHISTORIQUE"; // the French style for their oldest photos
const spanish = (layer) => wms("https://www.ign.es/wms/pnoa-historico", layer);
const japanese = (layer, type) => `https://cyberjapandata.gsi.go.jp/xyz/${layer}/${TILES}.${type}`;
// The National Air Photo Library's series. It names each year by a day in July. Asked for JPEG, it sends blank pictures.
const canadian = (layer, year) => `${wms("https://datacube.services.geo.ca/ows/aerial", layer).replace("STYLES=", "STYLES=default").replace("jpeg", "png")}&TIME=${year}-07-01T12:00:00Z`;
const series = (place, layer, years) => years.map((year) => [`${place}, ${year}, where flown`, canadian(layer, year), 18]);
const uruguayan = (layer) => wms("https://mapas.ide.uy/geoserver-raster/ows", `ortofotos:${layer}`);

// where is the outline to check. Each photo is [label, address, closest zoom it has]. The first is shown first.
const AGENCIES = [
  { where: "france", credit: "© IGN, Licence Ouverte 2.0", photos: [["France, newest", french(""), 19],
    ["France, 2016 to 2020", french("2016-2020"), 18], ["France, 2011 to 2015", french("2011-2015"), 18],
    ["France, 2006 to 2010", french("2006-2010"), 18], ["France, 2000 to 2005", french("2000-2005"), 18],
    ["France, coast in 2000", french(".COAST2000", "image/png"), 18],
    ["France, 1965 to 1980", french(".1965-1980", "image/png", OLD), 18], ["France, 1950 to 1965", french(".1950-1965", "image/png", OLD), 18]] },
  { where: "spain", credit: "CC BY 4.0 scne.es", photos: [
    ["Spain, newest", wmts("https://www.ign.es/wmts/pnoa-ma", "OI.OrthoimageCoverage", "GoogleMapsCompatible", "default"), 19],
    ...[2020, 2015, 2010, 2005].map((year) => [`Spain, ${year}, where flown`, spanish(`PNOA${year}`), 19]),
    ["Spain, 1981 to 1986, where flown", spanish("Nacional_1981-1986"), 18], ["Spain, 1973 to 1986", spanish("Interministerial_1973-1986"), 18],
    ["Spain, 1956 to 1957", spanish("AMS_1956-1957"), 18]] },
  { where: "netherlands", credit: "Luchtfoto: Beeldmateriaal Nederland, CC BY 4.0", photos: [["Netherlands, newest", dutch("Actueel_orthoHR"), 19],
    ...[2025, 2024, 2023, 2022, 2020, 2019, 2018, 2017, 2016].map((year) => [`Netherlands, ${year}`, dutch(`${year}_ortho25`), 19])] },
  { where: "flanders", credit: "© agentschap Digitaal Vlaanderen", photos: [["Flanders, newest",
    wmts("https://geo.api.vlaanderen.be/OMWRGBMRVL/wmts", "omwrgbmrvl", "GoogleMapsVL", "", "image/png"), 19]] },
  { where: "lowerSaxony", credit: "LGLN (2026), CC BY 4.0", photos: [["Lower Saxony, newest",
    wms("https://opendata.lgln.niedersachsen.de/doorman/noauth/dop_wms", "ni_dop20"), 19]] },
  { where: "mecklenburg", credit: "© GeoBasis-DE/M-V 2026, CC BY 4.0", photos: [["Mecklenburg-Vorpommern, newest",
    wms("https://www.geodaten-mv.de/dienste/adv_dop", "mv_dop"), 19]] },
  { where: "estonia", credit: "Republic of Estonia Land and Spatial Development Board", photos: [["Estonia, newest",
    `https://tiles.maaamet.ee/tm/tms/1.0.0/foto@GMC/${TILES}.jpg`, 18, "tms"]] },
  { where: "portugal", credit: "Direção-Geral do Território", photos: [["Portugal, 2023",
    wms("https://ortos.dgterritorio.gov.pt/wms/ortosat2023", "ortoSat2023-CorVerdadeira"), 18]] },
  { where: "switzerland", credit: "© swisstopo", photos: [["Switzerland, newest",
    `https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/${TILES}.jpeg`, 20]] },
  { where: "austria", credit: "basemap.at, CC BY 4.0", photos: [["Austria, newest",
    "https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/{z}/{y}/{x}.jpeg", 19]] },
  { where: "japan", credit: "Geospatial Information Authority of Japan", photos: [["Japan, newest", japanese("seamlessphoto", "jpg"), 18],
    ["Japan, 1974 to 1978, where flown", japanese("gazo1", "jpg"), 17], ["Japan, 1961 to 1969, where flown", japanese("ort_old10", "png"), 17]] },
  { where: "newBrunswick", credit: "Service New Brunswick, GeoNB Open Data Licence", photos: [["New Brunswick, newest",
    "https://geonb.snb.ca/arcgis/rest/services/GeoNB_Basemap_Imagery/MapServer/export?bbox={bbox-epsg-3857}" +
    "&bboxSR=3857&imageSR=3857&size=256,256&format=jpg&f=image", 19]] },
  ...[["salish", "Vancouver area", "salish", [1982, 1978, 1972, 1967, 1959, 1950]], ["victoria", "Victoria", "victoria", [1950, 1932]],
    ["halifax", "Halifax", "halifax", [1977, 1947]], ["ottawaRiver", "Ottawa River", "ottawa", [2001, 1994, 1973, 1964, 1960, 1950]],
    ["markham", "Markham", "markham", [1974, 1960]], ["regina", "Regina", "regina", [1967, 1947]],
  ].map(([where, place, layer, years]) => ({ where, credit: "National Air Photo Library, Open Government Licence – Canada", photos: series(place, layer, years) })),
  { where: "uruguay", credit: "IDEuy", photos: [["Uruguay, 2019", uruguayan("ORTOFOTOS_2019"), 18], ["Uruguay, 1966", uruguayan("ortofoto_1966"), 17]] },
  { where: "unitedStates", credit: "U.S. Geological Survey, public domain", photos: [["United States, newest",
    "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage?bbox={bbox-epsg-3857}" +
    "&bboxSR=3857&imageSR=3857&size=256,256&format=jpg&f=image", 19]] },
];

export const PHOTOS = AGENCIES.flatMap(({ where, credit, photos }) => photos.map(([label, address, maxzoom, scheme = "xyz"], i) =>
  ({ id: `photo-${where}-${i}`, where, label, credit, address, maxzoom, scheme })));

// What each agency may be asked for. Kept narrow, because the agencies' sites hold other things.
export const PHOTO_HOSTS = [...new Set(PHOTOS.map(({ address }) => address.split(/[?{]/)[0]))];

// Photos of a place, newest first.
export const photosAt = (point) => PHOTOS.filter(({ where }) => inside(OUTLINES[where], point));
// The one to place a client's photo by: recent enough to look like it. Undefined where an agency shares only old ones.
export const recentAt = (point) => photosAt(point).find(({ label }) => /newest$|, 20[12]\d$/.test(label));

const bounds = (rings) => [[0, Math.min], [1, Math.min], [0, Math.max], [1, Math.max]]
  .map(([axis, most]) => most(...rings.flat().map((corner) => corner[axis])));

// For the map: every photo, each its own choice, so that one at a time can be switched on.
export const PHOTO_SOURCES = Object.fromEntries(PHOTOS.map(({ id, where, credit, address, maxzoom, scheme }) =>
  [`map-${id}`, { type: "raster", tileSize: 256, minzoom: 12, maxzoom, scheme, bounds: bounds(OUTLINES[where]), tiles: [address], attribution: credit }]));
export const PHOTO_LAYERS = PHOTOS.map(({ id }) => ({ choice: id, id: `map-${id}`, type: "raster", source: `map-${id}`, minzoom: 12 }));
