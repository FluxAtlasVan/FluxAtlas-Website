// The bar under the globe that steps through pictures of one place, year by year. What there is to see comes from
// satellites.js; this file has the slider, the buttons and the map layers.
import { picturesAt, view } from "../plugins/fluxatlas/satellites.js";
import { asPicture, cellPixels, marginFor, pixels, smoothColours } from "../plugins/fluxatlas/smooth.js";

const CLOSE = 11; // the zoom from which one place is in view
const MOVED_KM = 4; // further than this from where we last asked, ask again
const PLAY_MS = 1800; // on each picture, once it has loaded
const $ = (selector) => document.querySelector(selector);

const WIDE = 512; // pixels in a tile of these pictures

// The service enlarges the pictures into hard squares, so close in we smooth them. It can give a tile with a margin (buffer), so
// there are no seams. Once over, not twice as for the other maps: compared side by side, that was sharper and still had no squares.
// Addresses look like past://30/z/x/y/https://…, where 30 is the size of a square in metres.
export async function pastTile({ url }, { signal }) {
  const [metres, z, x, y, ...rest] = url.slice("past://".length).split("/");
  const latitude = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (Number(y) + 0.5)) / 2 ** z))) * 180) / Math.PI;
  const cell = cellPixels(Number(metres), Number(z), latitude) * (WIDE / 256);
  const margin = cell > 1.2 ? marginFor(cell) : 0;
  const response = await fetch(rest.join("/") + (margin ? `&buffer=${margin}` : ""), { signal });
  if (!response.ok) throw new Error(`Satellite picture: error ${response.status}`);
  if (!margin) return { data: await response.arrayBuffer() };
  const side = WIDE + 2 * margin;
  return { data: await asPicture(smoothColours(await pixels(await response.blob(), side), side, WIDE, cell, 1), WIDE) };
}

