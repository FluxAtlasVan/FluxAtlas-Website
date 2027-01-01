// Saves what the map shows, one picture after another, as a video file. The browser's own recorder makes it, so the pictures go
// nowhere. Each picture carries its year, its date and who made it, because a video gets passed on without this page.
const HOLD_MS = 900; // on each picture
const LAST_MS = 2000;
const LONG = 1280; // pixels along the longer side
const KINDS = ["video/mp4;codecs=avc1.640028", "video/mp4;codecs=avc1.42E01F", "video/mp4", "video/webm"]; // MP4 opens in most programs
const WARNING = "For looking, not for measuring: each picture shows one moment, and the water's edge moves with waves and water levels.";
const TIDES = { known: "The tide is predicted, without wind and storms.", unknown: "The tide was not compared." };

const kind = () => globalThis.MediaRecorder && KINDS.find((one) => MediaRecorder.isTypeSupported(one));
export const canFilm = () => Boolean(kind());

// Splits text into lines that fit.
function lines(context, text, width) {
  const out = [""];
  for (const word of text.split(/\s+/)) {
    const longer = `${out.at(-1)} ${word}`.trim();
    if (out.at(-1) && context.measureText(longer).width > width) out.push(word); else out[out.length - 1] = longer;
  }
  return out;
}

export function film(map) {
  const { width, height } = map.getCanvas();
  const canvas = document.createElement("canvas");
  const even = (value) => 2 * Math.round(value / 2); // video needs it
  canvas.width = even((LONG * width) / Math.max(width, height));
  canvas.height = even((LONG * height) / Math.max(width, height));
  const context = canvas.getContext("2d", { alpha: false });
  const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: kind(), videoBitsPerSecond: 8_000_000 });
  const parts = [];
  recorder.addEventListener("dataavailable", ({ data }) => parts.push(data));
  let held = Promise.resolve(); // until the picture before has been recorded long enough
  let picture = null;
  let dropped = false;

  // The browser empties the map's canvas after drawing it, so it is copied while the map draws.
  const copy = () => new Promise((resolve) => {
    map.once("render", () => {
      const image = new OffscreenCanvas(canvas.width, canvas.height);
      image.getContext("2d").drawImage(map.getCanvas(), 0, 0, canvas.width, canvas.height);
      resolve(image);
    });
    map.triggerRepaint();
  });

  function write(title, about) {
    const edge = 24;
    const wide = canvas.width - 2 * edge;
    const rows = [["700 44px system-ui, sans-serif", 50, [title]]];
    const credit = map.getContainer().querySelector(".maplibregl-ctrl-attrib-inner")?.textContent ?? "";
    for (const [font, high, text] of [["20px system-ui, sans-serif", 27, about], ["14px system-ui, sans-serif", 19, `${WARNING} ${/ tide /.test(about) ? TIDES.known : TIDES.unknown} ${credit}`]]) {
      context.font = font;
      rows.push([font, high, lines(context, text, wide)]);
    }
    const tall = rows.reduce((sum, [, high, text]) => sum + high * text.length, 2 * edge);
    context.fillStyle = "rgb(0 0 0 / 65%)";
    context.fillRect(0, canvas.height - tall, canvas.width, tall);
    context.fillStyle = "#fff";
    context.textBaseline = "top";
    let y = canvas.height - tall + edge;
    for (const [font, high, text] of rows) { context.font = font; for (const line of text) { context.fillText(line, edge, y); y += high; } }
  }

  // A video gets a frame when its canvas changes, so the same picture is drawn again and again.
  async function hold(ms) {
    if (recorder.state === "inactive") recorder.start(); else recorder.resume();
    for (const end = performance.now() + ms; performance.now() < end && !dropped;) {
      context.drawImage(picture, 0, 0);
      await new Promise((resolve) => { setTimeout(resolve, 40); });
    }
    if (!dropped) recorder.pause();
  }

  return {
    // Returns once the picture has been copied, so that the map can go on to the next one meanwhile.
    async add(title, about) {
      await held;
      if (dropped) return;
      context.drawImage(await copy(), 0, 0);
      write(title, about);
      picture = new OffscreenCanvas(canvas.width, canvas.height);
      picture.getContext("2d").drawImage(canvas, 0, 0);
      held = hold(HOLD_MS);
    },
    // Returns the file, or null when there were no pictures.
    async end() {
      await held;
      if (!picture || dropped) return null;
      await hold(LAST_MS);
      await new Promise((resolve) => { recorder.addEventListener("stop", resolve, { once: true }); recorder.stop(); });
      return new Blob(parts, { type: recorder.mimeType.split(";")[0] });
    },
    drop() {
      dropped = true;
      if (recorder.state !== "inactive") recorder.stop();
    },
  };
}
