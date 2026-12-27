// Where a drone photo belongs on another picture of the same ground, taken months or years before or after.
// It finds a shift, a turn and a size. Nothing here touches the page. docs/drone-photos.md says how well it does.
//   1. The direction of edges is compared, not brightness, because light and season differ.
//   2. Only land behind the traced edge is used. The edge itself is what may have moved.
//   3. That land is cut in two stretches, and each finds its own place without the other. If the ground is not the same, or has
//      changed too much, they end up in different places, and the photo is refused.
// photo-match.js does the same job for old aerial photos, which cover more ground, have no turn, and are placed by a shift alone.

import { widened } from "./photo-water.js";

const APART_M = 3; // the halves must agree to this at the middle of the photo
const APART_TURN = 2; // and to this many degrees
const BEHIND_M = 5; // land closer to the edge than this is left out
const STRIP_M = 30; // land closer to water than this is left out while no edge was traced
const LEAST_M2 = 4000;
const LEAST = 0.1; // how alike a half must be to its place, from 0 to 1
const [TURNS, REACH_M] = [30, 60]; // how far the recorded direction and place may be off
const COARSE = 4; // degrees between the turns tried first
const SIZES = [0.97, 1, 1.03];
const OVERLAP = 0.7; // the share of the photo's land that must lie on known land of the picture
const rad = (degrees) => (degrees * Math.PI) / 180;

// The innermost loops below make no small arrays, to save time.

// One row or column of the transform below. It is handed everything it needs, because as an inner function of
// fourier() it made the whole search about 4 times slower in WebKit, Safari's engine (37 s against 9 s).
function transformLine(re, im, start, step, sign, n, cos, sin, swap, r1, i1) {
  for (let k = 0; k < n; k++) { r1[k] = re[start + swap[k] * step]; i1[k] = im[start + swap[k] * step]; }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    const jump = n / size;
    for (let from = 0; from < n; from += size) {
      for (let k = 0; k < half; k++) {
        const c = cos[k * jump];
        const s = sign * sin[k * jump];
        const a = from + k;
        const b = a + half;
        const x = r1[b] * c - i1[b] * s;
        const y = r1[b] * s + i1[b] * c;
        r1[b] = r1[a] - x; i1[b] = i1[a] - y; r1[a] += x; i1[a] += y;
      }
    }
  }
  for (let k = 0; k < n; k++) { re[start + k * step] = r1[k]; im[start + k * step] = i1[k]; }
}

// In-place fast Fourier transform of a square with sides that are a power of 2. re and im: Float64Array, row by row.
export function fourier(n) {
  const [cos, sin] = [0, 1].map((sine) => Float64Array.from({ length: n / 2 }, (_, i) => Math[sine ? "sin" : "cos"]((2 * Math.PI * i) / n)));
  const bits = Math.log2(n);
  const swap = Uint32Array.from({ length: n }, (_, i) => { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); return r; });
  const [r1, i1] = [new Float64Array(n), new Float64Array(n)];
  return (re, im, back = false) => {
    const sign = back ? 1 : -1;
    for (let y = 0; y < n; y++) transformLine(re, im, y * n, 1, sign, n, cos, sin, swap, r1, i1);
    for (let x = 0; x < n; x++) transformLine(re, im, x, n, sign, n, cos, sin, swap, r1, i1);
    if (back) for (let i = 0; i < re.length; i++) { re[i] /= n * n; im[i] /= n * n; }
  };
}

// The mean of the cells around each one, near its middle more than further out. Three running means come close to that for wide
// blurs, at the same cost for any width. Beyond the rim the last cell is repeated.
function wideBlur(from, size, sigma) {
  const reach = Math.round((Math.sqrt(4 * sigma ** 2 + 1) - 1) / 2);
  const share = 1 / (2 * reach + 1);
  let input = from;
  for (const [step, jump] of [[1, size], [size, 1]]) for (let again = 0; again < 3; again++) {
    const out = new Float64Array(input.length);
    for (let j = 0; j < size; j++) {
      const start = j * jump;
      let sum = 0;
      for (let k = -reach; k <= reach; k++) sum += input[start + Math.min(size - 1, Math.max(0, k)) * step];
      for (let i = 0; i < size; i++) {
        out[start + i * step] = sum * share;
        sum += input[start + Math.min(size - 1, i + reach + 1) * step] - input[start + Math.max(0, i - reach) * step];
      }
    }
    input = out;
  }
  return input;
}

