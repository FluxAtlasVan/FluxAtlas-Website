// Lays a drone photo on the map from what the drone wrote into it (photo-details.js). Nothing here touches the page.
// Unless the shape of the ground is given, it is taken to be level, at the height of the take-off point. A place that is higher or
// lower than that is then drawn out of place, by its height difference times how slanted the view of it is.
const LOWEST = 5; // metres above the ground. Below that, the height is too uncertain to work with
const FLATTEST = -15; // degrees. A camera that looks closer to level than this sees too little ground well
const STRAIGHT_DOWN = -85; // degrees, and steeper
const TILT_ERROR = 1; // degrees that the recorded tilt may be off by
const FARTHEST_M = 15; // ground that such an error would move by more than this is left out
const GPS_M = 5; // how far off a drone's own position can be, about 95 times in 100, without correction signals
const MOST = 2400; // pixels along the longer side of the result
const HALF_WORLD = 20037508.342789244; // metres, in web map coordinates
const rad = (degrees) => (degrees * Math.PI) / 180;
const refuse = (refused) => ({ refused });

export const metresPerDegree = (lat) => [111412.84 * Math.cos(rad(lat)) - 93.5 * Math.cos(3 * rad(lat)),
  111132.92 - 559.82 * Math.cos(2 * rad(lat)) + 1.175 * Math.cos(4 * rad(lat))];

// Where the photo's right, its bottom and its middle point to, each as [east, north, up].
export function directions({ yaw, pitch, roll = 0 }) {
  const [sy, cy, sp, cp, sr, cr] = [Math.sin(rad(yaw)), Math.cos(rad(yaw)), Math.sin(rad(pitch)), Math.cos(rad(pitch)), Math.sin(rad(roll)), Math.cos(rad(roll))];
  const ahead = [sy * cp, cy * cp, sp];
  const level = [cy, -sy, 0];
  const below = [ahead[1] * level[2] - ahead[2] * level[1], ahead[2] * level[0] - ahead[0] * level[2], ahead[0] * level[1] - ahead[1] * level[0]];
  return { right: level.map((v, i) => v * cr + below[i] * sr), down: below.map((v, i) => v * cr - level[i] * sr), ahead };
}

// The directions to use. For a camera that looks straight down, a DJI drone writes a camera direction that can be far off: up to 33
// degrees in 19 photos that we could check, against 8 for the direction of the drone itself. See docs/drone-photos.md.
// If the two differ by more than 45 degrees, the camera may really have been turned, so then its own direction is kept.
export function looking(details) {
  const { pitch, craft } = details;
  if (pitch > STRAIGHT_DOWN || craft === undefined) return details;
  const { down } = directions(details);
  const top = (Math.atan2(-down[0], -down[1]) * 180) / Math.PI; // where the top of the photo points
  const apart = Math.abs(((top - craft + 540) % 360 + 360) % 360 - 180);
  return apart <= 45 ? { ...details, yaw: craft, roll: 0 } : details;
}

// Why a photo cannot be placed, or null.
export function cannotPlace({ refused, lat, lng, above, yaw, pitch, focal, turned }, ground = 0) {
  if (refused) return refused;
  if (lat === undefined || lng === undefined || (!lat && !lng)) return "The photo does not say where it was taken. Apps that send photos often take that out, so use the file straight from the drone's memory card.";
  if (above === undefined || yaw === undefined || pitch === undefined) return "The photo does not say how high the camera was and which way it looked. Drones from DJI write that down. Most phones do not.";
  if (!focal) return "The photo does not say how wide the camera sees.";
  if (turned) return "The photo has been turned since it was taken, so its directions are no longer right.";
  if (above - ground < LOWEST) return `The camera was only ${(above - ground).toFixed(0)} m above the ground, by its own record. At least ${LOWEST} m is needed.`;
  if (pitch > FLATTEST) return "The camera looked too close to level. Point it at least 15° down, or better straight down.";
  return null;
}

