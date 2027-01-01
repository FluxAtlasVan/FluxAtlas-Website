// "Through the years": a bar that steps through pictures of one place, year by year, on the globe and in the workbench.
// What there is to see comes from satellites.js; this file has the slider and the buttons.
import { canFilm, film } from "./film.js";
import { comparable, lastClear, lookForCloud, picturesAt, settle, view } from "./satellites.js";
import { asPicture, cellPixels, marginFor, pixels, smoothColours } from "./smooth.js";

const CLOSE = 11; // the zoom from which one place is in view
const MOVED_KM = 4; // further than this from where we last asked, ask again
const AHEAD = 3; // years that are checked for cloud at the same time
const PLAY_MS = 1800; // on each picture, once it has loaded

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

// find(name) gives the parts of the bar. draw(pictures) puts exactly these on the map, each { id, source }, the last on top.
// onYear is told the year of each picture, or null if it is not known.
export function pictureHistory(map, { find, draw, onYear = () => {} }) {
  const [bar, slider, title, about, play, another, again, first, last, latest, save] =
    ["bar", "slider", "title", "about", "play", "another", "again", "first", "last", "latest", "save"].map(find);
  let on = false;
  let place = null; // where the pictures are of
  let stops = [];
  let failed = false;
  let tideless = false; // the tide here is not known well enough to compare the pictures
  let day = 0; // which of the year's pictures
  let wanted = Infinity; // the time to stay near when the place changes. Starts with the newest
  let shown = []; // the pictures on the map. The last is on top
  let asking = null;
  let showing = null; // what was asked for last. Whatever finishes later than that is ignored
  let playing = false;
  let filming = null; // the video that is being made, from film.js. Playing makes it
  let timer;
  const arrived = new Set(); // ids of pictures of which at least one tile came

  // A tile beyond the edge of a picture is an error too, so an error matters only when nothing came at all.
  const note = ({ sourceId, tile }) => {
    if (sourceId?.startsWith("past-") && tile?.state === "loaded") arrived.add(sourceId.slice("past-".length));
  };
  map.on("sourcedata", note);

  const far = ([lng, lat]) => !place || Math.hypot((lng - place[0]) * Math.cos((lat * Math.PI) / 180), lat - place[1]) * 111 > MOVED_KM;
  const centre = () => { const { lng, lat } = map.getCenter().wrap(); return [lng, lat]; };

  function clear(keep = []) {
    for (const { id } of shown) if (!keep.includes(id)) arrived.delete(id);
    shown = shown.filter(({ id }) => keep.includes(id));
    draw(shown);
  }

  const age = ({ days }) => (days === undefined ? "" : days === 0 ? "Today. " : days === 1 ? "Yesterday. " : `${days} days ago. `);

  function say(heading, text, retry = false) {
    again.hidden = !retry;
    title.textContent = heading;
    about.textContent = text;
  }

  function add({ id, source, metres }) {
    // Aerial photos have no metres. They are sharp already.
    const picture = shown.find((one) => one.id === id)
      ?? { id, source: metres ? { ...source, tiles: source.tiles.map((address) => `past://${metres}/{z}/{x}/{y}/${address}`) } : source };
    shown = [...shown.filter((one) => one !== picture), picture];
    draw(shown);
  }

  // The picture before stays underneath until the new one has loaded, so that the map does not flash.
  async function show(stop = stops[slider.value]) {
    clearTimeout(timer);
    const { signal } = asking;
    const mine = showing = Symbol("the picture that was asked for last");
    if (stop.pictures && !stop.settled) say(stop.title, "Looking for a clear day…");
    await settle(stop, place, signal).catch(() => {});
    const one = stop.pictures?.[day % stop.pictures.length];
    if (one && one.clear === undefined) await lookForCloud(one, place, signal).catch(() => {}); // another day, not looked at yet
    if (signal.aborted || !on || showing !== mine) return;
    const now = view(stop, day);
    slider.setAttribute("aria-valuetext", stop.title);
    another.hidden = !(stop.pictures?.length > 1);
    say(stop.title, `${now.about} Loading…`);
    onYear(/^\d{4}$/.test(stop.title) ? Number(stop.title) : null);
    const before = shown.at(-1)?.id;
    clear([before, now.id]);
    add(now);
    map.once("idle", () => {
      if (!on || showing !== mine) return; // something else was chosen meanwhile
      clear([now.id]);
      const drawn = arrived.has(now.id);
      if (!drawn) say(stop.title, "This picture could not be drawn. Try another day or year.", true);
      else say(stop.title, age(stop) + now.about + (tideless && one ? " The tide is not known well here, so it was not compared." : "") + (failed ? " Some satellites could not be reached." : ""));
      if (!playing) return;
      if (!filming) timer = setTimeout(next, PLAY_MS);
      else (drawn ? filming.add(stop.title, now.about) : Promise.resolve()).then(() => next(), filmFailed);
    });
    map.triggerRepaint(); // the picture may be on the map already, and then nothing else would end the loading
  }

  // While playing, years that cannot be compared are left out: another season or tide, or cloud. They can still be chosen by hand.
  async function next(at = Number(slider.value)) {
    const { signal } = asking;
    const mine = showing = Symbol("the next picture");
    while (++at < stops.length) {
      await settle(stops[at], place, signal).catch(() => {});
      if (!playing || signal.aborted || showing !== mine) return;
      if (!stops[at].pictures || comparable(stops[at])) break;
    }
    if (at >= stops.length) return filming ? finish() : setPlaying(false);
    slider.value = at;
    step();
  }

  // Looks for clear days in the other years meanwhile, the nearest first, so that playing does not wait for it.
  async function lookAhead(signal) {
    const todo = stops.filter(({ pictures }) => pictures);
    const near = (stop) => Math.abs(stops.indexOf(stop) - slider.value);
    await Promise.all(Array.from({ length: AHEAD }, async () => {
      while (todo.length && !signal.aborted) {
        const next = todo.reduce((a, b) => (near(b) < near(a) ? b : a));
        todo.splice(todo.indexOf(next), 1);
        await settle(next, place, signal).catch(() => {});
      }
    }));
  }

  function setPlaying(value) {
    playing = value;
    clearTimeout(timer);
    play.textContent = playing ? "Pause" : "Play";
    if (playing) return;
    filming?.drop();
    filming = null;
    save.textContent = "Save as video";
  }

  function filmFailed(error) {
    console.error(error);
    setPlaying(false);
    say("Save as video", "This browser could not make the video.");
  }
  async function finish() {
    const mine = filming;
    say("Save as video", "Finishing…");
    const file = await mine.end().catch(filmFailed);
    if (filming !== mine) return; // it was stopped meanwhile
    setPlaying(false);
    if (!file) return say("Save as video", "No picture here is clear enough.");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = `through-the-years-${place[1].toFixed(3)}-${place[0].toFixed(3)}.${file.type.endsWith("mp4") ? "mp4" : "webm"}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    say("Save as video", "Saved to your downloads.");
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
    ({ stops, failed, tideless } = found);
    if (!stops.length) {
      if (failed) place = null; // so that moving the map tries again
      return say("Through the years", failed ? "The picture catalogue did not answer." : "No clear pictures were found here.", failed);
    }
    bar.classList.remove("empty");
    slider.max = stops.length - 1;
    first.textContent = stops[0].title;
    last.textContent = stops.at(-1).title;
    const distance = ({ when }) => (when === wanted ? 0 : Math.abs(Math.min(when, 9999) - Math.min(wanted, 9999)));
    slider.value = stops.reduce((best, stop, i) => (distance(stop) <= distance(stops[best]) ? i : best), 0);
    day = 0;
    show();
    lookAhead(signal);
  }

  latest.addEventListener("click", async () => {
    setPlaying(false);
    clearTimeout(timer);
    const mine = showing = Symbol("the last clear look");
    const { signal } = asking;
    say("Last clear look", "Looking through the newest pictures…");
    latest.disabled = true;
    const found = await lastClear(place, AbortSignal.any([signal, AbortSignal.timeout(30_000)])).catch((error) => error);
    latest.disabled = false;
    if (signal.aborted || !on || showing !== mine) return;
    day = 0;
    if (found instanceof Error) say("Last clear look", "The picture catalogue did not answer. Press it again to try again.");
    else if (found) show(found);
    else say("Last clear look", "No picture of the last four months is clear here.");
  });
  slider.addEventListener("input", () => { // while it is dragged, only the year changes
    setPlaying(false);
    say(stops[slider.value].title, "");
    clearTimeout(timer);
    showing = null;
    timer = setTimeout(step, 250);
  });
  play.addEventListener("click", () => {
    if (playing) return setPlaying(false);
    setPlaying(true);
    if (Number(slider.value) >= stops.length - 1) next(-1); else step();
  });
  save.hidden = !canFilm();
  save.addEventListener("click", () => {
    if (filming) { setPlaying(false); return say("Save as video", "Stopped."); }
    setPlaying(false);
    setPlaying(true);
    filming = film(map);
    save.textContent = "Stop the video";
    say("Save as video", "Keep the map still while the years go by…");
    next(-1);
  });
  const moved = () => { if (filming) { setPlaying(false); say("Save as video", "Stopped, because the map was moved."); } };
  map.on("movestart", moved);
  map.on("resize", moved);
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
    // Lets go of the map.
    close() {
      on = false;
      asking?.abort();
      clearTimeout(timer);
      map.off("sourcedata", note);
      map.off("moveend", look);
      map.off("movestart", moved);
      map.off("resize", moved);
      setPlaying(false);
    },
  };
}