function blur(from, size, sigma) {
  const reach = Math.ceil(4 * sigma);
  const weights = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma ** 2)));
  const total = weights.reduce((a, b) => a + b);
  const pass = (input, step, jump) => {
    const out = new Float64Array(input.length);
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
      let sum = 0;
      for (let k = -reach; k <= reach; k++) {
        let at = i + k; // mirrored at the rim
        if (at < 0) at = -at - 1;
        if (at >= size) at = 2 * size - 1 - at;
        sum += weights[k + reach] * input[j * jump + Math.min(size - 1, Math.max(0, at)) * step];
      }
      out[j * jump + i * step] = sum / total;
    }
    return out;
  };
  return pass(pass(from, 1, size), size, 1);
}

// Edge directions of a square picture as two numbers a cell, the sum of their squares, and which cells count. NaN is unknown.
function edges(grey, size) {
  const known = Float64Array.from(grey, (v) => (Number.isNaN(v) ? 0 : 1));
  const [near, plain] = [blur(known, size, 1.2), blur(Float64Array.from(grey, (v) => (Number.isNaN(v) ? 0 : v)), size, 1.2)];
  const smooth = plain.map((v, i) => v / Math.max(near[i], 1e-3));
  const inside = blur(known, size, 3).map((v) => (v > 0.98 ? 1 : 0));
  const [u, v, strong] = [0, 0, 0].map(() => new Float64Array(grey.length));
  const at = (x, y) => smooth[Math.min(size - 1, Math.max(0, y)) * size + Math.min(size - 1, Math.max(0, x))];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    if (!inside[i]) continue;
    const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
    const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
    const square = gx * gx + gy * gy;
    strong[i] = Math.sqrt(square);
    if (square > 1e-18) { u[i] = (gx * gx - gy * gy) / square; v[i] = (2 * gx * gy) / square; }
  }
  const [around, some] = [wideBlur(strong, size, 20), wideBlur(inside, size, 20)];
  const squares = new Float64Array(grey.length);
  for (let i = 0; i < u.length; i++) {
    const weight = Math.min(strong[i] / Math.max(around[i] / Math.max(some[i], 1e-3), 1e-6), 3); // faint edges among faint ones count too
    u[i] *= weight; v[i] *= weight;
    squares[i] = u[i] ** 2 + v[i] ** 2;
  }
  return { u, v, squares, inside };
}

// A square picture turned clockwise about its middle, and enlarged.
export function spin(grey, size, degrees, larger) {
  const out = new Float64Array(grey.length).fill(NaN);
  const [c, s, h] = [Math.cos(rad(degrees)) / larger, Math.sin(rad(degrees)) / larger, size / 2];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const col = c * (x - h) + s * (y - h) + h;
    const row = -s * (x - h) + c * (y - h) + h;
    const x0 = Math.floor(col);
    const y0 = Math.floor(row);
    if (x0 < 0 || y0 < 0 || x0 >= size - 1 || y0 >= size - 1) continue;
    const fx = col - x0;
    const fy = row - y0;
    const i = y0 * size + x0;
    out[y * size + x] = (grey[i] * (1 - fx) + grey[i + 1] * fx) * (1 - fy) + (grey[i + size] * (1 - fx) + grey[i + size + 1] * fx) * fy;
  }
  return out;
}

