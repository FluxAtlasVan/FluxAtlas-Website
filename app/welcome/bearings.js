// The north arrow and distance scale on the globe.
const ARROW = `<button type="button" class="north" aria-label="Turn the map so north is up" title="North" hidden>
  <svg viewBox="0 0 24 40" aria-hidden="true"><text x="12" y="10">N</text><path d="M12 14 18 37 12 32 6 37Z"/></svg></button>`;
const ENOUGH = 0.8; // of the screen. Farther out than this, one arrow cannot be right for the whole globe

// The share of a width by height screen that the globe covers, from 0 to 1. x and y are its middle in pixels.
// Tilt is ignored, because it hardly matters until the globe already fills the screen.
export function globeShare({ width, height, x, y, zoom, latitude, fieldOfView }) {
  const radius = (512 * 2 ** zoom) / (2 * Math.PI) / Math.cos((latitude * Math.PI) / 180);
  const eye = height / 2 / Math.tan((fieldOfView * Math.PI) / 360); // from the camera to the nearest ground
  const seen = (radius * eye) / Math.sqrt(eye * (eye + 2 * radius)); // the outline, seen in perspective
  const n = 40; // checks a grid of n by n points
  let inside = 0;
  for (let i = 0; i < n * n; i++) {
    const across = ((i % n) + 0.5) * (width / n) - x;
    const down = (Math.floor(i / n) + 0.5) * (height / n) - y;
    if (Math.hypot(across, down) <= seen) inside++;
  }
  return inside / (n * n);
}

export function addBearings(map, scale, parent, still) {
  parent.innerHTML = ARROW;
  parent.append(scale.onAdd(map));
  const north = parent.querySelector(".north");
  const update = () => {
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    const centre = map.getCenter();
    const { x, y } = map.project(centre);
    north.hidden = globeShare({ width, height, x, y, zoom: map.getZoom(),
      latitude: centre.lat, fieldOfView: map.getVerticalFieldOfView() }) < ENOUGH;
    north.firstElementChild.style.rotate = `${-map.getBearing()}deg`;
  };
  north.addEventListener("click", () => map.easeTo({ bearing: 0, pitch: 0, duration: still ? 0 : 400 }));
  map.on("move", update);
  map.on("resize", update);
  update();
}
