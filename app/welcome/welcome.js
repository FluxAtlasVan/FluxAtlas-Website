// The public page. The workbench is the real app, opened in a frame over this page.
import { fader } from "./fade.js";

const $ = (selector) => document.querySelector(selector);

// The example: numbers come from sample/result.json, which sample/make.py writes.
// The page already holds the same numbers, for the moment before this runs. A test keeps them equal.
const here = (path) => new URL(path, import.meta.url).href; // the page and the app may be in different folders
const { volume, retreat, corners } = await (await fetch(here("sample/result.json"))).json();
const round = (value, step) => (Math.round(value / step) * step).toLocaleString("en-CA");
const figure = (target, value, range) => {
  const small = document.createElement("small");
  small.textContent = ` ± ${range}`;
  target.replaceChildren(value, small);
};
figure($("#retreat"), retreat.mean_m.toFixed(1), `${retreat.range_m.toFixed(1)} m`);
figure($("#volume"), round(-volume.net_m3, 100), `${round(volume.range_m3, 100)} m³`);
$("#slider").addEventListener("input", ({ target }) => $("#compare").style.setProperty("--at", `${target.value}%`));

// The scale bar, from the picture's real width. The picture fills its frame, so a phone sees less of it.
const picture = $("#compare img");
function drawScale() {
  const [[west, north], [east]] = corners;
  const metresWide = (east - west) * 111_320 * Math.cos((north * Math.PI) / 180);
  const { width, height } = $("#compare").getBoundingClientRect();
  const shownWide = Math.max(width, (height * picture.naturalWidth) / picture.naturalHeight);
  const metres = [100, 50, 20, 10].find((m) => (m / metresWide) * shownWide <= width * 0.2) ?? 5;
  $("#example-scale").textContent = `${metres} m`;
  $("#example-scale").style.width = `${(metres / metresWide) * shownWide}px`;
}
picture.decode().then(() => new ResizeObserver(drawScale).observe($("#compare")));

// The left side fades between an aerial photo and the lidar, resting 3 seconds on each. The
// photo's terms are not settled (see web/README.md). Without it, only the lidar shows.
const photo = $("#photo");
const photoFade = fader($("#fade"), (on) => {
  photo.classList.toggle("seen", on);
  $("#left-year").textContent = on ? "Photo, 2020" : "Lidar, 2008";
});
photo.addEventListener("load", () => {
  for (const id of ["photo", "fade", "photo-note", "photo-credit"]) $(`#${id}`).hidden = false;
  photoFade.start();
});
photo.src = here("sample/photo.jpg");

// The workbench ----------------------------------------------------------------------------

const frames = {}; // the examples and "own" are kept apart, so looking at the example never loses work
const titles = { sample: "Example: Cavendish, 2008 and 2020", own: "Your comparison. Files stay on this computer.",
  undercut: "Example: a made-up undercut bank in 3D. Not a real place" };
const pages = { sample: "../index.html?sample=cavendish", undercut: "../index.html?sample=undercut", own: "../index.html" };
let cameFrom;

function frameFor(kind) {
  if (!frames[kind]) {
    const frame = document.createElement("iframe");
    frame.title = "FluxAtlas workbench";
    frame.src = here(pages[kind]);
    frame.ready = new Promise((resolve) => {
      window.addEventListener("message", ({ origin, source, data }) => {
        if (origin === location.origin && source === frame.contentWindow && data === "fluxatlas-ready") resolve();
      });
    });
    $("#workbench").append(frame);
    frames[kind] = frame;
  }
  return frames[kind];
}

// Shows one workbench and hides the others.
function bringForward(kind) {
  const chosen = frameFor(kind);
  for (const frame of Object.values(frames)) frame.hidden = frame !== chosen;
  return chosen;
}

// Keep the braces. Safari's engine drops a function whose last act is a call, and then says that the message came from the
// workbench itself, which the workbench ignores.
const tell = (frame, message) => frame.ready.then(() => { frame.contentWindow.postMessage(message, location.origin); });

// Loads the visitor's workbench out of sight, at the place they are looking at. Returns a way to stop.
// It cannot simply be hidden, because the map needs a size to start.
function prepareWorkbench() {
  bringForward("own");
  $("#workbench").classList.add("preparing");
  $("#workbench").inert = true;
  $("#workbench").hidden = false;
  return () => { $("#workbench").hidden = true; endPreparing(); };
}
function endPreparing() {
  $("#workbench").classList.remove("preparing");
  $("#workbench").inert = false;
}
const workbenchOpen = () => !$("#workbench").hidden && !$("#workbench").classList.contains("preparing");

