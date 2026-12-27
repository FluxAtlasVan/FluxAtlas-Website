// Yearly shorelines that two agencies have already worked out from satellites, and how the map draws them.

export const SATELLITE_SHORES = [
  { id: "pacific", label: "Pacific islands, 1999 to 2023", credit: "Digital Earth Pacific Coastlines, CC BY 4.0", years: [1999, 2023],
    covers: ([x, y]) => y > -28 && y < 21 && (x > 131 || x < -124) && !(x > 137 && x < 154 && y < (x < 144.5 ? -9.4 : -12)) }, // not Queensland
  { id: "australia", label: "Australia, 1988 to 2025", credit: "DEA Coastlines, © Commonwealth of Australia (Geoscience Australia), CC BY 4.0",
    years: [1988, 2025], covers: ([x, y]) => x > 112 && x < 154 && y > -44 && y < -9 },
];
const PACIFIC = "https://s3.us-west-2.amazonaws.com/dep-public-data/dep_ls_coastlines/dep_ls_coastlines_0-7-0-55.pmtiles";
const AUSTRALIA = "https://geoserver.dea.ga.gov.au/geoserver/wfs";
export const SHORE_HOSTS = [PACIFIC, AUSTRALIA];
export const COLOURS = [[0, "#fdd9a0"], [0.5, "#e8743b"], [1, "#5b1a6e"]]; // oldest to newest
export const byAge = (value) => ["interpolate", ["linear"], value, ...COLOURS.flat()];
export const CLOSE = 13; // the zoom from which the lines are complete

export const shoresAt = (point) => SATELLITE_SHORES.find(({ covers }) => covers(point)) ?? null;

// Australia's lines and rates inside bounds. It sends the lines of a whole bay, so parts far outside are dropped.
export async function australianShores([west, south, east, north], signal) {
  const ask = async (layer, extra = "") => {
    const response = await fetch(`${AUSTRALIA}?service=WFS&version=1.1.0&request=GetFeature&typeName=dea:${layer}${extra}` +
      `&outputFormat=application/json&srsName=EPSG:4326&bbox=${[west, south, east, north].map((v) => v.toFixed(3))},EPSG:4326&maxFeatures=4000`, { signal });
    if (!response.ok) throw new Error(`error ${response.status}`);
    return response.json();
  };
  const [lines, rates] = await Promise.all([ask("shorelines_annual"),
    ask("rates_of_change", "&propertyName=geom,rate_time,sig_time,se_time,certainty")]);
  const near = ([x, y]) => x > west - 0.02 && x < east + 0.02 && y > south - 0.02 && y < north + 0.02;
  for (const { geometry } of lines.features) {
    if (geometry.type === "MultiLineString") geometry.coordinates = geometry.coordinates.filter((part) => part.some(near));
  }
  return { lines, rates };
}

// One tile of the Pacific's lines, for a map protocol. Its reader is a script, not a module, so it is loaded on first use.
let archive;
export async function pacificTile({ url }, { signal }) {
  const [z, x, y] = url.split("//")[1].split("/").map(Number);
  archive ??= new Promise((resolve, reject) => {
    const open = () => resolve(new window.pmtiles.PMTiles(PACIFIC));
    if (window.pmtiles) return open();
    const script = document.createElement("script");
    script.src = new URL("pmtiles/pmtiles.js", import.meta.url).href;
    script.onload = open;
    script.onerror = () => { archive = undefined; reject(new Error("the shoreline reader could not load")); };
    document.head.append(script);
  });
  const opened = archive;
  const tile = await (await opened).getZxy(z, x, y, signal).catch((error) => {
    if (!signal?.aborted && archive === opened) archive = undefined; // the reader does not recover, so the next try starts a new one
    throw error;
  });
  return { data: tile ? tile.data : new ArrayBuffer(0) };
}

// The map's sources and layers for a place: { sources: { id: source }, layers }. Lines are coloured by age. A dot is the
// agency's own rate, shown only where it calls the rate good: red where the shore moves back, blue where it moves out.
export function shoreLayers({ id, credit, years: [first, last] }, australia) {
  const age = ["/", ["-", ["to-number", ["get", "year"]], first], last - first];
  const [lines, rates] = [`shore-${id}`, id === "pacific" ? `shore-${id}` : `shore-${id}-rates`];
  const from = (name) => (id === "pacific" ? { "source-layer": name } : {});
  return {
    sources: id === "pacific"
      ? { [lines]: { type: "vector", tiles: ["pacific://{z}/{x}/{y}"], maxzoom: 13, attribution: credit } }
      : { [lines]: { type: "geojson", data: australia.lines, attribution: credit }, [rates]: { type: "geojson", data: australia.rates } },
    layers: [
      { id: `${lines}-lines`, type: "line", source: lines, ...from("shorelines_annual"), paint: { "line-color": byAge(age), "line-width": 1.5 } },
      { id: `${lines}-dots`, type: "circle", source: rates, ...from("rates_of_change"), minzoom: CLOSE, filter: ["==", ["get", "certainty"], "good"], paint: {
        "circle-radius": 4, "circle-stroke-width": 1, "circle-stroke-color": "#fff",
        "circle-color": ["interpolate", ["linear"], ["to-number", ["get", "rate_time"]], -2, "#d02f30", 0, "#efefef", 2, "#2370cd"] } },
    ],
  };
}
