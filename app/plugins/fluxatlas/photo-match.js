// How far one aerial photo is out of place against another of the same ground, taken years apart.
// Old photos can sit 10 m or more from where they should, which looks like erosion. Buildings, roads and field edges have not
// moved, so where most of them agree on a shift, that shift is the photo's error. Nothing here touches the page.
//   1. The direction of edges is compared, not brightness, because light, season and film differ between years.
//   2. Many patches each find their own best shift. Most ground has changed, so only the shift that many agree on counts.
//   3. Each corner of the ground is held back in turn, and must agree with the shift found from the other three. Old photos
//      are often stitched from several, so one corner can be out of place by a different amount.
// docs/photo-placement.md says how well this does.

const PATCH = 192; // pixels across
const STEP = 64; // between patches
const REACH = 40; // the largest shift looked for, in pixels
const TOGETHER_M = 3; // patches this close agree
const PLAIN = 7; // a patch whose brightness varies less than this, of 255, is water or bare
const FEWEST = 24; // patches that must agree
const OVER_CHANCE = 4; // and this many times more than patches that point anywhere would
const FEWEST_IN_CORNER = 8;
const SPAN_M = 500; // the ground that can be compared must reach this far, or its corners say little about the shore beside it
const CORNER_M = 4; // a corner may differ by this much from the rest

function blur(from, width, height, weights) {
  const middle = (weights.length - 1) / 2;
  const pass = (input, along, across, step, jump) => {
    const out = new Float32Array(input.length);
    for (let j = 0; j < across; j++) {
      for (let i = 0; i < along; i++) {
        let sum = 0;
        for (let k = 0; k < weights.length; k++) sum += weights[k] * input[j * jump + Math.min(along - 1, Math.max(0, i + k - middle)) * step];
        out[j * jump + i * step] = sum;
      }
    }
    return out;
  };
  return pass(pass(from, width, height, 1, width), height, width, width, 1);
}

const gaussian = (sigma) => {
  const reach = Math.ceil(3 * sigma);
  const values = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma ** 2)));
  const total = values.reduce((a, b) => a + b);
  return values.map((value) => value / total);
};

// Edge directions as two numbers a pixel. A dark-to-light edge and a light-to-dark one count as the same.
function edges(grey, width, height) {
  const smooth = blur(grey, width, height, gaussian(1.5));
  const [u, v, size] = [0, 0, 0].map(() => new Float32Array(grey.length));
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = (dx, dy) => smooth[(y + dy) * width + x + dx];
      const gx = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1);
      const gy = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1);
      const i = y * width + x;
      const square = gx * gx + gy * gy;
      size[i] = Math.sqrt(square);
      if (square) [u[i], v[i]] = [(gx * gx - gy * gy) / square, (2 * gx * gy) / square];
    }
  }
  const usual = blur(size, width, height, Array(61).fill(1 / 61)); // faint edges among faint ones count as much as strong among strong
  for (let i = 0; i < size.length; i++) {
    const weight = size[i] / (size[i] + usual[i] + 4);
    u[i] *= weight;
    v[i] *= weight;
  }
  return { u, v, width, height };
}

const half = (grey, width, height) => {
  const [w, h] = [width >> 1, height >> 1];
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = 2 * y * width + 2 * x;
      out[y * w + x] = (grey[i] + grey[i + 1] + grey[i + width] + grey[i + width + 1]) / 4;
    }
  }
  return out;
};

// How alike the middle of a patch in a is to b, moved by (dx, dy). From -1 to 1.
function alike(a, b, left, top, across, dx, dy) {
  let [both, one, other] = [0, 0, 0];
  for (let y = top; y < top + across; y++) {
    let i = y * a.width + left;
    let j = (y + dy) * a.width + left + dx;
    for (let x = 0; x < across; x++, i++, j++) {
      both += a.u[i] * b.u[j] + a.v[i] * b.v[j];
      one += a.u[i] * a.u[i] + a.v[i] * a.v[i];
      other += b.u[j] * b.u[j] + b.v[j] * b.v[j];
    }
  }
  return both / Math.sqrt(one * other || 1);
}

function best(a, b, left, top, across, reach, [x0, y0] = [0, 0]) {
  const side = 2 * reach + 1;
  const scores = new Float32Array(side * side);
  let top1 = 0;
  for (let i = 0; i < scores.length; i++) {
    scores[i] = alike(a, b, left, top, across, x0 + (i % side) - reach, y0 + Math.floor(i / side) - reach);
    if (scores[i] > scores[top1]) top1 = i;
  }
  const [i, j] = [top1 % side, Math.floor(top1 / side)];
  if (!i || !j || i === side - 1 || j === side - 1) return null; // the true best is further away
  const peak = (low, middle, high) => (low - high) / (2 * (low - 2 * middle + high) || 1);
  return [x0 + i - reach + peak(scores[top1 - 1], scores[top1], scores[top1 + 1]),
    y0 + j - reach + peak(scores[top1 - side], scores[top1], scores[top1 + side])];
}

