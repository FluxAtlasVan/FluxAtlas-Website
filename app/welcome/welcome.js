// The public page. The workbench is the real app, opened in a frame over this page.
import { headStart } from "./head-start.js";
import { fader } from "./fade.js";
import { statusLine } from "../plugins/fluxatlas/map-status.js";

const $ = (selector) => document.querySelector(selector);

// The example: numbers come from sample/result.json, which sample/make.py writes.
// The page already holds the same numbers, for the moment before this runs. A test keeps them equal.
const here = (path) => new URL(path, import.meta.url).href; // the page and the app may be in different folders
const example = fetch(here("sample/result.json")).then((response) => response.json());
const round = (value, step) => (Math.round(value / step) * step).toLocaleString("en-CA");
const figure = (target, value, range) => {
  const small = document.createElement("small");
  small.textContent = ` ± ${range}`;
  target.replaceChildren(value, small);
};
example.then(({ volume, retreat }) => {
  figure($("#retreat"), retreat.mean_m.toFixed(1), `${retreat.range_m.toFixed(1)} m`);
  figure($("#volume"), round(-volume.net_m3, 100), `${round(volume.range_m3, 100)} m³`);
}).catch(() => {}); // the page has the numbers already, and everything else must still work
$("#slider").addEventListener("input", ({ target }) => $("#compare").style.setProperty("--at", `${target.value}%`));

// The scale bar, from the picture's real width. The picture fills its frame, so a phone sees less of it.
const picture = $("#compare img");
function drawScale(corners) {
  const [[west, north], [east]] = corners;
  const metresWide = (east - west) * 111_320 * Math.cos((north * Math.PI) / 180);
  const { width, height } = $("#compare").getBoundingClientRect();
  const shownWide = Math.max(width, (height * picture.naturalWidth) / picture.naturalHeight);
  const metres = [100, 50, 20, 10].find((m) => (m / metresWide) * shownWide <= width * 0.2) ?? 5;
  $("#example-scale").textContent = `${metres} m`;
  $("#example-scale").style.width = `${(metres / metresWide) * shownWide}px`;
}
Promise.all([example, picture.decode()]).then(([{ corners }]) => new ResizeObserver(() => drawScale(corners)).observe($("#compare")))
  .catch(() => { $("#example-scale").hidden = true; });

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
const titles = { sample: "Example: Cavendish, 2008 and 2020", own: "Your comparison",
  undercut: "Example: a made-up undercut bank in 3D. Not a real place" };
const pages = { sample: "../index.html?sample=cavendish", undercut: "../index.html?sample=undercut", own: "../index.html" };
let cameFrom;

// The workbench has its own address, so the browser's Back button leaves it and a reload keeps it. The files in it cannot
// be put in an address, so a reload starts empty (the workbench warns first).
const PLACE = /^#workbench(?:-(sample|undercut))?$/;
const behind = ["#header", "#top", "footer"].map($); // the page behind, out of reach while the workbench covers it
let left; // resolves when the browser has gone back after the workbench was closed by its button
function setAddress(kind) {
  const hash = kind === "own" ? "#workbench" : `#workbench-${kind}`;
  Promise.resolve(left).then(() => {
    if (workbenchOpen() && !frames[kind].hidden && location.hash !== hash) {
      history[history.state?.workbench ? "replaceState" : "pushState"]({ workbench: true }, "", hash);
    }
  });
}
window.addEventListener("popstate", () => {
  if (left) return;
  const [found, kind = "own"] = location.hash.match(PLACE) ?? [];
  if (found) openWorkbench(kind);
  else if (workbenchOpen()) hideWorkbench();
});

function frameFor(kind) {
  if (!frames[kind]) {
    const frame = document.createElement("iframe");
    frame.title = "FluxAtlas workbench";
    frame.src = here(pages[kind]);
    frame.ready = new Promise((resolve) => {
      window.addEventListener("message", ({ origin, source, data }) => {
        if (origin !== location.origin || source !== frame.contentWindow) return;
        if (data === "fluxatlas-ready") { resolve(); frame.started = true; sayOpening(); }
        if (data === "fluxatlas-example-shown" || data === "fluxatlas-example-failed") { frame.example = data.split("-").at(-1); sayOpening(); }
        if (data === "fluxatlas-new") openWorkbench("own");
      });
    });
    $("#workbench").append(frame);
    frames[kind] = frame;
    expect(frame, kind);
  }
  return frames[kind];
}