// Metres east and north of the camera where a pixel meets the ground, or null when it is too far off or in the sky.
function meets({ right, down, ahead }, focal, height, x, y) {
  const [e, n, u] = [0, 1, 2].map((i) => x * right[i] + y * down[i] + focal * ahead[i]);
  if (u >= 0) return null;
  const [east, north] = [(-e / u) * height, (-n / u) * height];
  const slant = (east ** 2 + north ** 2) / height ** 2; // how much further than straight below, squared
  return height * (1 + slant) * rad(TILT_ERROR) <= FARTHEST_M ? [east, north] : null;
}

// The move for layOut that turns and enlarges a photo about a point, and then shifts it. from: that point, in metres east and north
// of the camera. layOut turns about the camera itself.
export function moveAbout([e, n], { turn, larger, east, north }) {
  const [c, s] = [Math.cos(rad(turn)) * larger, Math.sin(rad(turn)) * larger];
  return { turn, larger, east: east + e - (e * c + n * s), north: north + n - (n * c - e * s) };
}

// How the photo is to be drawn: { corners, columns, rows, source(column, row), west, north, cell_m, within_m }, or { refused }.
// west and north: its top left, in metres from the camera.
// corners: [lng, lat] of the drawing's top left, top right, bottom right and bottom left. source gives the photo's pixel for one of
// the drawing's, or null. within_m: about how far off the middle can be. move: { east, north, turn, larger } corrects the record: metres, degrees clockwise, and
// the share by which the camera was higher than it says. shape(east, north): the ground's height there, in metres above or below the
// level that the camera's height is counted from.
export function layOut(details, { ground = 0, move = {}, shape } = {}) {
  const problem = cannotPlace(details, ground);
  if (problem) return refuse(problem);
  const { width, height, lat, lng, above, focal } = details;
  const up = (above - ground) * (move.larger ?? 1);
  const best = looking(details);
  const view = directions({ ...best, yaw: best.yaw + (move.turn ?? 0) });
  const rise = shape ? (e, n) => Math.min(up - LOWEST, shape(e + (move.east ?? 0), n + (move.north ?? 0))) : () => 0;
  const seen = [];
  for (let i = 0; i <= 40; i++) for (let j = 0; j <= 40; j++) {
    const [x, y] = [(i / 40 - 0.5) * width, (j / 40 - 0.5) * height];
    let at = meets(view, focal, up, x, y);
    if (at) at = meets(view, focal, up - rise(...at), x, y); // close enough for how far the photo reaches
    if (at) seen.push(at);
  }
  if (seen.length < 100) return refuse("Too little of the ground in this photo is close enough to place.");
  const range = (axis) => seen.reduce(([low, high], at) => [Math.min(low, at[axis]), Math.max(high, at[axis])], [Infinity, -Infinity]);
  const [[west, east], [south, north]] = [range(0), range(1)];
  const cell = Math.max(up / focal, Math.max(east - west, north - south) / MOST);
  const [columns, rows] = [Math.ceil((east - west) / cell), Math.ceil((north - south) / cell)];
  const [perLng, perLat] = metresPerDegree(lat);
  const place = (e, n) => [lng + (e + (move.east ?? 0)) / perLng, lat + (n + (move.north ?? 0)) / perLat];
  const { right, down, ahead } = view;
  const source = (column, row) => {
    const [e, n] = [west + (column + 0.5) * cell, north - (row + 0.5) * cell];
    const below = up - rise(e, n); // the camera's height above this place
    const deep = e * ahead[0] + n * ahead[1] - below * ahead[2];
    if (deep <= 0 || below * (1 + (e * e + n * n) / (below * below)) * rad(TILT_ERROR) > FARTHEST_M) return null;
    const x = (focal * (e * right[0] + n * right[1] - below * right[2])) / deep + width / 2;
    const y = (focal * (e * down[0] + n * down[1] - below * down[2])) / deep + height / 2;
    return x >= 0 && y >= 0 && x < width && y < height ? [x, y] : null;
  };
  const middle = meets(view, focal, up, 0, 0) ?? seen[seen.length >> 1];
  const tilt = up * (1 + (middle[0] ** 2 + middle[1] ** 2) / up ** 2) * rad(TILT_ERROR);
  return { corners: [place(west, north), place(east, north), place(east, south), place(west, south)], columns, rows, source, west, north, cell_m: cell, within_m: Math.hypot(GPS_M, 2 * tilt) };
}