// Tries turns and sizes of a photo against one picture. Both are squares of the same size and cell, north up, NaN where unknown.
// away: cells beyond which another place counts as another place.
export function matcher(picture, size, reach, away = 8) {
  const n = 2 ** Math.ceil(Math.log2(size + reach + 1));
  const turnOver = fourier(n);
  const wide = (values) => { const out = new Float64Array(n * n); for (let y = 0; y < size; y++) out.set(values.subarray(y * size, (y + 1) * size), y * n); return out; };
  const ready = ({ u, v, squares, inside }) => {
    const [direction, weights] = [[wide(u), wide(v)], [wide(squares), wide(inside)]]; // the second holds two real pictures at once
    turnOver(...direction); turnOver(...weights);
    return { direction, weights };
  };
  const ground = ready(edges(picture, size));
  return (photo, turns, sizes) => {
    const tried = [];
    for (const larger of sizes) for (const turn of turns) {
      const mine = edges(turn || larger !== 1 ? spin(photo, size, turn, larger) : photo, size);
      const enough = OVERLAP * mine.inside.reduce((a, b) => a + b, 0);
      if (enough < 200) continue;
      const { direction, weights } = ready(mine);
      const [both, sums, overlap] = [0, 0, 0].map(() => [new Float64Array(n * n), new Float64Array(n * n)]);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const i = y * n + x;
        const j = ((n - y) % n) * n + ((n - x) % n);
        const ar = direction[0][i], ai = direction[1][i], br = ground.direction[0][i], bi = ground.direction[1][i];
        both[0][i] = br * ar + bi * ai; both[1][i] = bi * ar - br * ai;
        // Each pair of weights holds two real pictures. Their parts at this frequency: s and w of the photo, S and W of the ground.
        const re = weights[0], im = weights[1], Re = ground.weights[0], Im = ground.weights[1];
        const sr = (re[i] + re[j]) / 2, si = (im[i] - im[j]) / 2, wr = (im[i] + im[j]) / 2, wi = (re[j] - re[i]) / 2;
        const Sr = (Re[i] + Re[j]) / 2, Si = (Im[i] - Im[j]) / 2, Wr = (Im[i] + Im[j]) / 2, Wi = (Re[j] - Re[i]) / 2;
        // squares of the photo where the ground is known, and squares of the ground where the photo is known: two real results in one
        const pr = Wr * sr + Wi * si, pi = Wi * sr - Wr * si, qr = Sr * wr + Si * wi, qi = Si * wr - Sr * wi;
        sums[0][i] = pr - qi; sums[1][i] = pi + qr;
        overlap[0][i] = Wr * wr + Wi * wi; overlap[1][i] = Wi * wr - Wr * wi;
      }
      for (const pair of [both, sums, overlap]) turnOver(...pair, true);
      const side = 2 * reach + 1;
      const scores = new Float32Array(side * side).fill(-1);
      let top = 0;
      for (let k = 0; k < scores.length; k++) {
        const dx = (k % side) - reach;
        const dy = Math.floor(k / side) - reach;
        const i = ((dy + n) % n) * n + ((dx + n) % n);
        if (overlap[0][i] >= enough) scores[k] = both[0][i] / Math.sqrt(Math.max(sums[0][i] * sums[1][i], 1e-6));
        if (scores[k] > scores[top]) top = k;
      }
      if (scores[top] > -1) tried.push({ score: scores[top], turn, larger, right: (top % side) - reach, down: Math.floor(top / side) - reach, scores });
    }
    if (!tried.length) return null;
    const { scores: _, ...first } = tried.reduce((a, b) => (b.score > a.score ? b : a));
    // The best that any place further away does, with any turn.
    let next = 0;
    for (const { scores } of tried) for (let k = 0; k < scores.length; k++) {
      if (scores[k] <= next) continue;
      const dx = (k % (2 * reach + 1)) - reach;
      const dy = Math.floor(k / (2 * reach + 1)) - reach;
      if (Math.hypot(dx - first.right, dy - first.down) > away) next = scores[k];
    }
    return { ...first, next };
  };
}

const range = (from, to, step) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);

// Only the land behind an edge, because the edge is what may have moved: a photo that is fitted by its bank shows no erosion.
// edge: [[column, row], …], the traced line. land: a place on the land side of it. behind: cells to stay away from the edge.
export function landOnly(grey, size, { edge, land, behind }) {
  // How far a place is from the line, and on which side. The line goes on straight beyond its ends.
  const from = ([x, y]) => {
    let nearest = [Infinity, 0];
    for (let i = 1; i < edge.length; i++) {
      const [[x0, y0], [x1, y1]] = [edge[i - 1], edge[i]];
      const [dx, dy] = [x1 - x0, y1 - y0];
      const long = Math.hypot(dx, dy);
      if (!long) continue;
      let along = ((x - x0) * dx + (y - y0) * dy) / long ** 2;
      if (i > 1) along = Math.max(0, along);
      if (i < edge.length - 1) along = Math.min(1, along);
      const away = Math.hypot(x - x0 - along * dx, y - y0 - along * dy);
      if (away < nearest[0]) nearest = [away, Math.sign(dx * (y - y0) - dy * (x - x0))];
    }
    return nearest;
  };
  const [, side] = from(land);
  return grey.map((v, i) => {
    if (Number.isNaN(v)) return v;
    const [away, on] = from([i % size, Math.floor(i / size)]);
    return on === side && away >= behind ? v : NaN;
  });
}

// Two stretches of a photo, one after the other along the edge, with the same amount of ground in each.
export function stretches(photo, size, edge) {
  const [[x0, y0], [x1, y1]] = [edge[0], edge.at(-1)];
  const along = (i) => (i % size) * (x1 - x0) + Math.floor(i / size) * (y1 - y0);
  const known = [];
  photo.forEach((v, i) => { if (!Number.isNaN(v)) known.push(along(i)); });
  const middle = known.sort((a, b) => a - b)[known.length >> 1];
  return [1, -1].map((side) => photo.map((v, i) => (side * (along(i) - middle) > 0 ? v : NaN)));
}

