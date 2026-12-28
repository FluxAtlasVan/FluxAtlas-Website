// Tells which of a map's sources are still loading and which failed, so that a blank area is explained.
// MapLibre says nothing by itself, and does not try a failed tile again until the visitor moves away and back.

// names() gives the sources that matter now, as { id: name }. tell() gets { loading, failed }, two lists of names, whenever
// that may have changed. Loading is only told after wait milliseconds, so that quick views do not flicker.
export function watchMap(map, names, tell, wait = 1000) {
  const tiles = new Map(); // failed tiles, each with its source's id
  const whole = new Set(); // sources that failed as a whole: a picture, or the file that describes the tiles
  let waiting;

  // A failed tile stops counting when it leaves the view (nothing uses it any more) or loads after all.
  const failed = (id) => whole.has(id) || [...tiles].some(([tile, source]) => source === id && tile.uses > 0 && tile.state === "errored");
  function look() {
    const shown = Object.entries(names()).filter(([id]) => map.getSource(id));
    const which = (test) => [...new Set(shown.filter(([id]) => test(id)).map(([, name]) => name))];
    return { loading: which((id) => !map.isSourceLoaded(id)), failed: which(failed) };
  }
  function check() {
    for (const [tile] of tiles) if (!(tile.uses > 0) || tile.state !== "errored") tiles.delete(tile);
    for (const id of whole) if (!map.getSource(id)) whole.delete(id);
    const now = look();
    if (now.loading.length) {
      waiting ??= setTimeout(() => {
        waiting = undefined; // so that it is asked again if more starts to load
        const later = look();
        if (later.loading.length) tell(later);
      }, wait);
      return;
    }
    clearTimeout(waiting);
    waiting = undefined;
    tell(now);
  }
  const events = ["sourcedata", "sourcedataloading", "moveend", "idle"];
  const problem = ({ sourceId, tile }) => {
    if (!sourceId) return;
    if (tile) tiles.set(tile, sourceId);
    else whole.add(sourceId);
    check();
  };
  for (const event of events) map.on(event, check);
  map.on("error", problem);

  return {
    check,
    failed,
    retry() {
      const again = new Set(Object.keys(names()).filter((id) => map.getSource(id) && failed(id)));
      for (const id of again) {
        const source = map.getSource(id);
        if (whole.delete(id)) {
          if (source.updateImage) source.updateImage({ url: source.url });
          else if (source.setUrl && source.url) source.setUrl(source.url);
          else if (source.setData) source.setData(source.serialize().data); // lines in one file
        }
        // MapLibre 6.22 needs a different way for each kind. Reloading a whole vector source waits forever for the tiles that had
        // failed. Reloading one picture tile that had failed draws it before it has come, which is an error.
        const places = [...tiles].filter(([, from]) => from === id).map(([tile]) => tile.tileID.canonical);
        if (places.length && source.type === "vector") map.refreshTiles(id, places.map(({ x, y, z }) => ({ x, y, z })));
        else if (places.length) map.refreshTiles(id);
      }
      for (const [tile, id] of tiles) if (again.has(id)) tiles.delete(tile);
      check();
    },
    stop() {
      clearTimeout(waiting);
      for (const event of events) map.off(event, check);
      map.off("error", problem);
    },
  };
}

// "relief", "relief and water change", "relief, sea floor and water change"
export const joined = (names) => [names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" and ");

// Fills a line that holds a text and a "Try again" button. A text that ends in … gets the turning circle.
export function statusLine(line, words, again) {
  return (text, retry = false) => {
    if (words.textContent !== text) words.textContent = text; // or a screen reader would repeat it
    again.hidden = !retry;
    line.classList.toggle("busy", text.endsWith("…"));
  };
}