// more can hold: surveys (compare two public ones, with no file), compare3d, survey (files), search (look for public terrain), view (the place to
// open at), and fromPage (view is not where the globe was).
function openWorkbench(kind, files = [], more = {}) {
  cameFrom = document.activeElement;
  const frame = bringForward(kind);
  $("#workbench").classList.toggle("fading", Boolean(more.view)); // from the globe it fades in
  endPreparing();
  $("#workbench-title").textContent = titles[kind];
  $("#close").textContent = more.view && !more.fromPage ? "← Back to the globe" : "← Back to the page";
  $("#workbench").hidden = false;
  document.body.classList.add("locked");
  $("#close").focus();
  const { view = { center: null }, ...rest } = more;
  if (kind === "own") tell(frame, { fluxatlasView: view, surveys: more.surveys === true });
  if (files.length) tell(frame, { fluxatlasFiles: files, ...rest });
}

function closeWorkbench() {
  $("#workbench").hidden = true;
  document.body.classList.toggle("locked", $("#globe").classList.contains("exploring"));
  cameFrom?.focus({ preventScroll: true });
}

$("#close").addEventListener("click", closeWorkbench);
// A shore that public lidar shows moving back, 2008 to 2020. See docs/two-surveys.md.
$("#try-surveys").addEventListener("click", () =>
  openWorkbench("own", [], { surveys: true, fromPage: true, view: { center: [-63.2955, 46.4609], zoom: 16 } }));
for (const button of document.querySelectorAll("[data-open]")) {
  button.addEventListener("click", () => openWorkbench(button.dataset.open));
}

// Your files -------------------------------------------------------------------------------

function take(list) {
  const files = [...list];
  const project = files.length > 0 && files.every(({ name }) => /\.fluxatlas$/i.test(name));
  const scans = files.length > 0 && files.length <= 2 && files.every(({ name }) => /\.la[sz]$/i.test(name));
  $("#drop-message").textContent = project || scans ? ""
    : "Please choose one or two .las or .laz files, or .fluxatlas projects of one site.";
  if (project || scans) openWorkbench("own", files);
}

// The 3D box needs two scans. Some people will add them one at a time.
let waiting = [];
function takePair(list) {
  const files = [...waiting, ...list];
  const scans = files.every(({ name }) => /\.la[sz]$/i.test(name));
  const ready = scans && files.length === 2;
  waiting = scans && files.length === 1 ? files : [];
  $("#drop-3d-message").textContent = ready ? "" : waiting.length
    ? `${files[0].name} is ready. Now add the scan from the other day.` : "Please choose two .las or .laz files.";
  if (ready) openWorkbench("own", files, { compare3d: true });
}

$("#files-3d").addEventListener("change", ({ target }) => { takePair(target.files); target.value = ""; });
$("#files").addEventListener("change", ({ target }) => { take(target.files); target.value = ""; });
// On a slow connection someone can choose a file before this code has arrived.
for (const box of ["#files-3d", "#files"]) if ($(box).files.length) $(box).dispatchEvent(new Event("change"));
// Dropping anywhere works, and a missed drop does not make the browser leave the page.
function light(box) { for (const id of ["drop", "drop-3d"]) $(`#${id}`).classList.toggle("over", id === box); }
const under = (event) => (event.target.closest?.("#drop-3d") ? "drop-3d" : "drop");
window.addEventListener("dragover", (event) => { event.preventDefault(); light(under(event)); });
window.addEventListener("dragleave", (event) => { if (!event.relatedTarget) light(); });
window.addEventListener("drop", (event) => {
  event.preventDefault();
  light();
  if (event.dataTransfer.files.length) (under(event) === "drop-3d" ? takePair : take)(event.dataTransfer.files);
});

// The globe --------------------------------------------------------------------------------

const globe = $("#globe");
new IntersectionObserver(([entry]) => $("#header").classList.toggle("dark", entry.isIntersecting),
  { rootMargin: "-30px 0px -95% 0px" }).observe(globe);
// Loaded only when it is nearly in view, because it contacts the map providers.
new IntersectionObserver(async ([entry], observer) => {
  if (!entry.isIntersecting) return;
  observer.disconnect();
  const { startGlobe } = await import("./globe.js");
  startGlobe({ openWorkbench, prepareWorkbench, workbenchOpen });
}, { rootMargin: "60% 0px" }).observe(globe);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#workbench").hidden) closeWorkbench();
});