// The two halves of a photo's land, one after the other along the line, each find their own place, and must agree.
// Returns { turn, larger, east, north, apart, halves }: how to turn (degrees clockwise), enlarge and move (metres) the photo about
// the middle of the square so that it lies on the picture. Or { refused }.
function agreed(photo, picture, line, { size, cell_m: cell }, onProgress) {
  // Every turn first, then finer ones near the best.
  const search = matcher(picture, size, Math.round(REACH_M / cell), 8 / cell);
  const better = (one, other) => (other && other.score > one.score ? other : one);
  const found = [];
  for (const [i, half] of stretches(photo, size, line).entries()) {
    const first = search(half, range(-TURNS + 2, TURNS - 2, COARSE), [1]);
    onProgress((3 * i + 2) / 6);
    if (!first) return { refused: "too little of the photo's land lies over the other picture" };
    let best = better(first, search(half, [first.turn - 2, first.turn + 2], [1]));
    best = better(best, search(half, [best.turn - 1, best.turn + 1], [1]));
    best = better(best, search(half, [best.turn], SIZES.filter((size) => size !== 1)));
    found.push({ ...best, next: first.next, first: first.score });
    onProgress((3 * i + 3) / 6);
  }
  const [a, b] = found;
  const apart = Math.hypot(a.right - b.right, a.down - b.down) * cell;
  const facts = { apart, halves: found };
  if (found.some(({ score, first, next }) => score < LEAST || first <= next)) return { refused: "too little of the ground looks the same in both", ...facts };
  if (apart > APART_M || Math.abs(a.turn - b.turn) > APART_TURN) return { refused: "two stretches of its land do not agree on where it belongs", ...facts };
  return { turn: (a.turn + b.turn) / 2, larger: (a.larger + b.larger) / 2, east: ((a.right + b.right) / 2) * cell, north: (-(a.down + b.down) / 2) * cell, ...facts };
}

const areaOf = (photo, cell) => photo.reduce((sum, v) => sum + !Number.isNaN(v), 0) * cell ** 2;

// Lines up a photo with a picture by the land behind the edge that was traced on each. photo and picture: size x size cells of
// cell_m, north up. edges: the line on the photo and the one on the picture, and land: a place on land. All as [column, row].
export function fitPhoto(wholePhoto, wholePicture, { size, cell_m: cell, edges: [mine, theirs], land }, onProgress = () => {}) {
  const [photo, picture] = [[wholePhoto, mine], [wholePicture, theirs]].map(([grey, edge]) => landOnly(grey, size, { edge, land, behind: BEHIND_M / cell }));
  const ground = areaOf(photo, cell);
  if (ground < LEAST_M2) return { refused: `the photo shows only ${ground.toFixed(0)} m² of land behind the edge, and about ${LEAST_M2} m² is needed` };
  return agreed(photo, picture, mine, { size, cell_m: cell }, onProgress);
}

// The same before anything was traced. water: 1 where the photo shows water. That, and a strip of land beside it, is left out,
// because the bank is most likely there, and it may have moved.
export function placePhoto(wholePhoto, picture, { size, cell_m: cell, water }, onProgress = () => {}) {
  const near = widened(water, size, size, Math.round(STRIP_M / cell));
  const photo = wholePhoto.map((v, i) => (near[i] ? NaN : v));
  const ground = areaOf(photo, cell);
  if (ground < LEAST_M2) return { refused: `only ${ground.toFixed(0)} m² of its land is more than ${STRIP_M} m from water, and about ${LEAST_M2} m² is needed` };
  return agreed(photo, picture, longWay(photo, size), { size, cell_m: cell }, onProgress);
}

// The direction in which the known part of a photo is longest, as a line. Cut across it, the two halves are the most compact.
function longWay(photo, size) {
  const sum = [0, 0, 0, 0, 0, 0];
  photo.forEach((v, i) => { if (!Number.isNaN(v)) { const [x, y] = [i % size, Math.floor(i / size)]; [1, x, y, x * x, y * y, x * y].forEach((part, k) => { sum[k] += part; }); } });
  const [count, x, y, xx, yy, xy] = sum;
  const angle = Math.atan2(2 * (xy / count - (x * y) / count ** 2), xx / count - (x / count) ** 2 - (yy / count - (y / count) ** 2)) / 2;
  return [[0, 0], [Math.cos(angle), Math.sin(angle)]];
}
