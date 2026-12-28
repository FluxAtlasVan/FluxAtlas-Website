// Runs Python away from the page, so the map and buttons keep working.
// In:  { id, command, ...details }
// Out: { id, progress, stage } while working, then { id, result } or { id, error }.
// A result of { refused } means the step cannot be done, with the reason to show.
import { loadPyodide } from "./pyodide/pyodide.mjs";
import { EPSG as ARCTIC, SOUTHERNMOST, findStrips } from "./arctic-strips.js";
import { perYear } from "./history.js";
import { readImage } from "./image.js";
import { unpacked } from "./laz.js";
import { nzPosition } from "./nz-lidar.js";
import { GROUND, pieces, searchTerrain, withNeighbours } from "./providers.js";
import { hasHeights, readTerrain } from "./terrain.js";
import { searchUsCoast } from "./us-coast.js";
import { once, usPosition } from "./us-lidar.js";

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
  for (const key of ["picture", "baseline_picture", "later_picture"]) {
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

// A place in a file's own coordinates, or null when the file cannot be used.
const spotIn = ([longitude, latitude]) => (epsg) => {
  const spot = call("place", epsg, longitude, latitude);
  return Array.isArray(spot) ? spot : null;
};

// Whether a map service has any ground within 10 m of a place.
async function groundAt(source, spot) {
  const [east, north] = spot(source.grid.epsg);
  const { heights } = await readTerrain(source, () => [east - 10, north - 10, east + 10, north + 10]);
  return Boolean(heights?.some(Number.isFinite));
}

// Leaves out the surveys whose files are empty at the place. One that cannot be checked stays in.
async function withHeights(sources, spot) {
  const full = await Promise.all(sources.map(async ({ here }) =>
    (await Promise.all(here.map((file) => hasHeights(file, spot).catch(() => true)))).some(Boolean)));
  return sources.filter((_, i) => full[i]);
}

// Downloads the area from every file of each survey. Returns nothing, or { refused }.
async function loadSurveys(surveys, bounds, report) {
  const window = (epsg) => call("survey_window", epsg, bounds);
  const files = Object.entries(surveys).flatMap(([which, { url, files: urls = [url], grid, height_reference }]) => {
    if (!grid) return urls.map((one) => ({ which, url: one, height_reference }));
    const area = window(grid.epsg);
    return (area.refused ? [area] : pieces(area, grid)).map((piece) => ({ which, url, grid, height_reference, piece }));
  });
  let done = 0;
  const parts = await Promise.all(files.map(async ({ piece, ...file }) => {
    const part = await readTerrain(file, piece ? () => piece : window);
    report(++done / (files.length + 1));
    return { ...file, ...part };
  }));
  // One of several files may only touch the area.
  const useful = parts.filter(({ refused }) => !refused);
  for (const which of Object.keys(surveys)) {
    if (!useful.some((part) => part.which === which)) return parts.find((part) => part.which === which);
  }
  for (const { which, heights, rows, columns, west, north, cell, epsg, height_reference } of useful) {
    const answer = call("load_survey", which, heights, rows, columns, west, north, cell, epsg, height_reference);
    if (answer.refused) return answer;
  }
}

// Downloads the strips around a bluff and hands each to Python as it comes, because all of them at once would fill the memory.
async function loadStrips(strips, window, report) {
  let [done, failed] = [0, 0];
  const queue = [...strips];
  const work = async () => {
    for (let strip = queue.shift(); strip; strip = queue.shift()) {
      try {
        const [ground, mask] = await Promise.all([strip.dem, strip.mask].map((url) => readTerrain({ url }, () => window)));
        if (!ground.refused && !mask.refused) {
          if (ground.epsg !== ARCTIC || ["rows", "columns", "west", "north", "cell"].some((key) => ground[key] !== mask[key])) throw new Error("does not match its mask");
          // 0 is good ground. The rest is water, cloud or the ragged edge of a photo.
          for (let i = 0; i < mask.heights.length; i++) if (mask.heights[i] !== 0) ground.heights[i] = NaN;
          call("add_strip", strip.day, ground.heights, ground.rows, ground.columns, ground.west, ground.north, ground.cell);
        }
      } catch { failed++; }
      report(++done / strips.length);
    }
  };
  await Promise.all([work(), work(), work()]);
  return failed;
}

const commands = {
  async loadScan({ file }) {
    originals = {};
    const { las, refused } = await unpacked(file);
    if (refused) return { refused };
    remember("scan", [[file.name, "/files/scan/original"]]);
    return withPicture(call("load_scan", `${mount("scan", { "scan.las": las, original: file })}/scan.las`));
  },
  async firstScan({ file }) {
    const { las, refused } = await unpacked(file);
    if (refused) return { refused };
    remember("baseline", [[file.name, "/files/first/original"]]);
    return withPicture(call("use_first_scan", `${mount("first", { "scan.las": las, original: file })}/scan.las`));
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
  async search({ bounds: [west, south, east, north] }) {
    const place = [(west + east) / 2, (south + north) / 2];
    const area = call("scan_area");
    const [found, coast] = await Promise.all([
      searchTerrain([west, south, east, north], { forScan: true }),
      searchUsCoast(place, (epsg) => call("survey_window", epsg, area), spotIn(place), GROUND),
    ]);
    // Several surveys may reach into one file's square in the US, New Zealand and Scotland, and many files are empty at the scan. Leave
    // those out.
    const spots = { USGS: usPosition(place), "Land Information New Zealand": nzPosition(place),
      "Scottish Remote Sensing Portal": spotIn(place) };
    const useful = await Promise.all(found.sources.map(({ provider, url, year }) =>
      !spots[provider] || !year || hasHeights(url, spots[provider]).catch(() => true)));
    const sources = [...once(found.sources.filter((_, i) => useful[i])), ...await withHeights(coast.sources, spotIn(place))];
    return { sources, asked: [...found.asked, ...(coast.asked ? ["NOAA"] : [])], failed: [...found.failed, ...(coast.failed ? ["NOAA"] : [])] };
  },
  // For a scan that does not say where it is: where on the map to look for it, and then looking.
  lookNear: ({ place }) => call("look_near", ...place),
  placeScan: (_, report) => withPicture(call("place_scan", report)),
  // source is a File, or one of the sources that search returned.
  async terrain({ source }, report) {
    if (source.files) { // one survey in several files, or in degrees
      remember("baseline", source.files.map((url) => [url]));
      call("new_surveys");
      return (await loadSurveys({ later: source }, call("scan_area"), report)) ?? withPicture(call("use_survey"));
    }
    if (source.url) remember("baseline", [[source.url]]);
    else remember("baseline", [[source.name, `${mount("survey", { "survey.tif": source })}/survey.tif`]]);
    const part = await readTerrain(source, (epsg) => call("terrain_window", epsg));
    if (part.refused) return part;
    return withPicture(call("use_terrain", part.heights, part.rows, part.columns, part.west, part.north,
      part.cell, part.epsg, source.height_reference ?? part.vertical ?? "not stated in the terrain file"));
  },
  // Dated public surveys of the bare ground that really have heights at a place.
  async surveys({ place, bounds }) {
    const [longitude, latitude] = place;
    const [found, coast] = await Promise.all([
      searchTerrain([longitude - 0.001, latitude - 0.001, longitude + 0.001, latitude + 0.001]),
      searchUsCoast(place, (epsg) => call("survey_window", epsg, bounds), spotIn(place), GROUND),
    ]);
    const dated = await Promise.all(found.sources.filter(({ url, year, label }) => url && year && label.includes(GROUND))
      .map((source) => withNeighbours(source, place)));
    dated.push(...coast.sources);
    const full = await Promise.allSettled(dated.map(async ({ url, here: files = [url], grid }) => {
      if (grid) return groundAt({ url, grid }, spotIn(place));
      const answers = await Promise.all(files.map((file) => hasHeights(file, spotIn(place))));
      return answers.some(Boolean);
    }));
    return { asked: [...found.asked, ...(coast.asked ? ["NOAA"] : [])], failed: found.failed,
      sources: once(dated.filter((_, i) => full[i].value)),
      incomplete: coast.failed || full.some(({ status }) => status === "rejected") };
  },
  async compareSurveys({ earlier, later, bounds }, report) {
    originals = {};
    call("new_surveys");
    return (await loadSurveys({ earlier, later }, bounds, report)) ?? withPicture(call("compare_surveys", bounds));
  },
  // Where the bank on a line was in other surveys than the two that were compared. One that fails does not stop the rest.
  async bankHistory({ line, sources, bounds }, report) {
    const answers = [];
    for (const source of sources) {
      report(answers.length / sources.length);
      call("new_surveys");
      const problem = await loadSurveys({ later: source }, bounds, () => {}).catch((error) => ({ refused: `Could not be read. ${error.message}` }));
      answers.push({ source, ...(problem ?? call("measure_another", line, bounds)) });
    }
    call("new_surveys");
    const years = perYear(answers);
    const measured = years.filter(({ refused }) => !refused).map(({ source, ...found }) => found);
    return { years, ...call("clearest_step", measured) };
  },
  // How fast the bluff along a line moves, from all satellite surveys of the place.
  async bluff({ path }, report) {
    const [longitude, latitude] = path[Math.floor(path.length / 2)];
    if (latitude < SOUTHERNMOST) return { refused: "These satellite surveys cover only the far north." };
    const { ready, window } = call("start_bluff", path);
    if (!ready) {
      const strips = await findStrips([longitude, latitude]);
      if (!strips.length) return { refused: "No satellite survey shows this place in summer." };
      const failed = await loadStrips(strips, window, (done) => report(0.6 * done));
      if (failed > strips.length / 4) {
        call("forget_strips");
        return { refused: `${failed} of ${strips.length} satellite surveys could not be downloaded. Try again later.` };
      }
    }
    return call("bluff_trend", path, (done) => report(0.6 + 0.4 * done));
  },
  align: ({ areas, undercut }, report) => withPicture(call("align", areas, report, undercut)),
  volume: ({ area }) => call("volume", area),
  retreat: ({ line }) => call("retreat", line),
  findMoved: () => call("find_moved"),
  followBank: ({ path }) => call("follow_bank", path),
  compare3d: (_, report) => call("compare_3d", report),
  slice3d: ({ line }) => call("slice_3d", line),
  example3d: () => call("example_3d"),
  save: ({ details }) => call("save", details, Object.values(originals).flat()),
  async open({ files }) {
    const folder = mount("project", Object.fromEntries(files.map((file, i) => [`${i}.fluxatlas`, file])));
    const paths = files.map((_, i) => `${folder}/${i}.fluxatlas`);
    return withPicture(paths.length > 1 ? call("open_site", paths) : call("open", paths[0]));
  },
  siteHistory: ({ line }) => call("site_history", line),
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
