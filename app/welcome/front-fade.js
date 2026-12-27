// The turning globe on the page fades back and forth between the satellite picture, with where water moved, and
// "Height above water". It stops once the visitor explores, and never runs for people who ask for less motion.
export const FADE_MS = 5000; // as in welcome.css, #globe.front
export const REST_MS = 5000;

// heights: what lowGround() returns. usual: the paint of the satellite view, as { layer: { property: value } }.
// watching() says whether anyone can see the globe now.
export function frontFade(map, globe, heights, usual, watching) {
  const other = { water: { "raster-opacity": 0 }, earth: { "raster-brightness-max": 0.45 }, "low-height": { "raster-opacity": 1 } };
  const start = { ...usual, "low-height": { "raster-opacity": 0 } };
  let timer;
  let high = false; // the heights are showing, or fading in

  function show(on, duration) {
    high = on;
    globe.classList.toggle("heights", on);
    for (const [layer, paint] of Object.entries(on ? other : start)) {
      for (const [property, value] of Object.entries(paint)) {
        map.setPaintProperty(layer, `${property}-transition`, { duration, delay: 0 });
        map.setPaintProperty(layer, property, value);
      }
    }
  }
  function turn() {
    // Without the heights there is nothing to fade to, so the satellite picture stays until they are here.
    const ready = watching() && (high || heights.ready());
    if (ready) show(!high, FADE_MS);
    timer = setTimeout(turn, ready ? FADE_MS + REST_MS : 500);
  }
  return {
    set(on) {
      if (on === Boolean(timer)) return;
      clearTimeout(timer);
      timer = undefined;
      globe.classList.toggle("front", on);
      if (on) {
        heights.wait(true);
        show(false, 0);
        timer = setTimeout(turn, REST_MS);
      } else {
        show(false, 0);
        map.setPaintProperty("low-height", "raster-opacity", 1); // for "Height above water" among the maps
        heights.wait(false);
      }
    },
  };
}
