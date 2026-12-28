// The turning globe on the page goes round three maps: the satellite picture with where water moved, "Height above water"
// and "What drives erosion". It stops once the visitor explores, and never runs for people who ask for less motion.
export const FADE_MS = 3500;
export const REST_MS = 2500;
// MapLibre's own fades rush through the middle: most of the change comes in 40% of the time. This curve spreads it over 60%,
// so the globe looks as calm in less time.
const ease = (t) => (1 - Math.cos(Math.PI * t)) / 2;

// stages: { name, paint, ready }, the resting one first. paint is { layer: { property: number } }, and each stage names every
// layer that any of them changes. A stage whose maps have not come yet is skipped. watching() says whether anyone can
// see the globe now. wait(on) is told when the other maps should load, and when they are free for other uses again.
export function frontFade(map, globe, stages, watching, wait) {
  let timer;
  let frame;
  let now = 0;
  globe.style.setProperty("--fade", `${FADE_MS}ms`); // for the keys, in welcome.css

  function paint(from, to, part) {
    for (const [layer, properties] of Object.entries(to)) {
      for (const [property, value] of Object.entries(properties)) {
        const start = from[layer][property];
        if (part === 1) map.setPaintProperty(layer, property, value);
        else if (start !== value) map.setPaintProperty(layer, property, start + (value - start) * part);
      }
    }
  }
  function show(next, duration) {
    cancelAnimationFrame(frame);
    const from = stages[now].paint;
    const to = stages[next].paint;
    now = next;
    globe.dataset.front = stages[now].name;
    if (!duration) return paint(from, to, 1);
    const start = performance.now();
    const step = () => {
      const part = Math.min((performance.now() - start) / duration, 1);
      paint(from, to, ease(part));
      if (part < 1) frame = requestAnimationFrame(step);
    };
    step();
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
        // Each step is drawn as it is, without MapLibre's own fade on top.
        for (const [layer, properties] of Object.entries(stages[0].paint)) {
          for (const property of Object.keys(properties)) map.setPaintProperty(layer, `${property}-transition`, { duration: 0, delay: 0 });
        }
        show(0, 0);
        timer = setTimeout(turn, REST_MS);
      } else {
        show(0, 0);
        wait(false);
      }
    },
  };
}
