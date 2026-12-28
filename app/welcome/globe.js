// The spinning globe, and what public data exists at a place the visitor chooses.
import * as maplibregl from "./maplibre/maplibre-gl.mjs";
import { providersAt, searchTerrain } from "../plugins/fluxatlas/providers.js";
import { RELIEF, SATELLITE, WATER, depth, depthTile, landColours, reliefTile } from "../plugins/fluxatlas/surroundings.js";
import { addBearings } from "./bearings.js";
import { DRIVER_LAYERS, STRENGTH, erosionDrivers } from "./drivers.js";
import { FADE_MS, fader } from "./fade.js";
import { frontFade } from "./front-fade.js";
import { lowGround } from "./low-ground.js";
import { onTop } from "./on-top.js";
import { pictureHistory } from "./history.js";
import { shorelines } from "./shorelines.js";
import { yearsWithHeights } from "./lidar.js";
import { setsAt, usCoastSets } from "../plugins/fluxatlas/us-coast.js";
import { placeSearch } from "../plugins/fluxatlas/find-place.js";
import { waterNear, waterTile } from "../plugins/fluxatlas/water.js";
import { uploadPanel } from "./upload.js";
import { joined, statusLine, watchMap } from "../plugins/fluxatlas/map-status.js";

const $ = (selector) => document.querySelector(selector);
const here = (path) => new URL(path, import.meta.url).href;
const PLACES = {
  aral: { center: [59.6, 45.1], zoom: 6.3 },
  jamuna: { center: [89.72, 24.6], zoom: 9.3 },
};
// Two height maps compared by sample/heights.py. The words say only what those maps support.
const HEIGHTS = {
  montt: { center: [-73.5, -48.36], zoom: 10.1, name: "Jorge Montt Glacier, Chile",
    text: "The ice front drew back and the glacier behind it thinned. Where ice became sea, this counts only the part above the water." },
};
// Pelly Island in 1986 and 2026, compared by sample/delta.py.
const DELTA = { center: [-135.45, 69.617], zoom: 10.6 };
// Muted, so that the water colours stand out.
const LAND = landColours([[0, "#39443c"], [200, "#4b5142"], [800, "#6a614d"], [2000, "#857a6a"], [4000, "#b5b0a8"], [6000, "#dddcda"]]);
// What the status line calls each layer. Their sources have the same names.
const LAYER_NAMES = { earth: "satellite picture", close: "satellite picture", depth: "sea floor", relief: "relief", water: "water change",
  example: "example", montt: "height change", "delta-before": "pictures of the island", "delta-after": "pictures of the island" };
const WATER_OPACITY = ["interpolate", ["linear"], ["zoom"], 12, 1, 15, 0.75]; // clearer up close
const DARK = 0.2; // the Earth under "What drives erosion", or bright ice would look like part of the map
const SITE_ZOOM = 12; // closer than this, a visitor is looking at a site

