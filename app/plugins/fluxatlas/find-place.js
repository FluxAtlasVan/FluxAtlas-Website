// Finds a place by its name, or by latitude and longitude. For the workbench and the globe.
//
// Names are looked up in OpenStreetMap by its free Nominatim service. Its rules are at
// https://operations.osmfoundation.org/policies/nominatim/ and this code has to keep them:
// - ask only when someone presses Enter or the button, never while they type
// - at most one question a second, for all our visitors together. If FluxAtlas gets busy, use a paid service or our own
// - say that the answers come from OpenStreetMap
// - be able to stop or change the service without a new version: edit place-search.json on the website
// - ask the same thing only once
const SETTINGS = new URL("place-search.json", import.meta.url);
export const PLACE_HOSTS = ["https://nominatim.openstreetmap.org/search"];
const LEAST_WAIT_MS = 1100;
const MOST_PLACES = 5;
const WORLD = 85; // the map ends here

// [longitude, latitude] when the text is a pair of coordinates. null when it is anything else. Latitude comes first, as people write it.
export function coordinatesIn(text) {
  const found = text.trim().match(/^([+-]?\d+(?:\.\d+)?)\s*°?\s*([NS])?[\s,;]+([+-]?\d+(?:\.\d+)?)\s*°?\s*([EW])?$/i);
  if (!found) return null;
  const [, up, ns = "", across, ew = ""] = found;
  const [latitude, longitude] = [up * (/s/i.test(ns) ? -1 : 1), across * (/w/i.test(ew) ? -1 : 1)];
  return Math.abs(latitude) <= WORLD && Math.abs(longitude) <= 180 ? [longitude, latitude] : null;
}

const looksLikeNumbers = (text) => /^[\s\d.,;°+-]+$/.test(text);

// The answer as we use it. bounds is west, south, east, north, or null when it cannot be drawn on a map.
export function placeFrom({ display_name: name, lat, lon, boundingbox = [] }) {
  const [south, north, west, east] = boundingbox.map(Number);
  const center = [Number(lon), Number(lat)];
  const good = [south, north, west, east].every(Number.isFinite) && west < east && south < north;
  return name && center.every(Number.isFinite) ? { name: String(name), center, bounds: good ? [west, south, east, north] : null } : null;
}

const answers = new Map();
let asked = -Infinity;
let line = Promise.resolve(); // one question at a time

// Places with this name, best first. Throws an Error whose message can be shown.
export function findPlaces(text, { fetch: get = fetch, now = () => performance.now(), wait = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  const key = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (answers.has(key)) return Promise.resolve(answers.get(key));
  const answer = line.then(async () => {
    if (answers.has(key)) return answers.get(key);
    const off = "Finding places by name is switched off for now. Type a latitude and longitude instead, like 46.50, -63.42.";
    let service;
    try { service = (await (await get(SETTINGS, { cache: "no-cache" })).json()).service; } catch { /* missing counts as off */ }
    if (!PLACE_HOSTS.includes(service)) throw new Error(off);
    const early = LEAST_WAIT_MS - (now() - asked);
    if (early > 0) await wait(early);
    asked = now();
    let places;
    try {
      const reply = await get(`${service}?${new URLSearchParams({ q: key, format: "jsonv2", limit: MOST_PLACES })}`, { signal: AbortSignal.timeout(20_000) });
      if (!reply.ok) throw new Error(String(reply.status));
      places = (await reply.json()).map(placeFrom).filter(Boolean);
    } catch {
      throw new Error("OpenStreetMap did not answer. Try again in a minute, or type a latitude and longitude.");
    }
    answers.set(key, places);
    return places;
  });
  line = answer.catch(() => {});
  return answer;
}

// Makes a form with one text box and a button work. go gets { center } or { center, bounds }. message and list are elements
// for what went wrong and for other places with the same name.
export function placeSearch(form, { message, list, go, find = findPlaces }) {
  const [box, submit] = [form.querySelector("input"), form.querySelector("button")];
  const say = (text) => { message.textContent = text; };
  const clear = () => { say(""); list.replaceChildren(); };
  box.addEventListener("input", clear);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = box.value.trim();
    clear();
    if (!text) return;
    const center = coordinatesIn(text);
    if (center) { go({ center }); return; }
    if (looksLikeNumbers(text)) { say("Use latitude, then longitude, like 46.50, -63.42."); return; }
    submit.disabled = true;
    say("Looking…");
    try {
      const places = await find(text);
      if (box.value.trim() !== text) return; // already typing something else
      say(places.length ? "" : `No place called “${text}” was found. Try a nearby town, or add the country.`);
      if (!places.length) return;
      go(places[0]);
      if (places.length > 1) {
        say("Not the right one?");
        list.replaceChildren(...places.map((place) => {
          const item = document.createElement("li");
          const choose = Object.assign(document.createElement("button"), { type: "button", textContent: place.name });
          choose.addEventListener("click", () => { clear(); go(place); });
          item.append(choose);
          return item;
        }));
      }
    } catch (error) {
      say(error.message);
    } finally {
      submit.disabled = false;
    }
  });
}
