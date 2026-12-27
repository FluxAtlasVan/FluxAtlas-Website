// Unpacks LAZ, the compressed kind of LAS, so that everything after it only has to know LAS.
// The browser's Python has no package for this. laz-perf is a small one in WebAssembly, fetched only when needed.

const LARGEST = 2e9; // bytes, unpacked
const PART = 16_777_216; // bytes handed over at a time, so that memory holds little more than the packed file

async function loadLazPerf() {
  const here = new URL("./laz-perf/", import.meta.url);
  const [{ default: create }, wasm] = await Promise.all([import(`${here}laz-perf.mjs`), fetch(`${here}laz-perf.wasm`)]);
  return create({ wasmBinary: await wasm.arrayBuffer() });
}

let lazPerf; // once

// Gives back any other file as it is. { las } or { refused }.
export async function unpacked(file, load = loadLazPerf) {
  const head = await file.slice(0, 375).arrayBuffer();
  const view = new DataView(head);
  const isLas = head.byteLength >= 227 && String.fromCharCode(...new Uint8Array(head, 0, 4)) === "LASF";
  if (!isLas || !(view.getUint8(104) & 0x80)) return { las: file };

  const minor = view.getUint8(25);
  const start = view.getUint32(96, true);
  const size = view.getUint16(105, true);
  const count = minor >= 4 ? Number(view.getBigUint64(247, true)) : view.getUint32(107, true);
  const damaged = { refused: "The LAZ file is damaged or incomplete. Export it again, or export it as LAS." };
  if (!count || !size || start >= file.size) return damaged;
  if (count * size > LARGEST) return { refused: "The LAZ file is too large to unpack in a browser. Export a smaller part, or thin it out." };

  lazPerf ??= load().catch((error) => { lazPerf = undefined; throw error; });
  const laz = await lazPerf;
  const packed = laz._malloc(file.size);
  const point = laz._malloc(size);
  const reader = new laz.LASZip();
  const parts = [];
  try {
    laz.HEAPU8.set(new Uint8Array(await file.arrayBuffer()), packed);
    reader.open(packed, file.size);
    if (reader.getCount() !== count || reader.getPointLength() !== size) return damaged;
    const perPart = Math.floor(PART / size);
    for (let done = 0; done < count; done += perPart) {
      const some = Math.min(perPart, count - done);
      const bytes = new Uint8Array(some * size);
      for (let i = 0; i < some; i++) {
        reader.getPoint(point);
        bytes.set(laz.HEAPU8.subarray(point, point + size), i * size);
      }
      parts.push(new Blob([bytes]));
    }
  } catch {
    return damaged; // laz-perf throws numbers, which say nothing
  } finally {
    reader.delete();
    laz._free(point);
    laz._free(packed);
  }

  // The same header and notes, without the mark that says the points are packed.
  const front = await file.slice(0, start).arrayBuffer();
  const about = new DataView(front);
  about.setUint8(104, about.getUint8(104) & 0x3f);
  let after = new Blob([]);
  if (minor >= 4 && about.getUint32(243, true)) { // LAS 1.4 can keep notes behind the points, such as the coordinate system
    after = file.slice(Number(about.getBigUint64(235, true)));
    about.setBigUint64(235, BigInt(start + count * size), true);
  }
  return { las: new Blob([front, ...parts, after]) };
}
