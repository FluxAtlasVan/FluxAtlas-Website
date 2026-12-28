// Draws coarse map data without square pixels, and without seams between tiles.
// A tile is worked out a little larger than it is, with what lies next to it. Then every value is averaged over the size of one
// cell of the data, which is what turns squares into even slopes. It adds no detail: a smooth edge is still only as exact as the
// cells it came from. Nothing that is counted or measured uses this.
export const SIZE = 256; // pixels in a tile

// Averages each row, then each column, over width pixels, which need not be whole. Past the edge the last value goes on.
function average(field, side, width) {
  const half = width / 2;
  const sums = new Float64Array(side + 1);
  for (const [step, next] of [[1, side], [side, 1]]) {
    for (let line = 0; line < side; line++) {
      const start = line * next;
      for (let i = 0; i < side; i++) sums[i + 1] = sums[i] + field[start + i * step];
      const [first, last, total] = [field[start], field[start + (side - 1) * step], sums[side]];
      const upTo = (at) => {
        if (at <= 0) return at * first;
        if (at >= side) return total + (at - side) * last;
        const whole = Math.floor(at);
        return sums[whole] + (at - whole) * (sums[whole + 1] - sums[whole]);
      };
      for (let i = 0; i < side; i++) field[start + i * step] = (upTo(i + 0.5 + half) - upTo(i + 0.5 - half)) / width;
    }
  }
}

// field is a Float32Array of side by side pixels, and is changed. cell is the size of one cell of the data in pixels.
// Twice, because once would leave a crease along the middle of every cell. In a photograph nobody sees that, and once is sharper.
export function smooth(field, side, cell, times = 2) {
  for (let i = 0; i < times; i++) average(field, side, cell);
  return field;
}
// How wide a cell of so many metres is, in pixels of a tile.
export const cellPixels = (metres, z, latitude) => (metres * 2 ** z * SIZE) / (40_075_017 * Math.cos((latitude * Math.PI) / 180));
// How many pixels the smoothing reaches.
export const marginFor = (cell) => Math.ceil(cell) + 1;

// The middle size by size pixels.
export function crop(field, side, size = SIZE) {
  const margin = (side - size) / 2;
  if (!margin) return field;
  const out = new Float32Array(size * size);
  for (let j = 0; j < size; j++) out.set(field.subarray((j + margin) * side + margin, (j + margin) * side + margin + size), j * size);
  return out;
}

// Calls put(pixel, data, position) for every pixel of tile z/x/y and margin pixels around it. tile(z, x, y) gives the red, green,
// blue and opacity of a whole tile, or null. From zoom last on there are no tiles, so parts of the last ones are enlarged.
export async function gather({ z, x, y, last, margin }, tile, put) {
  const up = Math.max(0, z - last);
  const [from, side, tiles] = [z - up, SIZE + 2 * margin, 2 ** (z - up)];
  const place = (start) => Array.from({ length: side }, (_, i) => Math.floor((start * SIZE - margin + i) / 2 ** up));
  const [columns, rows] = [place(x), place(y)];
  const spread = (places) => [...new Set(places.map((at) => Math.floor(at / SIZE)))];
  await Promise.all(spread(rows).filter((row) => row >= 0 && row < tiles).flatMap((row) => spread(columns).map(async (column) => {
    const data = await tile(from, ((column % tiles) + tiles) % tiles, row); // the map goes round the world
    if (!data) return;
    for (let j = 0; j < side; j++) {
      const down = rows[j] - row * SIZE;
      if (down < 0 || down >= SIZE) continue;
      for (let i = 0; i < side; i++) {
        const across = columns[i] - column * SIZE;
        if (across >= 0 && across < SIZE) put(j * side + i, data, 4 * (down * SIZE + across));
      }
    }
  })));
}

// Keeps what neighbouring tiles share, and forgets the oldest, and anything that failed.
export function keeper(most) {
  const kept = new Map();
  return (key, make) => {
    let value = kept.get(key);
    kept.delete(key);
    value ??= make().catch((error) => { kept.delete(key); throw error; });
    kept.set(key, value);
    if (kept.size > most) kept.delete(kept.keys().next().value);
    return value;
  };
}

// The red, green, blue and opacity of a picture file, exactly as they are in the file.
export async function pixels(blob, size = SIZE) {
  const picture = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const context = new OffscreenCanvas(size, size).getContext("2d", { willReadFrequently: true });
  context.drawImage(picture, 0, 0, size, size);
  picture.close();
  return context.getImageData(0, 0, size, size).data;
}
export const asPicture = (data, size = SIZE) => createImageBitmap(new ImageData(data, size, size));
export const emptyPicture = () => createImageBitmap(new ImageData(1, 1));

// A tile of a coloured picture, enlarged past the last zoom that exists.
export async function enlarged({ z, x, y, last }, tile) {
  const cell = 2 ** Math.max(0, z - last);
  const margin = marginFor(cell);
  const side = SIZE + 2 * margin;
  const whole = new Uint8ClampedArray(side * side * 4);
  let any = false;
  await gather({ z, x, y, last, margin }, tile, (i, data, at) => {
    if (!data[at + 3]) return;
    any = true;
    for (let k = 0; k < 4; k++) whole[4 * i + k] = data[at + k];
  });
  return any ? asPicture(smoothColours(whole, side, SIZE, cell)) : emptyPicture();
}

// data is side by side pixels of red, green, blue and opacity. Returns the middle size by size of them, smoothed.
export function smoothColours(data, side, size, cell, times) {
  const bands = Array.from({ length: 4 }, () => new Float32Array(side * side));
  for (let i = 0; i < side * side; i++) {
    const opacity = data[4 * i + 3];
    for (let k = 0; k < 3; k++) bands[k][i] = data[4 * i + k] * opacity; // so that clear pixels, which are black, do not darken edges
    bands[3][i] = opacity;
  }
  const [red, green, blue, opacity] = bands.map((band) => crop(smooth(band, side, cell, times), side, size));
  const out = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < opacity.length; i++) {
    if (opacity[i] < 0.5) continue;
    out[4 * i] = red[i] / opacity[i];
    out[4 * i + 1] = green[i] / opacity[i];
    out[4 * i + 2] = blue[i] / opacity[i];
    out[4 * i + 3] = opacity[i];
  }
  return out;
}
