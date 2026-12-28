// Draws yearly satellite shorelines on the globe: over "Through the years", with the line of the picture's year on top, or over
// another map when "Yearly shorelines" is switched on.
import { watchMap } from "../plugins/fluxatlas/map-status.js";
import { australianShores, pacificTile, shoreLayers, shoresAt } from "../plugins/fluxatlas/satellite-shores.js";

const LOADS_FROM = 12; // Australia sends whole lines, so a wider view would be slow
const $ = (selector) => document.querySelector(selector);

// changed is told when the tick box in "Through the years" is used.
export function shorelines(map, addProtocol, changed) {
  addProtocol("pacific", pacificTile);
  const [box, part, own] = [$("#history-shores"), $("#history-shore"), $("#shores")];
  const notes = [$("#history-shore-note"), $("#shores-note")]; // one for each place where the lines can be switched on
  const agains = [$("#history-shore-again"), $("#shores-again")];
  let mode = null; // "years", "top" for over another map, or null
  let year = null;
  let here = null; // the agency whose lines cover the middle of the map
  let drawn = null; // { id, sources, layers } on the map
  let loaded = null; // Australia's { bounds, lines, rates }
  let asking = null;

  function clear() {
    for (const { id } of drawn?.layers ?? []) map.removeLayer(id);
    for (const id of Object.keys(drawn?.sources ?? {})) map.removeSource(id);
    drawn = null;
  }

  function draw() {
    clear();
    const { sources, layers } = shoreLayers(here, loaded);
    const [lines, dots] = layers;
    const now = { ...lines, id: `${lines.id}-now`, filter: ["==", ["to-number", ["get", "year"]], year ?? 0], paint: { "line-color": "#fff", "line-width": 2.5 } };
    drawn = { sources, layers: [lines, now, dots], now: now.id };
    for (const [id, source] of Object.entries(sources)) map.addSource(id, source);
    for (const layer of drawn.layers) map.addLayer(layer);
  }

  // An explanation waits behind the dock's i, as other notes do. What is loading or failed always shows.
  const words = (text, retry = false, explains = false) => {
    for (const note of notes) {
      if (note.textContent !== text) note.textContent = text;
      note.classList.toggle("note", explains);
    }
    for (const again of agains) again.hidden = !retry;
  };
  const explain = () => words(`${here.label}. Average sea level each year, so a cliff shows its foot, not its top. ` +
    `${mode === "years" ? "White: the picture's year. " : ""}Dots: red where the shore moves back, blue where it moves out.`, false, true);

  // The Pacific's lines come as map tiles. Australia's are fetched in refresh(), which says so itself.
  const watch = watchMap(map, () => (here?.id === "pacific" ? { "shore-pacific": "shorelines" } : {}), ({ loading, failed }) => {
    if (here?.id !== "pacific") return;
    if (loading.length) words("Loading the shorelines…");
    else if (failed.length) words("Some of the shorelines could not be loaded.", true);
    else explain();
  });
  for (const again of agains) again.addEventListener("click", () => (here?.id === "pacific" ? watch.retry() : refresh()));

  async function refresh() {
    const { lng, lat } = map.getCenter().wrap();
    const close = map.getZoom() >= LOADS_FROM;
    const covering = mode && close ? shoresAt([lng, lat]) : null;
    part.hidden = mode !== "years" || !covering;
    own.hidden = mode !== "top";
    if (!covering || (mode === "years" && !box.checked)) {
      asking?.abort();
      clear();
      here = null;
      return words(mode !== "top" ? "" : close ? "None here. They exist for Australia and the Pacific islands so far."
        : "Zoom in to a shore in Australia or the Pacific islands to see them.");
    }
    const moved = covering !== here;
    here = covering;
    if (here.id === "pacific") {
      if (moved || !drawn) draw();
      return watch.check();
    }
    const [west, south, east, north] = map.getBounds().toArray().flat();
    const [w, s, e, n] = loaded?.bounds ?? [0, 0, 0, 0];
    if (west >= w && south >= s && east <= e && north <= n) {
      if (moved || !drawn) draw();
      return explain();
    }
    const [x, y] = [(east - west) / 4, (north - south) / 4];
    const bounds = [west - x, south - y, east + x, north + y];
    asking?.abort();
    asking = new AbortController();
    const { signal } = asking;
    words("Loading the shorelines…");
    try {
      loaded = { bounds, ...await australianShores(bounds, AbortSignal.any([signal, AbortSignal.timeout(40_000)])) };
      if (signal.aborted) return;
      draw();
      explain();
    } catch (error) {
      if (!signal.aborted) words(`The shorelines could not be loaded (${error.name === "TimeoutError" ? "no answer" : error.message}).`, true);
    }
  }

  box.addEventListener("change", () => { refresh(); changed(); });
  map.on("moveend", refresh);
  return {
    // "years", "top" or null.
    set(value) {
      if (value === mode) return;
      mode = value;
      refresh();
    },
    get inYears() { return box.checked; },
    set inYears(value) { box.checked = value; refresh(); },
    // The year of the picture on the map, or null when it is not from one year.
    picture(value) {
      year = value;
      if (drawn) map.setFilter(drawn.now, ["==", ["to-number", ["get", "year"]], year ?? 0]);
    },
  };
}
