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

const frames = {}; // "sample" and "own" are kept apart, so looking at the example never loses work
const titles = { sample: "Example: Cavendish, 2008 and 2020", own: "Your comparison. Files stay on this computer." };
let cameFrom;

function openWorkbench(kind, files = []) {
  cameFrom = document.activeElement;
  for (const frame of Object.values(frames)) frame.hidden = true;
  if (!frames[kind]) {
    const frame = document.createElement("iframe");
    frame.title = "FluxAtlas workbench";
    frame.src = here(kind === "sample" ? "../index.html?sample=cavendish" : "../index.html");
    frame.ready = new Promise((resolve) => {
      window.addEventListener("message", ({ origin, source, data }) => {
        if (origin === location.origin && source === frame.contentWindow && data === "fluxatlas-ready") resolve();
      });
    });
    $("#workbench").append(frame);
    frames[kind] = frame;
  }
  const frame = frames[kind];
  frame.hidden = false;
  $("#workbench-title").textContent = titles[kind];
  $("#workbench").hidden = false;
  document.body.classList.add("locked");
  $("#close").focus();
  if (files.length) frame.ready.then(() => frame.contentWindow.postMessage({ fluxatlasFiles: files }, location.origin));
}

function closeWorkbench() {
  $("#workbench").hidden = true;
  document.body.classList.toggle("locked", $("#globe").classList.contains("exploring"));
  cameFrom?.focus({ preventScroll: true });
}

$("#close").addEventListener("click", closeWorkbench);
for (const button of document.querySelectorAll("[data-open]")) {
  button.addEventListener("click", () => openWorkbench(button.dataset.open));
}

// Your files -------------------------------------------------------------------------------

function take(list) {
  const files = [...list];
  const project = files.length === 1 && /\.fluxatlas$/i.test(files[0].name);
  const scans = files.length > 0 && files.length <= 2 && files.every(({ name }) => /\.las$/i.test(name));
  $("#drop-message").textContent = project || scans ? ""
    : "Please choose one or two .las files, or one .fluxatlas project.";
  if (project || scans) openWorkbench("own", files);
}

$("#files").addEventListener("change", ({ target }) => { take(target.files); target.value = ""; });
// Dropping anywhere works, and a missed drop does not make the browser leave the page.
window.addEventListener("dragover", (event) => { event.preventDefault(); $("#drop").classList.add("over"); });
window.addEventListener("dragleave", (event) => { if (!event.relatedTarget) $("#drop").classList.remove("over"); });
window.addEventListener("drop", (event) => {
  event.preventDefault();
  $("#drop").classList.remove("over");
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
  const { startGlobe } = await import("./globe.js");
  startGlobe({ openWorkbench });
}, { rootMargin: "60% 0px" }).observe(globe);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#workbench").hidden) closeWorkbench();
});
