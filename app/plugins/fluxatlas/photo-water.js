// Finds open water in a drone photo by itself. Nothing here touches the page.
// Water seen from above is smooth, and holds little red. Made for a photo reduced to about 600 pixels across.
// It was tried on 38 photos of one shore, see docs/drone-photos.md. It can take smooth snow in shade for water, and miss ponds.
export const ACROSS = 600;
const WINDOW = 4; // pixels each way over which smoothness is judged
const ROUGHEST = 0.035; // the spread of brightness there, as a share of the brightness
const REDDEST = 0.93; // red as a share of the brightness
const SMALLEST = 0.004; // share of the photo. Smaller patches are not reported

// The sum of the values up to reach cells away, each way, and how many cells that was.
function sums(values, width, height, reach) {
  const wide = width + 1;
  const total = new Float64Array(wide * (height + 1));
  for (let y = 0; y < height; y++) for (let x = 0, row = 0; x < width; x++) {
    row += values[y * width + x];
    total[(y + 1) * wide + x + 1] = total[y * wide + x + 1] + row;
  }
  return (x, y) => {
    const [left, right, top, bottom] = [Math.max(0, x - reach), Math.min(width, x + reach + 1), Math.max(0, y - reach), Math.min(height, y + reach + 1)];
    return [total[bottom * wide + right] - total[top * wide + right] - total[bottom * wide + left] + total[top * wide + left], (right - left) * (bottom - top)];
  };
}

// Every cell within reach cells of a marked one, in a square around it.
export function widened(mask, width, height, reach) {
  const around = sums(mask, width, height, reach);
  return mask.map((_, i) => (around(i % width, Math.floor(i / width))[0] > 0 ? 1 : 0));
}
const narrowed = (mask, width, height, reach) => widened(mask.map((v) => 1 - v), width, height, reach).map((v) => 1 - v);

// data: RGBA. Returns 1 for water and 0 for the rest, one a pixel.
export function findWater(data, width, height) {
  const cells = width * height;
  const [grey, squares, red] = [0, 0, 0].map(() => new Float64Array(cells));
  for (let i = 0; i < cells; i++) {
    grey[i] = (data[4 * i] + data[4 * i + 1] + data[4 * i + 2]) / 3;
    squares[i] = grey[i] ** 2;
    red[i] = data[4 * i];
  }
  const [greys, spread, reds] = [grey, squares, red].map((values) => sums(values, width, height, WINDOW));
  let mask = new Uint8Array(cells);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [sum, count] = greys(x, y);
    const mean = sum / count;
    const rough = Math.sqrt(Math.max(0, spread(x, y)[0] / count - mean ** 2)) / (mean + 10);
    mask[y * width + x] = rough < ROUGHEST && reds(x, y)[0] / count / (mean + 1) < REDDEST ? 1 : 0;
  }
  for (const [change, reach] of [[narrowed, 2], [widened, 2], [widened, 4], [narrowed, 4]]) mask = change(mask, width, height, reach); // specks go, then holes
  // Only patches that are large enough.
  const seen = new Uint8Array(cells);
  for (let start = 0; start < cells; start++) {
    if (!mask[start] || seen[start]) continue;
    const patch = [start];
    seen[start] = 1;
    for (let k = 0; k < patch.length; k++) {
      const i = patch[k];
      const x = i % width;
      for (const j of [x ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j >= 0 && j < cells && mask[j] && !seen[j]) { seen[j] = 1; patch.push(j); }
      }
    }
    if (patch.length < SMALLEST * cells) for (const i of patch) mask[i] = 0;
  }
  return mask;
}
