// Shows pictures on GeoLibre's map and lets the client draw on it.
import { arrowHead } from "./arrow.js";

const ORDER = ["image", "baseline", "later", "scan", "change"]; // bottom to top; drawings go above all of them

export class SiteMap {
  constructor(app) {
    this.app = app;
    this.getMap = () => app.getMap();
    this.urls = new Map();
    // GeoLibre moves pictures above our drawings whenever its layer list changes. Undo that.
    this.raiseDrawings = () => {
      const map = this.getMap();
      const ids = map?.getStyle()?.layers.map(({ id }) => id).filter((id) => id.startsWith("fluxatlas-")) ?? [];
      const drawings = ids.filter((id) => id.startsWith("fluxatlas-draw-"));
      if (drawings.length && ids.slice(-drawings.length).some((id, i) => id !== drawings[i])) {
        for (const id of drawings) map.moveLayer(id);
      }
    };
  }

  get map() {
    const map = this.getMap();
    if (!map) throw new Error("Switch the map back to the standard 2D view first.");
    return map;
  }

  // Also registers the picture with GeoLibre, which can then hide it or fade it.
  show(name, title, { png, corners }, opacity = 1) {
    this.hide(name);
    this.map.off("styledata", this.raiseDrawings).on("styledata", this.raiseDrawings);
    const id = `fluxatlas-${name}`;
    const url = URL.createObjectURL(png);
    this.urls.set(name, url);
    this.map.addSource(id, { type: "image", url, coordinates: corners });
    const above = this.map.getStyle().layers.find((layer) => layer.id.startsWith("fluxatlas-draw-")
      || ORDER.slice(ORDER.indexOf(name) + 1).some((higher) => layer.id === `fluxatlas-${higher}`))?.id;
    this.map.addLayer({ id, type: "raster", source: id, paint: { "raster-fade-duration": 0, "raster-opacity": opacity } }, above);
    this.app.registerExternalNativeLayer({ id, name: title, type: "raster", opacity, nativeLayerIds: [id], sourceIds: [id] });
    // GeoLibre puts new layers on top, so move this one beneath the pictures that belong above it.
    const higher = ORDER.slice(ORDER.indexOf(name) + 1).find((other) => this.urls.has(other));
    if (higher) this.app.moveLayersToGroup([id], null, `fluxatlas-${higher}`);
  }

  has(name) { return this.urls.has(name); }

  // Changes a picture's opacity, through GeoLibre.
  fade(name, title, opacity) {
    const id = `fluxatlas-${name}`;
    if (this.urls.has(name)) this.app.registerExternalNativeLayer({ id, name: title, type: "raster", opacity, nativeLayerIds: [id], sourceIds: [id] });
  }

  hide(name) {
    if (!this.urls.has(name)) return;
    const id = `fluxatlas-${name}`;
    this.app.unregisterExternalNativeLayer(id);
    if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource(id)) this.map.removeSource(id);
    URL.revokeObjectURL(this.urls.get(name));
    this.urls.delete(name);
  }

  // Background maps go beneath our pictures. Their names do not start with fluxatlas-, so nothing here moves them.
  // Shows the background maps whose choice is in wanted, in the order given, and removes the others.
  // Does nothing to those already right, so it can be called whenever the map may have lost them.
  background(sources, layers, wanted) {
    const map = this.getMap();
    if (!map?.getStyle()) return;
    const ids = map.getStyle().layers.map(({ id }) => id);
    const shown = layers.filter(({ choice }) => [choice].flat().some((one) => wanted.has(one)));
    let above = ids.find((id) => /^(fluxatlas|shore)-/.test(id)); // ours, and the lines of old shores
    let highest = above ? ids.indexOf(above) : ids.length;
    for (const { choice, ...layer } of layers.toReversed()) { // from the top down
      const at = ids.indexOf(layer.id);
      if (shown.some(({ id }) => id === layer.id)) {
        if (!map.getSource(layer.source)) map.addSource(layer.source, sources[layer.source]);
        if (at < 0) map.addLayer(layer, above);
        else if (at > highest) map.moveLayer(layer.id, above); // two pictures of "Through the years" may change places
        else highest = at;
        above = layer.id;
      } else if (at >= 0) map.removeLayer(layer.id);
    }
    const used = new Set(shown.map(({ source }) => source));
    for (const id of Object.keys(sources)) if (!used.has(id) && map.getSource(id)) map.removeSource(id);
  }

  // The pictures of heights and change as they look now, bottom to top.
  looks() {
    const map = this.getMap();
    return ORDER.filter((name) => name !== "image" && map?.getLayer(`fluxatlas-${name}`)).map((name) => {
      const id = `fluxatlas-${name}`;
      const hidden = map.getLayoutProperty(id, "visibility") === "none";
      return { name, url: this.urls.get(name), opacity: hidden ? 0 : map.getPaintProperty(id, "raster-opacity") ?? 1 };
    });
  }

  zoomTo([west, south, east, north]) {
    this.map.fitBounds([[west, south], [east, north]], { padding: 60, animate: false, maxZoom: 24 });
  }

  clear() {
    if (!this.getMap()) return;
    this.map.off("styledata", this.raiseDrawings);
    for (const name of [...this.urls.keys()]) this.hide(name);
  }
}