function plain(grey, width, left, top) {
  let [sum, squares, blank] = [0, 0, 0];
  for (let y = top; y < top + PATCH; y += 3) {
    for (let x = left; x < left + PATCH; x += 3) {
      const value = grey[y * width + x];
      // Solid black or white. A road or roof can be white too, but is narrower.
      if ((!(value > 0) || value >= 255) && value === grey[y * width + Math.min(x + 12, width - 1)] && value === grey[Math.min(y + 12, (grey.length / width) - 1) * width + x]) blank++;
      sum += value;
      squares += value * value;
    }
  }
  const count = Math.ceil(PATCH / 3) ** 2;
  return blank > count * 0.1 || Math.sqrt(squares / count - (sum / count) ** 2) < PLAIN;
}

const middle = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
};

// The shift that most patches agree on, and which ones. patches: [{ east, north }].
function agreed(patches) {
  const close = ({ east, north }) => patches.filter((other) => Math.hypot(other.east - east, other.north - north) <= TOGETHER_M);
  let group = patches.map(close).reduce((a, b) => (b.length > a.length ? b : a), []);
  let shift = null;
  for (let i = 0; i < 6 && group.length; i++) {
    shift = { east: middle(group.map(({ east }) => east)), north: middle(group.map(({ north }) => north)) };
    group = close(shift);
  }
  return { shift, group };
}

// What every patch of a says about where b lies. a and b: brightness from 0 to 255, north up, the same width, height and metres a pixel.
export function matchPatches(a, b, { width, height, metres }) {
  const [fine, coarse] = [[a, b].map((grey) => edges(grey, width, height)),
    [a, b].map((grey) => edges(half(grey, width, height), width >> 1, height >> 1))];
  const patches = [];
  const inner = PATCH - 2 * REACH;
  for (let top = 0; top + PATCH <= height; top += STEP) {
    for (let left = 0; left + PATCH <= width; left += STEP) {
      if (plain(a, width, left, top) || plain(b, width, left, top)) continue;
      const rough = best(...coarse, (left + REACH) >> 1, (top + REACH) >> 1, inner >> 1, REACH / 2);
      if (!rough) continue;
      const start = rough.map((value) => Math.max(3 - REACH, Math.min(REACH - 3, Math.round(2 * value))));
      const found = best(...fine, left + REACH, top + REACH, inner, 3, start);
      if (found) patches.push({ x: left + PATCH / 2, y: top + PATCH / 2, east: found[0] * metres, north: -found[1] * metres });
    }
  }
  return patches;
}

// The shift of b against a that the patches agree on. Returns { east, north, within, corners, agree, of }: metres that b is
// out of place by, and the most that any corner differed from the other three. Or { refused }.
export function photoShift(patches, metres) {
  const enough = (some, fewest) => {
    const { shift, group } = agreed(some);
    const chance = (some.length * TOGETHER_M ** 2 * Math.PI) / (2 * REACH * metres) ** 2;
    return { shift: group.length >= Math.max(fewest, OVER_CHANCE * chance) ? shift : null, agree: group.length, of: some.length };
  };
  const { shift, ...counts } = enough(patches, FEWEST);
  if (!shift) return { refused: "too little of the ground looks the same in both photos", ...counts };
  const [[x0, wide], [y0, high]] = ["x", "y"].map((axis) => {
    const all = patches.map((patch) => patch[axis]);
    return [(Math.min(...all) + Math.max(...all)) / 2, Math.max(...all) - Math.min(...all)];
  });
  const small = { refused: "the ground that looks the same is all in one small area, so the result cannot be checked", ...counts };
  if (Math.hypot(wide, high) * metres < SPAN_M) return small;
  const corner = ({ x, y }) => (x > x0) + 2 * (y > y0);
  const apart = [0, 1, 2, 3].flatMap((held) => {
    const [one, rest] = [patches.filter((patch) => corner(patch) === held), patches.filter((patch) => corner(patch) !== held)]
      .map((some) => enough(some, FEWEST_IN_CORNER).shift);
    return one && rest ? [Math.hypot(one.east - rest.east, one.north - rest.north)] : [];
  });
  if (apart.length < 2) return small;
  const within = Math.max(...apart);
  if (within > CORNER_M) return { refused: "one part of the photo is out of place by a different amount from the rest", within, ...counts };
  return { ...shift, within, corners: apart.length, ...counts };
}
