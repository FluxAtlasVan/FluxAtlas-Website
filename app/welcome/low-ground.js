// The panel of "Height above water" on the globe, and its layers. The map itself is in plugin/above-water.js.
import { LOW_SHADE, SEA_LAYER, SEA_SOURCE, lowSource, lowTile, scaleColours, scaleMarks, withoutHeights } from "../plugins/fluxatlas/above-water.js";
import { statusLine, watchMap } from "../plugins/fluxatlas/map-status.js";
import { LIDAR } from "../plugins/fluxatlas/surroundings.js";

const CHOICES = ["height", "change", "people"];
// below is the layer that these go under. changed is told when the visitor picks something else to show.
export function lowGround(map, addProtocol, below, changed) {
  const bar = document.querySelector("#low");
  const scale = document.querySelector("#low-scale");
  let on = false;
  let waiting = false; // the heights load, but front-fade.js decides whether they are seen
  let choice = "height";
  addProtocol("low", lowTile);

  // The line that says what the map is waiting for, or why part of it is blank.
  const [status, words, again] = ["#low-status", "#low-status-text", "#low-again"].map((id) => document.querySelector(id));
  const say = statusLine(status, words, again);
  const watched = () => (on ? { [`low-${choice}`]: "heights", ...(choice === "change" && { water: "water change" }) } : {});
  const watch = watchMap(map, watched, async ({ loading, failed }) => {
    if (!on) return;
    if (loading.length) return say({ height: "Loading heights…", change: "Loading heights and water change…", people: "Loading heights and people…" }[choice]);
    if (failed.length) return say("Some of the map could not be loaded.", true);
    const [before, middle] = [choice, map.getCenter().toString()];
    const blank = await withoutHeights(map, "low-sea").catch(() => false);
    if (on && choice === before && map.getCenter().toString() === middle && map.isSourceLoaded(`low-${choice}`) && !Object.keys(watched()).some(watch.failed)) {
      say(blank ? "There is no height data here." : "");
    }
  }, 500);
  again.addEventListener("click", () => { say(""); watch.retry(); });

  function addLayers() {
    for (const name of CHOICES) {
      map.addSource(`low-${name}`, lowSource(name));
      map.addLayer({ id: `low-${name}`, type: "raster", source: `low-${name}`, layout: { visibility: "none" },
        paint: { "raster-fade-duration": 250 } }, below);
    }
    map.addSource("low-coast", SEA_SOURCE);
    map.addSource("low-relief", LIDAR);
    map.addLayer({ ...SEA_LAYER, id: "low-sea", source: "low-coast" }, below);
    map.addLayer({ ...LOW_SHADE, id: "low-shade", source: "low-relief" }, below);
  }

  function show() {
    if ((on || waiting) && !map.getSource("low-height")) addLayers();
    if (!map.getSource("low-height")) return;
    for (const name of CHOICES) map.setLayoutProperty(`low-${name}`, "visibility",
      (on ? name === choice : waiting && name === "height") ? "visible" : "none");
    for (const id of ["low-sea", "low-shade"]) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    scale.style.background = scaleColours(choice);
    bar.dataset.show = choice;
  }
  document.querySelector("#low-marks").append(...scaleMarks());
  function choose(name) {
    choice = name;
    say("");
    for (const button of bar.querySelectorAll("[data-low]")) button.setAttribute("aria-pressed", button.dataset.low === name);
    show();
  }
  for (const button of bar.querySelectorAll("[data-low]")) {
    button.addEventListener("click", () => {
      choose(button.dataset.low);
      changed();
    });
  }
  return {
    set(value) {
      if (value !== on) say("");
      on = value;
      bar.hidden = !on;
      show();
    },
    wait(value) { waiting = value; show(); },
    ready: () => map.isSourceLoaded("low-height") && !watch.failed("low-height"),
    choose, // one of CHOICES
    get showsMore() { return on && choice !== "height"; }, // something in warm colours over the height
    get showsChange() { return on && choice === "change"; },
  };
}
