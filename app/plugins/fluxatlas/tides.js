// How high the tide stood at a place and time, from the tide model EOT20 (DGFI-TUM, CC BY 4.0). It is a prediction: storms,
// wind and rivers are not in it. Nothing here touches the page, so it can be tested without a browser.
const RAD = Math.PI / 180;

// The parts of a tide, in the order of the files that scripts/make_tides.py writes. angle: how the sun (h), the moon (s) and
// its nearest point (p) drive it, in degrees, t being 15 degrees an hour. swing: the slow change over 18.6 years, as the
// moon's path tilts (n): how much larger it is, and how many degrees ahead. Doodson's short formulas.
const moon = { larger: (n) => 1 - 0.037 * Math.cos(n), ahead: (n) => -2.1 * Math.sin(n) };
const slow = { larger: (n) => 1.009 + 0.187 * Math.cos(n), ahead: (n) => 10.8 * Math.sin(n) };
const sun = { larger: () => 1, ahead: () => 0 };
export const PARTS = [
  { name: "M2", angle: ({ t, s, h }) => 2 * (t - s + h), ...moon },
  { name: "S2", angle: ({ t }) => 2 * t, ...sun },
  { name: "N2", angle: ({ t, s, h, p }) => 2 * t - 3 * s + 2 * h + p, ...moon },
  { name: "K2", angle: ({ t, h }) => 2 * (t + h), larger: (n) => 1.024 + 0.286 * Math.cos(n), ahead: (n) => -17.7 * Math.sin(n) },
  { name: "K1", angle: ({ t, h }) => t + h + 90, larger: (n) => 1.006 + 0.115 * Math.cos(n), ahead: (n) => -8.9 * Math.sin(n) },
  { name: "O1", angle: ({ t, s, h }) => t - 2 * s + h + 270, ...slow },
  { name: "P1", angle: ({ t, h }) => t - h + 270, ...sun },
  { name: "Q1", angle: ({ t, s, h, p }) => t - 3 * s + h + p + 270, ...slow },
  { name: "M4", angle: ({ t, s, h }) => 4 * (t - s + h), larger: (n) => moon.larger(n) ** 2, ahead: (n) => 2 * moon.ahead(n) },
];

// constants: for each part [metres, degrees behind Greenwich]. Returns metres above average sea level.
export function tideAt(constants, when) {
  const time = new Date(when);
  const centuries = (time - Date.UTC(2000, 0, 1, 12)) / 86_400_000 / 36_525;
  const sky = {
    t: 15 * ((time - Date.UTC(time.getUTCFullYear(), time.getUTCMonth(), time.getUTCDate())) / 3_600_000),
    s: 218.3165 + 481_267.8813 * centuries,
    h: 280.4661 + 36_000.7698 * centuries,
    p: 83.3532 + 4_069.0137 * centuries,
  };
  const n = (125.0445 - 1_934.1363 * centuries) * RAD;
  return PARTS.reduce((sum, { angle, larger, ahead }, i) =>
    sum + constants[i][0] * larger(n) * Math.cos((angle(sky) + ahead(n) - constants[i][1]) * RAD), 0);
}

// The model at a place ------------------------------------------------------------------------
const MADE = "/tide-tiles"; // in the website's repository. scripts/make_tides.py makes them
const CELL = 0.125; // degrees
const FURTHEST_KM = 25; // further from the model's nearest sea than this, a place is inland or far up a river
const NUMBERS = 2 + 2 * PARTS.length; // for each cell its row and column, then two numbers for each part
// When the model is believed. Found with 313 gauges in the United States and tried on 320 others, see docs/through-the-years.md.
const CLOSE_KM = 14; // to the nearest cell
const CELLS = 7; // within FURTHEST_KM. In bays and inlets there are fewer
const AGREE = [0.1, 0.06]; // how far the cells around may differ: metres, or a share of the tide's range where that is more
// West, south, east, north: the straits and sounds behind Vancouver Island, where the model has the tide of the ocean outside.
const WRONG = [[-123.9, 46.9, -122, 51], [-125.6, 49.3, -123.9, 51]];

// Roughly from the lowest to the highest tide, in metres.
export const rangeOf = (constants) => 2 * ["M2", "S2", "K1", "O1"].reduce((sum, name) => sum + constants[PARTS.findIndex((part) => part.name === name)][0], 0);

// bytes: one file of scripts/make_tides.py. Returns the constants for tideAt, null when there is no sea near, or "doubtful".
export function nearest(bytes, [lng, lat]) {
  if (WRONG.some(([west, south, east, north]) => lng > west && lng < east && lat > south && lat < north)) return "doubtful";
  const numbers = new Int16Array(bytes);
  const near = [];
  for (let i = 0; i < numbers.length; i += NUMBERS) {
    const north = (numbers[i] * CELL - 90 - lat) * 111.2;
    const east = (((numbers[i + 1] * CELL - lng + 540) % 360) - 180) * 111.2 * Math.cos(lat * RAD);
    const far = Math.hypot(north, east);
    if (far < FURTHEST_KM) near.push({ far, waves: numbers.subarray(i + 2, i + NUMBERS) });
  }
  if (!near.length) return null;
  near.sort((a, b) => a.far - b.far);
  const [{ far, waves }, ...others] = near;
  const constants = PARTS.map((_, k) => {
    const [x, y] = [waves[2 * k] / 1000, waves[2 * k + 1] / 1000]; // mm
    return [Math.hypot(x, y), Math.atan2(y, x) / RAD];
  });
  // How many metres the tides of two cells differ, on average over time.
  const apart = others.slice(0, 8).map((one) => Math.sqrt(one.waves.reduce((sum, value, k) => sum + (value - waves[k]) ** 2, 0) / 2) / 1000).sort((a, b) => a - b);
  const believed = far < CLOSE_KM && near.length >= CELLS && apart[3] < Math.max(AGREE[0], AGREE[1] * rangeOf(constants));
  return believed ? constants : "doubtful";
}

let index;
// The same answers as nearest. It throws when the model could not be read.
export async function constantsAt([lng, lat], signal) {
  const get = async (name) => {
    const response = await fetch(`${MADE}/${name}`, { signal });
    if (!response.ok) throw new Error(`Tides: error ${response.status}`);
    return response;
  };
  index ??= await (await get("index.json")).json();
  const name = `${Math.floor((lat + 90) / 10)}-${Math.floor((((lng + 540) % 360)) / 10)}`;
  return index.files.includes(name) ? nearest(await (await get(`${name}.bin`)).arrayBuffer(), [lng, lat]) : null;
}