// below is the layer that the pictures go under. onYear is told the year of each picture, or null if it is not known.
export function pictureHistory(map, below, onYear) {
  const [bar, slider, title, about, play, another] = ["", "-slider", "-title", "-about", "-play", "-another"].map((name) => $(`#history${name}`));
  const again = $("#history-again");
  let on = false;
  let place = null; // where the pictures are of
  let stops = [];
  let failed = false;
  let day = 0; // which of the year's pictures
  let wanted = Infinity; // the time to stay near when the place changes. Starts with the newest
  let shown = []; // ids on the map. The last is on top
  let asking = null;
  let playing = false;
  let timer;
  const arrived = new Set(); // ids of pictures of which at least one tile came

  // A tile beyond the edge of a picture is an error too, so an error matters only when nothing came at all.
  map.on("sourcedata", ({ sourceId, tile }) => {
    if (sourceId?.startsWith("past-") && tile?.state === "loaded") arrived.add(sourceId.slice("past-".length));
  });
  map.on("error", ({ sourceId, error }) => { if (!sourceId?.startsWith("past-")) console.error(error); });

  const far = ([lng, lat]) => !place || Math.hypot((lng - place[0]) * Math.cos((lat * Math.PI) / 180), lat - place[1]) * 111 > MOVED_KM;
  const centre = () => { const { lng, lat } = map.getCenter().wrap(); return [lng, lat]; };
  const layer = (id) => `past-${id}`;

  function clear(keep = []) {
    for (const id of shown.filter((one) => !keep.includes(one))) {
      map.removeLayer(layer(id));
      map.removeSource(layer(id));
      arrived.delete(id);
    }
    shown = shown.filter((id) => keep.includes(id));
  }

  function say(heading, text, retry = false) {
    again.hidden = !retry;
    title.textContent = heading;
    about.textContent = text;
  }

  function add({ id, source, metres }) {
    if (!shown.includes(id)) {
      // Aerial photos have no metres. They are sharp already.
      map.addSource(layer(id), metres ? { ...source, tiles: source.tiles.map((address) => `past://${metres}/{z}/{x}/{y}/${address}`) } : source);
      map.addLayer({ id: layer(id), type: "raster", source: layer(id), paint: { "raster-fade-duration": 0 } }, below);
    } else {
      map.moveLayer(layer(id), below);
    }
    shown = [...shown.filter((one) => one !== id), id];
  }

  // The picture before stays underneath until the new one has loaded, so that the map does not flash.
  function show() {
    clearTimeout(timer);
    const stop = stops[slider.value];
    const now = view(stop, day);
    slider.setAttribute("aria-valuetext", stop.title);
    another.hidden = !(stop.pictures?.length > 1);
    say(stop.title, `${now.about} Loading…`);
    onYear(/^\d{4}$/.test(stop.title) ? Number(stop.title) : null);
    const before = shown.at(-1);
    clear([before, now.id]);
    add(now);
    map.once("idle", () => {
      if (!on || shown.at(-1) !== now.id) return; // another picture was chosen meanwhile
      clear([now.id]);
      if (!arrived.has(now.id)) say(stop.title, "This picture could not be drawn. Try another day or year.", true);
      else say(stop.title, now.about + (failed ? " Some satellites could not be reached." : ""));
      if (playing) timer = setTimeout(next, PLAY_MS);
    });
  }

  function next() {
    if (Number(slider.value) >= stops.length - 1) return setPlaying(false);
    slider.value = Number(slider.value) + 1;
    step();
  }

  function setPlaying(value) {
    playing = value;
    clearTimeout(timer);
    play.textContent = playing ? "Pause" : "Play";
  }

  function step() {
    day = 0;
    wanted = stops[slider.value].when;
    show();
  }

  function idle(heading, text) { // nothing to show yet
    asking?.abort();
    setPlaying(false);
    clear();
    place = null;
    stops = [];
    onYear(null);
    bar.classList.add("empty");
    say(heading, text);
  }

  async function look() {
    if (!on) return;
    bar.classList.toggle("far", map.getZoom() < CLOSE);
    if (map.getZoom() < CLOSE) return idle("Through the years", "Zoom in to a stretch of coast or river to see its pictures since 1984.");
    const here = centre();
    if (!far(here)) return;
    idle("Through the years", "Looking for pictures…");
    place = here;
    asking = new AbortController();
    const { signal } = asking;
    const found = await picturesAt(here, AbortSignal.any([signal, AbortSignal.timeout(30_000)]))
      .catch((error) => {
        if (!["AbortError", "TimeoutError"].includes(error.name)) console.error(error);
        return { stops: [], failed: true };
      });
    if (signal.aborted || !on) return;
    ({ stops, failed } = found);
    if (!stops.length) {
      if (failed) place = null; // so that moving the map tries again
      return say("Through the years", failed ? "The picture catalogue did not answer." : "No clear pictures were found here.", failed);
    }
    bar.classList.remove("empty");
    slider.max = stops.length - 1;
    $("#history-first").textContent = stops[0].title;
    $("#history-last").textContent = stops.at(-1).title;
    const distance = ({ when }) => (when === wanted ? 0 : Math.abs(Math.min(when, 9999) - Math.min(wanted, 9999)));
    slider.value = stops.reduce((best, stop, i) => (distance(stop) <= distance(stops[best]) ? i : best), 0);
    day = 0;
    show();
  }

  slider.addEventListener("input", () => { // while it is dragged, only the year changes
    setPlaying(false);
    say(stops[slider.value].title, "");
    clearTimeout(timer);
    timer = setTimeout(step, 250);
  });
  play.addEventListener("click", () => {
    if (playing) return setPlaying(false);
    if (Number(slider.value) >= stops.length - 1) slider.value = 0;
    setPlaying(true);
    step();
  });
  another.addEventListener("click", () => { setPlaying(false); day++; show(); });
  again.addEventListener("click", () => {
    if (!stops.length) return look();
    clear();
    show();
  });
  map.on("moveend", look);

  return {
    set(value) {
      if (value === on) return;
      on = value;
      bar.hidden = !on;
      if (on) look();
      else idle("", "");
    },
  };
}
