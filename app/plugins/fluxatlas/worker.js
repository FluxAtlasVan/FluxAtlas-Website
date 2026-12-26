// Runs Python away from the page, so the map and buttons keep working.
// In:  { id, command, ...details }
// Out: { id, progress, stage } while working, then { id, result } or { id, error }.
// A result of { refused } means the step cannot be done, with the reason to show.
import { loadPyodide } from "./pyodide/pyodide.mjs";
import { readImage } from "./image.js";
import { searchTerrain } from "./providers.js";
import { readTerrain } from "./terrain.js";

const here = new URL(".", import.meta.url).href;
let python;
let session; // a Session from fluxatlas_session.py
let attempt;
let ready;

async function start() {
  const { modules, laspy } = await (await fetch(`${here}python/files.json`)).json();
  python = await loadPyodide({ indexURL: `${here}pyodide/` });
  await python.loadPackage(["numpy", "scipy", "pyproj", `${here}pyodide/${laspy}`]);
  for (const name of modules) {
    const path = `/app/${name}`;
    python.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
    python.FS.writeFile(path, await (await fetch(`${here}python/${name}`)).text());
  }
  session = python.runPython("import sys; sys.path.insert(0, '/app')\nimport fluxatlas_session\nfluxatlas_session.Session()");
  attempt = python.runPython("fluxatlas_session.attempt");
}

// Calls a Session method and returns plain values.
function call(method, ...details) {
  const bound = session[method];
  // Python's None is JavaScript's undefined. Pyodide turns null into something else.
  const converted = details.map((value) =>
    value === null ? undefined : typeof value === "object" ? python.toPy(value) : value);
  const answer = attempt(bound, ...converted);
  try {
    // Python's None arrives as undefined.
    return answer.toJs({ dict_converter: Object.fromEntries });
  } finally {
    for (const item of [answer, bound, ...converted]) item?.destroy?.();
  }
}

// Makes chosen files readable by Python in place, without copying them into its memory.
// Fixed names, so an odd file name cannot matter.
function mount(folder, files) {
  const path = `/files/${folder}`;
  python.FS.mkdirTree(path);
  try { python.FS.unmount(path); } catch { /* nothing was mounted yet */ }
  const blobs = Object.entries(files).map(([name, data]) => ({ name, data }));
  python.FS.mount(python.FS.filesystems.WORKERFS, { blobs }, path);
  return path;
}

// Swaps a picture's description for one holding a PNG the map can show.
async function withPicture(result) {
  for (const key of ["picture", "baseline_picture"]) {
    if (result[key]) result[key] = await drawn(result[key]);
  }
  return result;
}

async function drawn(picture) {
  const { name, width, height } = picture;
  const pictures = session.pictures;
  const array = pictures.get(name);
  const pixels = array.getBuffer("u8clamped");
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d").putImageData(new ImageData(pixels.data.slice(), width, height), 0, 0);
  for (const item of [pixels, array, pictures]) (item.release ?? item.destroy).call(item);
  return { ...picture, png: await canvas.convertToBlob() };
}

let originals = {}; // role: [{ role, name, path }], for the record kept in a project file

function remember(role, files) {
  originals[role] = files.map(([name, path]) => ({ role, name, ...(path && { path }) }));
}

const commands = {
  async loadScan({ file }) {
    originals = {};
    remember("scan", [[file.name, "/files/scan/scan.las"]]);
    return withPicture(call("load_scan", `${mount("scan", { "scan.las": file })}/scan.las`));
  },
  async firstScan({ file }) {
    remember("baseline", [[file.name, "/files/first/scan.las"]]);
    return withPicture(call("use_first_scan", `${mount("first", { "scan.las": file })}/scan.las`));
  },
  async gridFiles({ grid, header }) {
    remember("baseline", [[grid.name, "/files/grid/grid.bin"], [header.name, "/files/grid/grid.hdr"]]);
    const path = mount("grid", { "grid.bin": grid, "grid.hdr": header });
    return withPicture(call("use_grid_files", `${path}/grid.bin`, `${path}/grid.hdr`));
  },
  // The client's own picture. bounds is the part of the map to show sharply, or null for all of it.
  async image({ file, bounds, swap }) {
    const part = await readImage(file, (epsg) => bounds && call("image_window", epsg, bounds), swap);
    if (part.refused) return part;
    const result = await withPicture(call("show_image", part.pixels, part.rows, part.columns, part.west, part.north,
      part.across, part.down, part.epsg));
    return { ...result, shrunk: part.across > 1.5 * part.sharpest };
  },
  // Places in another coordinate system, as longitude and latitude.
  degrees: ({ epsg, places }) => call("to_degrees", epsg, places),
  search: ({ bounds }) => searchTerrain(bounds),
  // source is a File, or one of the sources that search returned.
  async terrain({ source }) {
    if (source.url) remember("baseline", [[source.url]]);
    else remember("baseline", [[source.name, `${mount("survey", { "survey.tif": source })}/survey.tif`]]);
    const part = await readTerrain(source, (epsg) => call("terrain_window", epsg));
    if (part.refused) return part;
    return withPicture(call("use_terrain", part.heights, part.rows, part.columns, part.west, part.north,
      part.cell, part.epsg, source.height_reference ?? part.vertical ?? "not stated in the terrain file"));
  },
  align: ({ areas }, report) => withPicture(call("align", areas, report)),
  volume: ({ area }) => call("volume", area),
  retreat: ({ line }) => call("retreat", line),
  compare3d: (_, report) => call("compare_3d", report),
  slice3d: ({ line }) => call("slice_3d", line),
  example3d: () => call("example_3d"),
  save: ({ details }) => call("save", details, Object.values(originals).flat()),
  async open({ file }) {
    return withPicture(call("open", `${mount("project", { "a.fluxatlas": file })}/a.fluxatlas`));
  },
};

let queue = Promise.resolve();

self.onmessage = ({ data }) => {
  const { id, command, stage, ...details } = data;
  queue = queue.then(async () => {
    const report = (progress) => self.postMessage({ id, progress, stage });
    try {
      if (!ready) {
        self.postMessage({ id, progress: null, stage: "Starting (slower the first time)" });
        ready = start();
        ready.catch(() => { ready = undefined; }); // let the next attempt start again
      }
      await ready;
      self.postMessage({ id, progress: null, stage });
      const result = await commands[command](details, report);
      self.postMessage({ id, result, memoryMb: python._module.HEAPU8.length / 1e6 });
    } catch (error) {
      self.postMessage({ id, error: String(error?.message ?? error) });
    }
  });
};