// The workbench is a few MB, so its bar says when it is still coming, and offers another try when it does not come.
const OPENS_WITHIN_MS = 30_000;
const opening = statusLine($("#workbench-status"), $("#workbench-status-text"), $("#workbench-again"));
const inFront = () => Object.values(frames).find(({ hidden }) => !hidden);
function sayOpening() {
  const frame = inFront();
  if (frame?.started && frame.example === "coming") opening("Loading the example…");
  else if (frame?.started && frame.example === "failed") opening("The example could not be opened.", true);
  else if (!frame || frame.started) opening("");
  else if (frame.late) opening("The workbench has not opened. Check your connection.", true);
  else opening("Opening the workbench…");
}
function expect(frame, kind) {
  frame.late = frame.started = false;
  frame.example = kind === "own" ? null : "coming";
  setTimeout(() => { frame.late = true; sayOpening(); }, OPENS_WITHIN_MS);
}
$("#workbench-again").addEventListener("click", () => {
  const frame = inFront();
  frame.src = frame.src; // loads it again. What was meant for it is still waiting in frame.ready
  expect(frame, frame.example ? "example" : "own");
  sayOpening();
});

// Shows one workbench and hides the others.
function bringForward(kind) {
  const chosen = frameFor(kind);
  for (const frame of Object.values(frames)) frame.hidden = frame !== chosen;
  sayOpening();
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

// more can hold: surveys (compare two public ones, with no file), survey (files), search (look for public terrain), view (the place to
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
  for (const part of behind) part.inert = true;
  $("#close").focus();
  setAddress(kind);
  const { view = { center: null }, ...rest } = more;
  if (kind === "own") tell(frame, { fluxatlasView: view, surveys: more.surveys === true });
  if (files.length) tell(frame, { fluxatlasFiles: files, ...rest });
}

function hideWorkbench() {
  $("#workbench").hidden = true;
  const exploring = $("#globe").classList.contains("exploring");
  for (const part of behind) part.inert = exploring && !part.contains($("#globe")); // as in globe.js
  document.body.classList.toggle("locked", exploring);
  cameFrom?.focus({ preventScroll: true });
}

$("#close").addEventListener("click", () => {
  hideWorkbench();
  if (history.state?.workbench) {
    let done;
    left = new Promise((resolve) => { done = resolve; });
    window.addEventListener("popstate", () => { left = undefined; done(); }, { once: true });
    history.back();
  } else if (PLACE.test(location.hash)) history.replaceState(null, "", location.pathname);
});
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

$("#files").addEventListener("change", ({ target }) => { take(target.files); target.value = ""; });
// On a slow connection someone can choose a file before this code has arrived.
if ($("#files").files.length) $("#files").dispatchEvent(new Event("change"));
// Dropping anywhere works, and a missed drop does not make the browser leave the page.
const light = (on) => $("#drop").classList.toggle("over", on);
window.addEventListener("dragover", (event) => { event.preventDefault(); light(true); });
window.addEventListener("dragleave", (event) => { if (!event.relatedTarget) light(false); });
window.addEventListener("drop", (event) => {
  event.preventDefault();
  light(false);
  if (event.dataTransfer.files.length) take(event.dataTransfer.files);
});

// The globe --------------------------------------------------------------------------------

const globe = $("#globe");
new IntersectionObserver(([entry]) => $("#header").classList.toggle("dark", entry.isIntersecting),
  { rootMargin: "-30px 0px -95% 0px" }).observe(globe);
// Loaded only when it is nearly in view, because it contacts the map providers.
new IntersectionObserver(async ([entry], observer) => {
  if (!entry.isIntersecting) return;
  observer.disconnect();
  const say = statusLine($("#globe-status"), $("#globe-status-text"), $("#globe-again"));
  const explore = $("#explore");
  let early = false; // someone pressed the button before the globe was there
  const press = () => { early = true; say("Loading the globe…"); };
  explore.addEventListener("click", press);
  // A click on the preview does what the button does. The map takes no clicks until then, so they land on the section itself.
  globe.addEventListener("click", ({ target }) => { if (target === globe && !explore.hidden) explore.click(); });
  try {
    const { startGlobe } = await import("./globe.js");
    await startGlobe({ openWorkbench, prepareWorkbench, workbenchOpen });
    explore.removeEventListener("click", press);
    if (early) { say(""); explore.click(); }
  } catch (error) {
    console.error(error);
    explore.removeEventListener("click", press);
    explore.hidden = true;
    say("The globe could not start. Check your connection, or try another browser.", true);
    $("#globe-again").addEventListener("click", () => location.reload()); // a browser may remember that a script failed
  }
}, { rootMargin: "60% 0px" }).observe(globe);

// Someone who came to a place on the globe, or went back to it: the globe loads once it is in view, and opens itself. See globe-address.js.
const toGlobe = () => { if (location.hash.startsWith("#explore/")) globe.scrollIntoView({ behavior: "instant" }); };
window.addEventListener("popstate", toGlobe);
toGlobe();

headStart(here("../"), document.querySelectorAll("[data-open], #try-surveys, #files"), () => Boolean(frames.own || frames.sample || frames.undercut));

// Someone who came straight to the workbench's address, or reloaded it.
const [asked, kind = "own"] = location.hash.match(PLACE) ?? [];
if (asked) openWorkbench(kind);
