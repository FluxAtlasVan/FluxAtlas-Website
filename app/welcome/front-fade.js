// The turning globe on the page goes round three maps: the satellite picture with where water moved, "Height above water"
// and "What drives erosion". It stops once the visitor explores, and never runs for people who ask for less motion.
export const FADE_MS = 1500; // as in welcome.css, #globe.front
export const REST_MS = 1500;

// stages: { name, paint, ready }, the resting one first. paint is { layer: { property: value } }, and each stage names every
// layer that any of them changes. A stage whose maps have not come yet is skipped. watching() says whether anyone can
// see the globe now. wait(on) is told when the other maps should load, and when they are free for other uses again.
export function frontFade(map, globe, stages, watching, wait) {
  let timer;
  let now = 0;

  function show(next, duration) {
    now = next;
    globe.dataset.front = stages[now].name;
    for (const [layer, paint] of Object.entries(stages[now].paint)) {
      for (const [property, value] of Object.entries(paint)) {
        map.setPaintProperty(layer, `${property}-transition`, { duration, delay: 0 });
        map.setPaintProperty(layer, property, value);
      }
    }
  }
  function turn() {
    const order = stages.map((_, i) => (now + 1 + i) % stages.length); // ends with the one that shows
    const next = watching() ? order.find((i) => i === now || !stages[i].ready || stages[i].ready()) : now;
    const turning = next !== now;
    if (turning) show(next, FADE_MS);
    timer = setTimeout(turn, turning ? FADE_MS + REST_MS : 500);
  }
  return {
    set(on) {
      if (on === Boolean(timer)) return;
      clearTimeout(timer);
      timer = undefined;
      globe.classList.toggle("front", on);
      if (on) {
        wait(true);
        show(0, 0);
        timer = setTimeout(turn, REST_MS);
      } else {
        show(0, 0);
        wait(false);
      }
    },
  };
}
