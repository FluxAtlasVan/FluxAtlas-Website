// The see-through panel over the globe, for comparing scans of the place in view. It only collects files.
// The workbench loads behind it meanwhile, and does the work.
const $ = (selector) => document.querySelector(selector);
const isLas = ({ name }) => /\.la[sz]$/i.test(name);
const isProject = ({ name }) => /\.fluxatlas$/i.test(name);
const isSurvey = (files) => (files.length === 1 && /\.tiff?$/i.test(files[0].name)) ||
  (files.length === 2 && [/\.bin$/i, /\.hdr$/i].every((ending) => files.some(({ name }) => ending.test(name))));

// What a person chose, as the workbench needs it, or null while something is missing.
// earlier holds the files of an earlier scan or survey. against is "earlier", "public" or "nothing".
export function request(scan, earlier, against) {
  if (!scan) return null;
  if (isProject(scan) || against === "nothing") return { files: [scan] };
  if (against === "public") return { files: [scan], search: true };
  if (earlier.length === 1 && isLas(earlier[0])) return { files: [earlier[0], scan] };
  return isSurvey(earlier) ? { files: [scan], survey: earlier } : null;
}

// Sorts dropped files into the two boxes. Returns null if they do not belong here.
export function sorted(files, scan) {
  if (files.length === 1 && (isProject(files[0]) || (isLas(files[0]) && !scan))) return { scan: files[0], earlier: null };
  if (files.length === 1 && isLas(files[0])) return { scan, earlier: files };
  if (files.length === 2 && files.every(isLas)) return { scan: files[1], earlier: [files[0]] }; // the workbench puts them in date order
  return isSurvey(files) ? { scan, earlier: files } : null;
}

export function uploadPanel({ prepare, open, workbenchOpen }) {
  const panel = $("#upload");
  let scan = null;
  let earlier = [];
  let forget; // stops the workbench that was made ready
  const against = () => panel.querySelector("[name=against]:checked").value;

  function show(message = "") {
    $("#upload-scan-name").textContent = scan?.name ?? "Drop a .las or .laz file here";
    $("#upload-scan-more").textContent = scan ? "Click to choose another" : "or anywhere on the map, or click to choose";
    $("#upload-earlier").hidden = against() !== "earlier";
    $("#upload-earlier-name").textContent = earlier.length ? earlier.map(({ name }) => name).join(" and ") : "Choose the earlier file";
    $("#upload-open").disabled = !request(scan, earlier, against());
    $("#upload-message").textContent = message;
  }

  function take(list) {
    const next = sorted([...list], scan);
    if (!next) return show("Please use .las or .laz scans, a survey as GeoTIFF or .bin with .hdr, or a .fluxatlas project.");
    scan = next.scan;
    if (next.earlier) {
      earlier = next.earlier;
      panel.querySelector("[value=earlier]").checked = true;
    }
    show();
  }

  $("#upload-scan").addEventListener("change", ({ target }) => {
    const [file] = target.files;
    target.value = ""; // so that the same file can be chosen again
    if (!file) return;
    if (!isLas(file) && !isProject(file)) return show("Please choose a .las or .laz scan or a .fluxatlas project.");
    scan = file;
    show();
  });
  $("#upload-earlier input").addEventListener("change", ({ target }) => {
    const files = [...target.files];
    target.value = "";
    if (!files.length) return;
    const good = isSurvey(files) || (files.length === 1 && isLas(files[0]));
    if (good) earlier = files;
    show(good ? "" : "Please choose one .las or .laz scan, one GeoTIFF, or a .bin with its .hdr.");
  });
  for (const choice of panel.querySelectorAll("[name=against]")) choice.addEventListener("change", () => show());
  $("#upload-open").addEventListener("click", () => {
    const { files, ...more } = request(scan, earlier, against());
    panel.classList.add("leaving"); // so its words do not show through the workbench
    open(files, more);
  });
  // Before the page's own handler, which belongs to the boxes further down the page.
  window.addEventListener("drop", (event) => {
    if (panel.hidden || workbenchOpen()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.dataTransfer.files.length) take(event.dataTransfer.files);
  }, true);

  return {
    get open() { return !panel.hidden; },
    show() {
      scan = null;
      earlier = [];
      panel.querySelector("[value=earlier]").checked = true;
      panel.classList.remove("leaving");
      panel.hidden = false;
      show();
      forget = prepare();
      $("#upload-scan").focus({ preventScroll: true });
    },
    // done: the workbench is taking over, so it stays.
    hide(done = false) {
      panel.hidden = true;
      if (!done) forget?.();
      forget = undefined;
    },
    place(text) { $("#upload-place").textContent = text; },
  };
}
