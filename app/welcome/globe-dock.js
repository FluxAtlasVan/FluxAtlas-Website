// The box at the bottom of the globe: which map shows, its key, and the choice of maps. Everything but the key stays closed until
// it is asked for, so that the map keeps the screen. The short words under a name are the ones that matter most for reading that
// map, so they show until a visitor folds the whole box down to the name. See docs/height-above-water.md, docs/what-drives-erosion.md and docs/on-top.md before changing them.
const NAMES = {
  satellite: ["Satellite", "Water change, 1984 to 2021"],
  relief: ["Relief", "Land, sea floor and water change"],
  low: ["Height above water", "Not a flood map"],
  drivers: ["What drives erosion", "Pressures, not a risk score"],
  years: ["Through the years", "Satellite pictures since 1984"],
  montt: ["Jorge Montt Glacier", "Height change, 2000 to 2010–2015"],
  delta: ["Mackenzie Delta", "Shore change, 1986 to 2026"],
};
// Where water change shows unless a visitor switches it off, and what the map is without it.
const DRY = { satellite: "Pictures from space", relief: "Land and sea floor" };
const CREDITS_MS = 5000; // how long the map's credits stay open. After that they are behind their own i

const $ = (selector) => document.querySelector(selector);

export function globeDock() {
  const [globe, box, menu, open, notes, title] = ["#globe", "#dock", "#dock-menu", "#dock-open", "#dock-notes", "#dock-fold"].map($);
  // Other things on the globe keep clear of it.
  new ResizeObserver(() => globe.style.setProperty("--dock", `${box.offsetHeight}px`)).observe(box);

  // Returns whether there was anything to close.
  function set(value) {
    const was = !menu.hidden;
    const inside = menu.contains(document.activeElement);
    menu.hidden = !value;
    if (inside && !value) open.focus();
    open.setAttribute("aria-expanded", value);
    return was;
  }
  const show = (value) => { box.classList.toggle("noted", value); notes.setAttribute("aria-expanded", value); };
  // Folded, only the name is left, and what is loading or failed.
  const fold = (value) => { box.classList.toggle("folded", value); title.setAttribute("aria-expanded", !value); };
  title.addEventListener("click", () => { set(false); fold(!box.classList.contains("folded")); });
  open.addEventListener("click", ({ detail }) => {
    set(menu.hidden);
    // The menu is above its button, so someone using the keyboard would have to find it backwards. detail is 0 for them.
    if (!menu.hidden && !detail) menu.querySelector('[aria-pressed="true"], button').focus();
  });
  notes.addEventListener("click", () => show(!box.classList.contains("noted")));
  // Touching the map closes the menu, and the other places that a search found.
  $("#map").addEventListener("pointerdown", () => {
    set(false);
    $("#goto-message").textContent = "";
    $("#goto-list").replaceChildren();
    document.activeElement?.closest?.("#goto")?.querySelector("input").blur(); // and the keyboard of a phone
  });

  return {
    close: () => set(false),
    // key is one of NAMES. water is "on", "off", or "under" when growth hides it.
    name(key, water) {
      const [name, about] = NAMES[key];
      if ($("#dock-name").textContent !== name) { show(false); fold(false); } // another map has other notes, and a key to be seen once
      notes.hidden = key === "montt" || key === "delta"; // these have a card of their own
      $("#dock-name").textContent = name;
      $("#dock-about").textContent = water === "on" || !DRY[key] ? about : water === "under" ? "Water change off while growth shows" : DRY[key];
    },
  };
}

// The credits are open for a while and then behind their button, which is how OpenStreetMap and the others allow it on a small screen.
let closing;
export function briefCredits(on) {
  const box = document.querySelector("#globe .maplibregl-ctrl-attrib");
  clearTimeout(closing);
  const set = (open) => { box?.classList.toggle("maplibregl-compact-show", open); box?.toggleAttribute("open", open); };
  set(true);
  if (on || innerWidth <= 820) closing = setTimeout(() => set(false), CREDITS_MS);
}