// Click to add corners. The shape is finished with finish(), a double click or Enter.
// With line: true it draws one straight line, finished by its second click. With path: true, a line of many corners.
// fill is the opacity inside a shape.
// With single: true a new shape replaces the last one.
export class Drawer {
  constructor(site, name, { colour, fill = 0.25, line = false, path = false, single = line, onChange }) {
    Object.assign(this, { site, colour, fill, line, path, single, onChange });
    this.id = `fluxatlas-draw-${name}`;
    this.shapes = [];
    this.corners = null; // null when not drawing
    this.marks = []; // results to show with the shape: { from, to, colour, head }. head: draw an arrow
    this.click = (event) => {
      this.corners.push([event.lngLat.lng, event.lngLat.lat]);
      if (this.line && this.corners.length === 2) this.finish();
      else this.draw();
    };
    this.doubleClick = (event) => { event.preventDefault(); this.finish(); };
    this.key = (event) => {
      if (event.key === "Enter") { event.preventDefault(); this.finish(); }
      if (event.key === "Escape") this.cancel();
    };
  }

  start() {
    if (this.corners) return;
    const { map } = this.site;
    this.corners = [];
    map.on("click", this.click);
    map.on("dblclick", this.doubleClick);
    window.addEventListener("keydown", this.key);
    map.getCanvas().style.cursor = "crosshair";
    this.draw();
  }

  stop() {
    if (!this.corners) return;
    const { map } = this.site;
    map.off("click", this.click);
    map.off("dblclick", this.doubleClick);
    window.removeEventListener("keydown", this.key);
    map.getCanvas().style.cursor = "";
    this.corners = null;
  }

  finish() {
    // A double click also sends two single clicks, so drop repeated corners.
    const corners = (this.corners ?? []).filter((corner, i, all) => {
      if (i === 0) return true;
      const [a, b] = [corner, all[i - 1]].map((c) => this.site.map.project(c));
      return Math.hypot(a.x - b.x, a.y - b.y) > 3;
    });
    this.stop();
    if (corners.length >= (this.line || this.path ? 2 : 3)) this.shapes = this.single ? [corners] : [...this.shapes, corners];
    this.draw();
  }

  cancel() { this.stop(); this.draw(); }

  reset() { this.stop(); this.shapes = []; this.draw(); }

  draw() {
    const { map } = this.site;
    const shape = (type, coordinates) => ({ type: "Feature", properties: {}, geometry: { type, coordinates } });
    const features = this.marks.flatMap(({ from, to, colour, head }) => {
      const mark = (type, coordinates) => ({ ...shape(type, coordinates), properties: { colour } });
      if (!head) return [mark("LineString", [from, to])];
      const east = Math.cos((to[1] * Math.PI) / 180); // a degree east is this much shorter than a degree north
      const { neck, corners } = arrowHead([from, to].map(([x, y]) => [x * east, y]), 5 / 111_195, 4 / 111_195); // metres
      const [end, ...points] = [neck, ...corners].map(([x, y]) => [x / east, y]);
      return [mark("LineString", [from, end]), mark("Polygon", [[...points, points[0]]])];
    });
    features.push(...this.shapes.map((corners) => (this.line || this.path
      ? shape("LineString", corners) : shape("Polygon", [[...corners, corners[0]]]))));
    if (this.corners?.length) {
      features.push(shape("MultiPoint", this.corners));
      if (this.corners.length > 1) features.push(shape("LineString", this.corners));
    }
    const data = { type: "FeatureCollection", features };
    const source = map.getSource(this.id);
    if (source) source.setData(data);
    else {
      map.addSource(this.id, { type: "geojson", data });
      const add = (id, type, paint, filter) =>
        map.addLayer({ id: `${this.id}-${id}`, type, source: this.id, paint, ...(filter && { filter }) });
      add("fill", "fill", { "fill-color": ["coalesce", ["get", "colour"], this.colour], "fill-opacity": ["case", ["has", "colour"], 1, this.fill] }, ["==", ["geometry-type"], "Polygon"]);
      add("line", "line", { "line-color": ["coalesce", ["get", "colour"], this.colour], "line-width": ["case", ["all", ["has", "colour"], ["==", ["geometry-type"], "Polygon"]], 0, 2] });
      add("corners", "circle", { "circle-color": "#ffffff", "circle-radius": 4, "circle-stroke-color": this.colour, "circle-stroke-width": 2 },
        ["in", ["geometry-type"], ["literal", ["Point", "MultiPoint"]]]);
    }
    this.onChange();
  }

  remove() {
    this.stop();
    this.shapes = [];
    this.marks = [];
    const map = this.site.getMap();
    if (!map) return;
    for (const id of ["corners", "line", "fill"]) {
      if (map.getLayer(`${this.id}-${id}`)) map.removeLayer(`${this.id}-${id}`);
    }
    if (map.getSource(this.id)) map.removeSource(this.id);
  }
}
