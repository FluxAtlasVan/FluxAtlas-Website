// The address while a visitor explores the globe, such as #explore/low/24.6000,89.7200,9.30 or #explore/satellite+hardened/…
// So Back closes the globe instead of leaving the site, a reload stays at the place, and the address can be sent to someone.
// The part of an address after # stays in the browser: no server sees it.
const START = "#explore/";
const LATER_MS = 400; // browsers refuse an address that changes too often

export function toHash({ map, top = [], center: [lng, lat], zoom }) {
  return `${START}${[map, ...top].join("+")}/${lat.toFixed(4)},${lng.toFixed(4)},${zoom.toFixed(2)}`;
}
// Null for any other address. maps and tops are the names that exist, because anyone can write an address.
export function fromHash(hash, maps, tops) {
  if (!hash.startsWith(START)) return null;
  const [names = "", place = ""] = hash.slice(START.length).split("/");
  const [map, ...top] = names.split("+");
  const [lat, lng, zoom] = place.split(",").map((part) => (part.trim() ? Number(part) : NaN));
  const known = Math.abs(lat) <= 85 && Math.abs(lng) <= 180 && zoom >= 0 && zoom <= 18;
  return { map: maps.includes(map) ? map : maps[0], top: top.filter((name) => tops.includes(name)), ...(known && { center: [lng, lat], zoom }) };
}

// view() gives what toHash takes. moved(hash) is told when Back or Forward changed the address.
export function globeAddress(view, moved) {
  let left; // resolves when the browser has gone back after the globe was closed by its button
  let timer;
  window.addEventListener("popstate", () => { if (!left) moved(location.hash); });
  const ours = () => location.hash.startsWith(START);
  return {
    enter() {
      Promise.resolve(left).then(() => { if (!ours()) history.pushState({ explore: true }, "", toHash(view())); });
    },
    update() {
      clearTimeout(timer);
      timer = setTimeout(() => { if (ours() && !left) history.replaceState(history.state, "", toHash(view())); }, LATER_MS);
    },
    leave() {
      clearTimeout(timer);
      if (!ours()) return;
      if (!history.state?.explore) return history.replaceState(null, "", location.pathname + location.search); // came by a link
      let done;
      left = new Promise((resolve) => { done = resolve; });
      window.addEventListener("popstate", () => { left = undefined; done(); }, { once: true });
      history.back();
    },
  };
}
