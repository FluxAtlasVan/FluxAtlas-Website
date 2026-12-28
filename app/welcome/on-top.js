// Maps that a visitor can lay over the globe's other maps: built-up growth, growth in flood areas and the hardened coast.
// They are made once by scripts/make_overlay_tiles.py. See docs/on-top.md before changing the words.
import { ENLARGED, TOO_CLOSE, madeTile } from "./drivers.js";
import { statusLine, watchMap } from "../plugins/fluxatlas/map-status.js";

const MADE = "/overlay-tiles";
const LAST = 7; // the closest zoom that was made
// Colours, from little to much. The first list is in scripts/make_overlay_tiles.py too.
export const GROWTH = ["#8c5400", "#de8e00", "#ffcd32", "#ffec78"]; // 1 to 25% of the land
export const HARDENED = ["#3a4f78", "#a65fc4", "#ff8fd8", "#ffffff"]; // 0 to 100% of the coast
const NAMES = { growth: "built-up growth", "growth-flood": "growth in flood areas", hardened: "hardened coast" };
const either = { growth: "growth-flood", "growth-flood": "growth" }; // one is part of the other, so only one shows

export const hardenedCoast = (pieces) => ({ type: "FeatureCollection", features: pieces.map(([lng, lat, share]) => (
  { type: "Feature", properties: { share }, geometry: { type: "Point", coordinates: [lng, lat] } })) });

// below is the layer that these go under. changed is told after every choice, and answers with allow().
export function onTop(map, addProtocol, below, changed) {
  const panel = document.querySelector("#on-top");
  const buttons = [...document.querySelectorAll("[data-top]")];
  const chosen = new Set();
  let room = false;
  addProtocol("overlay", ({ url }) => madeTile(MADE, url, LAST));

  const [status, words, again] = ["#on-top-status", "#on-top-status-text", "#on-top-again"].map((id) => document.querySelector(id));
  const say = statusLine(status, words, again);
  const shown = () => (room ? [...chosen] : []);
  let coast = ""; // loading, failed or here
  const watch = watchMap(map, () => Object.fromEntries(shown().map((name) => [`top-${name}`, NAMES[name]])), ({ loading, failed }) => {
    if (!shown().length) return;
    const waiting = chosen.has("hardened") ? coast : "";
    if (loading.length || waiting === "loading") say("Loading…");
    else if (failed.length || waiting === "failed") say("Some of the map could not be loaded.", true);
    else tellZoom();
  }, 500);
  again.addEventListener("click", () => {
    say("");
    if (coast === "failed") loadCoast();
    watch.retry();
  });
  const tellZoom = () => say(map.getZoom() >= TOO_CLOSE ? "Too coarse to show one site. Zoom out to see it." : "");

  async function loadCoast() {
    coast = "loading";
    try {
      const response = await fetch(`${MADE}/hardened.json`);
      if (!response.ok) throw new Error(`Hardened coast: error ${response.status}`);
      map.getSource("top-hardened").setData(hardenedCoast(await response.json()));
      coast = "here";
    } catch { coast = "failed"; }
    watch.check();
  }

  function addLayer(name) {
    const id = `top-${name}`;
    if (name !== "hardened") {
      map.addSource(id, { type: "raster", tileSize: 256, maxzoom: LAST + ENLARGED, tiles: [`overlay://${name}/{z}/{x}/{y}`], attribution: "Buildings: GHSL, EC JRC" });
      map.addLayer({ id, type: "raster", source: id, maxzoom: TOO_CLOSE, paint: { "raster-fade-duration": 250 } },
        map.getLayer("top-hardened") ? "top-hardened" : below);
      return;
    }
    map.addSource(id, { type: "geojson", data: hardenedCoast([]), attribution: "Hardened coast: Calkoen 2025" });
    map.addLayer({ id, type: "circle", source: id, maxzoom: TOO_CLOSE, layout: { "circle-sort-key": ["get", "share"] }, paint: {
      "circle-color": ["interpolate", ["linear"], ["get", "share"], ...HARDENED.flatMap((colour, i) => [100 * i / (HARDENED.length - 1), colour])],
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 1.1, 3, 1.9, 5, 4, 8, 8] } }, below);
    loadCoast();
  }

  function show() {
    const now = shown();
    for (const name of Object.keys(NAMES)) {
      const on = now.includes(name);
      if (on && !map.getLayer(`top-${name}`)) addLayer(name);
      if (map.getLayer(`top-${name}`)) map.setLayoutProperty(`top-${name}`, "visibility", on ? "visible" : "none");
      panel.querySelector(`[data-key="${name}"]`).hidden = !on;
    }
    for (const button of buttons) button.setAttribute("aria-pressed", now.includes(button.dataset.top));
    panel.hidden = !now.length;
    if (!now.length) say("");
  }
  for (const button of buttons) {
    button.addEventListener("click", () => {
      const name = button.dataset.top;
      if (shown().includes(name)) chosen.delete(name);
      else {
        if (!room) chosen.clear(); // they were out of sight, so only the one just chosen comes back
        chosen.delete(either[name]);
        chosen.add(name);
      }
      changed();
      if (shown().length) tellZoom();
      watch.check();
    });
  }
  for (const name of Object.keys(NAMES)) {
    panel.querySelector(`[data-key="${name}"] i`).style.background = `linear-gradient(90deg, ${(name === "hardened" ? HARDENED : GROWTH).join(", ")})`;
  }
  return {
    // Whether the map has room for them. The turning globe, the examples and "Through the years" have none.
    allow(value) {
      room = value;
      show();
    },
    get shown() { return shown(); },
    choose(names) {
      chosen.clear();
      for (const name of names) {
        chosen.delete(either[name]);
        chosen.add(name);
      }
    },
    // Growth has the colours of water change and of people on low ground, so they are never shown together.
    get growing() { return shown().some((name) => name in either); },
    dropGrowth() { for (const name of Object.keys(either)) chosen.delete(name); },
  };
}