export async function startGlobe({ openWorkbench, prepareWorkbench, workbenchOpen }) {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const globe = $("#globe");
  const [example, heights, delta] = await Promise.all(["result", "heights", "delta"].map(async (name) =>
    (await fetch(here(`sample/${name}.json`))).json()));
  maplibregl.addProtocol("water", waterTile);
  maplibregl.addProtocol("gem15", reliefTile);
  maplibregl.addProtocol("gebco", depthTile);
  const raster = (tiles, maxzoom, attribution) => ({ type: "raster", tiles: [tiles], tileSize: 256, maxzoom, attribution });
  const map = new maplibregl.Map({
    container: "map", center: [-70, 28], zoom: startZoom(), maxZoom: 18, attributionControl: false,
    style: {
      version: 8,
      projection: { type: "globe" },
      sky: { "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 6, 0] },
      sources: {
        earth: raster("https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg", 8, "NASA Blue Marble"),
        close: SATELLITE,
        depth: depth("dark"),
        relief: RELIEF,
        water: WATER,
        example: { type: "image", url: here("sample/2020.png"), coordinates: example.corners },
      },
      layers: [
        { id: "space", type: "background", paint: { "background-color": "#050b14" } },
        { id: "earth", type: "raster", source: "earth", paint: { "raster-brightness-max": 0.85, "raster-saturation": -0.35, "raster-contrast": 0.1 } },
        { id: "close", type: "raster", source: "close", minzoom: 7, paint: {
          "raster-opacity": ["interpolate", ["linear"], ["zoom"], 7, 0, 9, 1], "raster-brightness-max": 0.8, "raster-saturation": -0.3 } },
        { id: "depth", type: "raster", source: "depth", layout: { visibility: "none" }, paint: {
          "raster-brightness-max": 0.7, "raster-saturation": -0.2 } },
        { id: "relief", type: "color-relief", source: "relief", layout: { visibility: "none" }, paint: { "color-relief-color": LAND } },
        { id: "shade", type: "hillshade", source: "relief", layout: { visibility: "none" }, paint: {
          "hillshade-exaggeration": 0.6, "hillshade-shadow-color": "#0b0f12", "hillshade-highlight-color": "#e8e2d4", "hillshade-accent-color": "#1c2320" } },
        // Square pixels up close, so the real size of the data stays visible.
        { id: "water", type: "raster", source: "water", paint: { "raster-resampling": "nearest", "raster-fade-duration": 150,
          "raster-opacity": WATER_OPACITY } },
        { id: "example", type: "raster", source: "example", minzoom: 13 },
      ],
    },
  });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");
  addBearings(map, new maplibregl.ScaleControl({ maxWidth: 120 }), $("#bearings"), still);
  window.fluxatlasGlobe = map; // for the tests

  function startZoom() { return Math.min(2.6, Math.log2(Math.min(innerWidth, innerHeight) / 200)); }

  // Spin while the globe is on screen and nobody is using it. A small shift keeps it clear of the text.
  let exploring = false;
  let closed = false; // the visitor closed the information panel. Choosing a place or coming back reopens it
  let stop = null; // the height-change or shoreline stop being shown
  let visible = true;
  let last;
  const aside = () => {
    const wide = innerWidth > 820;
    map.setPadding({ left: wide && !exploring ? innerWidth * 0.36 : 0, bottom: wide || (exploring && !stop) ? 0 : innerHeight * (stop ? 0.3 : 0.4), top: 0, right: 0 });
  };
  aside();
  window.addEventListener("resize", aside);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; }).observe(globe);
  function spin(now) {
    if (!exploring && visible && !still && last && !workbenchOpen()) {
      const { lng, lat } = map.getCenter();
      map.jumpTo({ center: [lng + Math.min(now - last, 100) * 0.004, lat] });
    }
    last = now;
    requestAnimationFrame(spin);
  }
  requestAnimationFrame(spin);

  // The buttons at the top take one to three rows. The information panel starts below them.
  new ResizeObserver(([{ target }]) => globe.style.setProperty("--tools", `${target.offsetHeight}px`)).observe($(".globe-tools"));

  function explore(on) {
    exploring = on;
    if (on) front.set(false);
    globe.classList.toggle("exploring", on);
    document.body.classList.toggle("locked", on);
    $(".globe-tools").hidden = $("#bearings").hidden = !on;
    map.resize();
    aside();
    if (on) {
      showBase();
      $("#leave").focus();
    } else {
      if (ownPictures()) base = "satellite";
      showStop(null);
      showBase();
      front.set(base === "satellite" && !still);
      map.jumpTo({ center: [map.getCenter().lng, 28], zoom: startZoom(), bearing: 0, pitch: 0 });
      globe.scrollIntoView({ behavior: "instant" });
      $("#explore").focus({ preventScroll: true });
    }
    refresh();
  }

  // Comparing scans of the place in view. The map stays, and the panel slides over it.
  const upload = uploadPanel({
    prepare: prepareWorkbench,
    workbenchOpen,
    open(files, more) {
      const { lng, lat } = map.getCenter();
      openWorkbench("own", files, { ...more, view: { center: [lng, lat], zoom: map.getZoom() } });
      setTimeout(() => closeUpload(true), still ? 0 : 700); // once the workbench covers it
    },
  });
  // Whether two dated surveys are likely here. Nobody is asked: this goes by outlines and by our own list.
  let coast;
  async function severalSurveys(place) {
    const near = providersAt(place);
    if (near.some(({ dated }) => dated)) return true;
    if (!near.some(({ where }) => where === "unitedStates")) return false;
    coast ??= usCoastSets().catch(() => { coast = undefined; return []; }); // the next place asks again
    return new Set(setsAt(await coast, place).map(({ year }) => year)).size > 1;
  }
  // Two public surveys of the place in view, and no scan.
  function compareSurveys() {
    const { lng, lat } = map.getCenter();
    openWorkbench("own", [], { surveys: true, view: { center: [lng, lat], zoom: map.getZoom() } });
  }
  function showUpload() {
    globe.classList.add("uploading");
    $("#leave").textContent = "← Back to the globe";
    upload.show();
    refresh();
  }
  function closeUpload(done = false) {
    upload.hide(done);
    globe.classList.remove("uploading");
    $("#leave").textContent = "← Back to the page";
    refresh();
    if (!done) $("#leave").focus();
  }

  const go = (view) => (still ? map.jumpTo(view) : map.flyTo({ ...view, duration: 5000 }));
  $("#explore").addEventListener("click", () => explore(true));
  $("#leave").addEventListener("click", () => (upload.open ? closeUpload() : explore(false)));
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !exploring || workbenchOpen()) return;
    if (upload.open) closeUpload();
    else explore(false);
  });
  for (const button of document.querySelectorAll("[data-place]")) {
    button.addEventListener("click", () => { showStop(null); go(PLACES[button.dataset.place]); });
  }

  const shores = shorelines(map, maplibregl.addProtocol);
  const past = pictureHistory(map, "depth", (year) => shores.picture(year));
  const low = lowGround(map, maplibregl.addProtocol, "water", () => {
    if (low.showsMore) top.dropGrowth();
    showBase();
  });
  const drivers = erosionDrivers(map, maplibregl.addProtocol, "water");
  const top = onTop(map, maplibregl.addProtocol, "example", () => {
    if (base === "years") base = "satellite";
    if (stop) showStop(null); // showBase comes with it
    else showBase();
    refresh();
  });
  // What the turning globe goes round. Each names everything that any of them changes, in plain numbers. The strengths that
  // depend on the zoom are all 1 this far out, and come back when it stops.
  const picture = (water, brightness, heights, driving) => ({ water: { "raster-opacity": water }, earth: { "raster-brightness-max": brightness },
    "low-height": { "raster-opacity": heights },
    ...Object.fromEntries(DRIVER_LAYERS.map((id) => [id, { [Object.keys(STRENGTH[id])[0]]: driving ? 1 : 0 }])) });
  const front = frontFade(map, globe, [
    { name: "satellite", paint: picture(1, 0.85, 0, false) },
    { name: "heights", paint: picture(0, 0.45, 1, false), ready: low.ready },
    { name: "drivers", paint: picture(0, DARK, 0, true), ready: drivers.ready },
  ], () => visible && !document.hidden && !workbenchOpen(), (on) => {
    low.wait(on);
    drivers.wait(on);
    if (on) return;
    // At full strength again, for when the visitor chooses them.
    map.setPaintProperty("water", "raster-opacity", WATER_OPACITY);
    map.setPaintProperty("low-height", "raster-opacity", 1);
    for (const id of DRIVER_LAYERS) for (const [property, value] of Object.entries(STRENGTH[id])) map.setPaintProperty(id, property, value);
  });
  if (!still) map.once("style.load", () => { if (!exploring) front.set(true); });
  let base = "satellite";
  const ownPictures = () => base === "years" || base === "low" || base === "drivers"; // these leave no room for a stop
  function showBase() {
    if (stop && ownPictures()) base = "satellite"; // a stop has its own pictures
    const years = base === "years";
    past.set(years);
    shores.set(years);
    globe.classList.toggle("years", years);
    const heights = base === "low";
    low.set(heights);
    globe.classList.toggle("low", heights);
    const driving = base === "drivers";
    drivers.set(driving);
    top.allow(exploring && !stop && !years);
    if (top.growing && low.showsMore) low.heightOnly();
    globe.classList.toggle("driving", driving);
    // The colours for water, and the example, would hide the pictures.
    map.setLayoutProperty("water", "visibility", stop || years || driving || top.growing || (heights && !low.showsChange) ? "none" : "visible");
    map.setLayoutProperty("example", "visibility", years || heights || driving ? "none" : "visible");
    $("#water-key").hidden = Boolean(stop) || years || heights || driving || top.growing;
    if (ownPictures()) say("");
    const relief = base === "relief";
    for (const id of ["depth", "relief", "shade"]) map.setLayoutProperty(id, "visibility", relief ? "visible" : "none");
    // The close-up satellite picture is blank at the glacier, because of cloud, so the map fades to dark.
    map.setLayoutProperty("close", "visibility", relief || heights || stop === "montt" ? "none" : "visible");
    map.setPaintProperty("earth", "raster-brightness-max", driving ? DARK : heights ? 0.45 : 0.85);
    map.setPaintProperty("close", "raster-brightness-max", driving ? 0.4 : 0.8);
    map.setPaintProperty("earth", "raster-opacity", stop === "montt" ? ["interpolate", ["linear"], ["zoom"], 7, 1, 9, 0] : 1);
    for (const button of document.querySelectorAll("[data-base]")) button.setAttribute("aria-pressed", button.dataset.base === base);
  }
  for (const button of document.querySelectorAll("[data-base]")) {
    button.addEventListener("click", () => {
      base = button.dataset.base;
      if (ownPictures() && stop) showStop(null);
      else showBase();
      refresh();
    });
  }

  // Says what is loading and what failed. The maps with a panel of their own have a line for this there.
  const say = statusLine($("#globe-status"), $("#globe-status-text"), $("#globe-again"));
  const watch = watchMap(map, () => (ownPictures() ? {} : Object.fromEntries(Object.entries(LAYER_NAMES)
    .filter(([id]) => map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== "none"))), ({ loading, failed }) => {
    if (loading.length) { if (exploring) say(`Loading the ${joined(loading)}…`); } // the turning globe is always loading a little
    else say(failed.length ? `Some of the map could not be loaded: ${joined(failed)}.` : "", failed.length > 0);
  });
  $("#globe-again").addEventListener("click", () => { say(""); watch.retry(); });

  // The two pictures of the island take turns.
  const deltaFade = fader($("#delta-fade"), (early) => {
    if (map.getLayer("delta-after")) map.setPaintProperty("delta-after", "raster-opacity", early ? 0 : 1);
    $("#delta-year").textContent = delta.days[early ? 0 : 1].slice(0, 4);
  });
  $("#delta").addEventListener("click", () => {
    showStop("delta");
    go({ ...DELTA, zoom: innerWidth > 820 ? DELTA.zoom : DELTA.zoom - 1 });
  });

  // Height-change and shoreline stops. Water is hidden there, because its colours mean something else.
  function showStop(name) {
    closed = false;
    if (name === stop) return refresh();
    stop = name;
    aside();
    if (name === "delta" && !map.getSource("delta-before")) {
      for (const when of ["before", "after"]) {
        map.addSource(`delta-${when}`, { type: "image", url: here(`sample/delta-${when}.png`), coordinates: delta.corners });
        map.addLayer({ id: `delta-${when}`, type: "raster", source: `delta-${when}`, minzoom: 7, paint: {
          "raster-opacity": 1, "raster-opacity-transition": { duration: FADE_MS } } });
      }
    }
    for (const when of ["before", "after"]) {
      if (map.getLayer(`delta-${when}`)) map.setLayoutProperty(`delta-${when}`, "visibility", name === "delta" ? "visible" : "none");
    }
    if (name === "delta") deltaFade.start();
    else deltaFade.stop();
    $("#delta").setAttribute("aria-pressed", name === "delta");
    $("#delta-key").hidden = name !== "delta";
    if (name in HEIGHTS && !map.getSource(name)) {
      map.addSource(name, { type: "image", url: here(`sample/height-${name}.png`), coordinates: heights[name].corners });
      map.addLayer({ id: name, type: "raster", source: name, paint: { "raster-resampling": "nearest" } });
    }
    for (const id of Object.keys(HEIGHTS)) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", id === name ? "visible" : "none");
      $(`[data-height=${id}]`).setAttribute("aria-pressed", id === name);
    }
    showBase();
    $("#height-key").hidden = !(name in HEIGHTS);
    refresh();
  }
  for (const button of document.querySelectorAll("[data-height]")) {
    button.addEventListener("click", () => {
      const { center, zoom } = HEIGHTS[button.dataset.height];
      showStop(button.dataset.height);
      go({ center, zoom: innerWidth > 820 ? zoom : zoom - 1.3 });
    });
  }
  // Moving away from a stop brings the water back.
  map.on("dragend", () => {
    if (!stop) return;
    const { lng, lat } = map.getCenter();
    const [[west, north], , [east, south]] = (heights[stop] ?? delta).corners;
    if (lng < west || lng > east || lat < south || lat > north) showStop(null);
  });
  placeSearch($("#goto"), { message: $("#goto-message"), list: $("#goto-list"), go: ({ center, bounds }) => {
    showStop(null);
    const zoom = bounds ? map.cameraForBounds(bounds, { padding: 40, maxZoom: 14.5 })?.zoom : 14.5;
    go({ center, zoom: zoom ?? 11 });
  } });

  // What exists at the crosshair ------------------------------------------------------------

  const card = $("#site");
  const body = $("#site-text");
  $("#site-close").addEventListener("click", () => {
    closed = true;
    refresh();
    map.getCanvas().focus({ preventScroll: true });
  });
  let asked = 0; // so that a slow answer for an earlier place is dropped

  function add(parent, tag, text, properties = {}) {
    const element = Object.assign(document.createElement(tag), properties);
    element.textContent = text;
    parent.append(element);
    return element;
  }

  function refresh() {
    asked++;
    if (upload.open) {
      const { lng, lat } = map.getCenter();
      upload.place(`${lat.toFixed(4)}, ${lng.toFixed(4)}`);
      card.hidden = true;
      return;
    }
    if (exploring && stop) return stop === "delta" ? describeDelta() : describeHeight();
    const near = exploring && map.getZoom() >= SITE_ZOOM;
    if (!near) closed = false;
    card.hidden = $(".cross").hidden = !near || closed;
    if (card.hidden) return;
    body.replaceChildren();
    add(body, "h3", "Is this your site?");
    add(body, "p", `Satellite squares are ${base === "years" ? "10 to 30" : "about 30"} m wide, so a bank can retreat for years before it shows.`);
    add(body, "button", "Compare scans of this place", { className: "button", type: "button", id: "compare-here" })
      .addEventListener("click", showUpload);
    const surveys = add(body, "button", "Compare public surveys",
      { className: "button plain", type: "button", id: "surveys-here", hidden: true });
    surveys.addEventListener("click", compareSurveys);
    severalSurveys(map.getCenter().toArray()).then((several) => { surveys.hidden = !several; });
    if (base !== "years") {
      add(body, "button", "See it through the years", { className: "button plain", id: "years-here", type: "button" })
        .addEventListener("click", () => $('[data-base="years"]').click());
    }
    add(body, "button", "What public data is here?", { className: "button plain", id: "look-here", type: "button" })
      .addEventListener("click", look);
    add(body, "p", "The lidar services asked will see which place you chose.", { className: "note" });
  }
  map.on("moveend", () => { if (exploring) refresh(); });
  // Shown only once the map has stopped, so that arriving does not wipe an answer.
  map.on("zoom", () => { if (exploring && !stop && !card.hidden && map.getZoom() < SITE_ZOOM) refresh(); });

  function row(list, title, text) {
    add(add(list, "li", ""), "strong", title).parentElement.append(text);
  }

  function describeDelta() {
    const [from, to] = delta.days.map((day) => Number(day.slice(0, 4)));
    const metres = Math.round(delta.retreat_m / 100) * 100;
    card.hidden = closed;
    $(".cross").hidden = true;
    body.replaceChildren();
    add(body, "h3", "Pelly Island, Mackenzie Delta");
    add(body, "p", "Frozen bluffs on the Beaufort Sea, seen by satellite 40 years apart.");
    const list = add(body, "ul", "");
    row(list, `Lost to the sea, ${from} to ${to}`, `About ${delta.lost_km2.toFixed(0)}\u00a0km² of tundra. At the farthest point the shore moved back about ${metres}\u00a0m, or ${Math.round(metres / (to - from))}\u00a0m a year.`);
    row(list, "How far to trust it", "Only ground that had plants in 1986 and 1987, and was open sea in 2025 and 2026, is counted. Beaches and mudflats are left out, because changing water levels cover and uncover them.");
    row(list, "What a satellite cannot tell you", "How high the bluff was, or how much of it fell in one storm. Repeat phone scans can.");
    add(body, "p", "Colours come partly from infrared light: plants green, sand pale, water dark.", { className: "note" });
    add(body, "button", "Compare your scans", { className: "button", type: "button" })
      .addEventListener("click", () => openWorkbench("own"));
  }

  function describeHeight() {
    const { lowered_m: lowered, raised_m: raised, error_95_m: error, shown_m: shown } = heights[stop];
    const tens = (metres) => Math.round(metres / 10) * 10;
    card.hidden = closed;
    $(".cross").hidden = true;
    body.replaceChildren();
    add(body, "h3", HEIGHTS[stop].name);
    add(body, "p", HEIGHTS[stop].text);
    const list = add(body, "ul", "");
    row(list, "Height change, 2000 to about 2010–2015", [lowered && `Up to about ${tens(lowered)}\u00a0m lower`,
      raised && `up to about ${tens(raised)}\u00a0m higher`].filter(Boolean).join(", ") + ".");
    row(list, "How far to trust it", `On nearby ground that should not have changed, the two maps mostly agree within ${Math.ceil(error)}\u00a0m. Changes under ${shown}\u00a0m are hidden.`);
    row(list, "Why your site needs more", `A bluff that lost 3 m would not show here at all. A phone scan can measure it.`);
    add(body, "button", "Compare your scans", { className: "button", type: "button" })
      .addEventListener("click", () => openWorkbench("own"));
  }

  async function look() {
    const mine = ++asked;
    const { lng, lat } = map.getCenter();
    body.replaceChildren();
    add(body, "h3", "Looking…");
    const [water, terrain] = await Promise.allSettled([
      waterNear(lng, lat, AbortSignal.timeout(20_000)), findLidar(lng, lat)]);
    if (mine !== asked) return;
    show(water, terrain);
  }

  async function findLidar(lng, lat) {
    const { sources, failed } = await searchTerrain([lng - 0.001, lat - 0.001, lng + 0.001, lat + 0.001]);
    const undated = [...new Set(sources.filter(({ year }) => !year).map(({ provider }) => provider))];
    return { failed, undated, years: await yearsWithHeights(sources, lng, lat) };
  }

  function show(water, terrain) {
    const { years, undated, failed } = terrain.value ?? { years: [], undated: [], failed: ["the lidar catalogues"] };
    const newest = years.at(-1);
    body.replaceChildren();
    add(body, "h3", "What is known here");
    const list = add(body, "ul", "");
    const counts = water.value;
    row(list, "Water, 1984–1999 against 2000–2021", !counts ? "Could not be checked."
      : counts.spread + counts.withdrew === 0 ? "No change within 500 m that a 30 m square can show."
        : `Within 500 m: ${[counts.spread && "water spread", counts.withdrew && "water withdrew"].filter(Boolean).join(" and ")}.`);
    row(list, "Detailed ground height (1 m lidar)", years.length ? `Surveyed within about 500 m in ${years.join(", ")}.`
      : undated.length ? `${undated.join(" and ")} may cover it, with surveys of mixed dates.`
        : failed.length ? "None found, but not every catalogue answered."
          : "None found that a browser can read. A national agency may still have some.");
    row(list, "What is missing", newest ? `Anything since ${newest}, and detail finer than 1 m.`
      : undated.length ? "The date of each survey, and detail finer than about 1 m." : "Detailed height, on any date.");
    row(list, "What you could add", newest
      ? "A phone scan now. It can be compared with the lidar if the ground nearby has stayed the same."
      : "A phone scan now, as your starting point, and another after the next storm or thaw.");
    if (failed.length) add(body, "p", `Could not reach ${failed.join(" or ")}.`, { className: "note" });
    if (years.length > 1) {
      add(body, "button", `See what changed, ${years[0]} to ${newest}`,
        { className: "button", type: "button", id: "surveys-found" }).addEventListener("click", compareSurveys);
    }
    add(body, "button", "Compare scans of this place", { className: years.length > 1 ? "button plain" : "button", type: "button" })
      .addEventListener("click", showUpload);
  }
}
