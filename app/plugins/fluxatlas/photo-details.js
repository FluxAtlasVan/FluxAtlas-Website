// What a drone or phone wrote into a JPEG about how it was taken: where the camera was, how high, which way it looked, how
// wide it sees, and when. Only the first part of the file is read. Nothing here touches the page.
const FULL_FRAME = Math.hypot(36, 24); // mm. "Focal length in 35 mm film" compares diagonals
const MAKE = 0x010f, MODEL = 0x0110, EXIF = 0x8769, GPS = 0x8825, TAKEN = 0x9003, FOCAL_35 = 0xa405, ORIENTATION = 0x0112;
const refuse = (refused) => ({ refused });

// The parts of a JPEG before the picture itself: the Exif block, the XMP text, and the size in pixels.
function parts(view) {
  const found = { xmp: "" };
  const text = (from, length) => new TextDecoder("latin1").decode(new Uint8Array(view.buffer, view.byteOffset + from, length));
  let at = 2;
  while (at + 4 <= view.byteLength) {
    if (view.getUint8(at) !== 0xff) break;
    const mark = view.getUint8(at + 1);
    if (mark === 0xff) { at++; continue; }
    const length = view.getUint16(at + 2);
    if (mark === 0xda || length < 2 || at + 2 + length > view.byteLength) break;
    const body = at + 4;
    if (mark === 0xe1 && text(body, 6) === "Exif\0\0") found.exif ??= new DataView(view.buffer, view.byteOffset + body + 6, length - 8); // programs may add a second
    else if (mark === 0xe1 && text(body, 28).startsWith("http://ns.adobe.com/xap/1.0/")) found.xmp += text(body + 29, length - 31);
    else if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) Object.assign(found, { height: view.getUint16(body + 1), width: view.getUint16(body + 3) });
    at += 2 + length;
  }
  return found;
}

// One table of the Exif block, as { tag: value }.
function table(exif, at, little) {
  const values = {};
  const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
  const count = exif.getUint16(at, little);
  for (let i = 0; i < count; i++) {
    const entry = at + 2 + 12 * i;
    const [tag, type, many] = [exif.getUint16(entry, little), exif.getUint16(entry + 2, little), exif.getUint32(entry + 4, little)];
    if (!size[type] || many > 200) continue;
    const from = size[type] * many <= 4 ? entry + 8 : exif.getUint32(entry + 8, little);
    if (from + size[type] * many > exif.byteLength) continue;
    const one = (j) => {
      const p = from + j * size[type];
      if (type === 3) return exif.getUint16(p, little);
      if (type === 4) return exif.getUint32(p, little);
      if (type === 9) return exif.getInt32(p, little);
      if (type === 5) return exif.getUint32(p, little) / exif.getUint32(p + 4, little);
      if (type === 10) return exif.getInt32(p, little) / exif.getInt32(p + 4, little);
      return exif.getUint8(p);
    };
    const all = Array.from({ length: many }, (_, j) => one(j));
    values[tag] = type === 2 ? String.fromCharCode(...all).split("\0")[0] : many === 1 ? all[0] : all;
  }
  return values;
}

// { width, height, lng, lat, above, altitude, yaw, pitch, roll, craft, focal, day, camera }, or { refused }.
// above: metres over the take-off point. altitude: metres as the drone's GPS gives them. yaw: where the camera looked, in degrees clockwise from north. craft: where the drone pointed.
// pitch: degrees above the horizon, so -90 is straight down. focal: pixels. What the file does not say is undefined.
export function photoDetails(bytes) {
  const view = new DataView(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return refuse("This is not a JPEG photo.");
  const { exif, xmp, width, height } = parts(view);
  if (!width || !height) return refuse("The photo is damaged: its size could not be read.");
  let [main, more, gps] = [{}, {}, {}];
  try {
    if (exif) {
      const little = exif.getUint16(0) === 0x4949;
      main = table(exif, exif.getUint32(4, little), little);
      if (main[EXIF]) more = table(exif, main[EXIF], little);
      if (main[GPS]) gps = table(exif, main[GPS], little);
    }
  } catch { return refuse("The photo is damaged: its details could not be read."); }
  // DJI and others that copy it write these as attributes, or as elements in newer drones.
  const said = (name) => {
    const value = xmp.match(new RegExp(`drone-dji:${name}(?:="([^"]*)"|>([^<]*)<)`));
    const number = parseFloat(value?.[1] ?? value?.[2]);
    return Number.isFinite(number) ? number : undefined;
  };
  const degrees = (value, ref, minus) => (Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
    ? (value[0] + value[1] / 60 + value[2] / 3600) * (ref === minus ? -1 : 1) : undefined);
  const [lat, lng] = [said("GpsLatitude") ?? degrees(gps[2], gps[1], "S"), said("GpsLongitude") ?? said("GpsLongtitude") ?? degrees(gps[4], gps[3], "W")];
  const taken = more[TAKEN]?.match(/^(\d{4}):(\d\d):(\d\d)/);
  const focal35 = more[FOCAL_35];
  return {
    width, height, lat, lng, turned: (main[ORIENTATION] ?? 1) !== 1,
    above: said("RelativeAltitude"), altitude: said("AbsoluteAltitude") ?? (Number.isFinite(gps[6]) ? gps[6] * (gps[5] === 1 ? -1 : 1) : undefined),
    yaw: said("GimbalYawDegree"), pitch: said("GimbalPitchDegree"), roll: said("GimbalRollDegree"), craft: said("FlightYawDegree"),
    focal: focal35 > 0 ? (focal35 / FULL_FRAME) * Math.hypot(width, height) : undefined,
    day: taken ? taken.slice(1).join("-") : undefined, camera: [main[MAKE], main[MODEL]].filter(Boolean).join(" ").trim() || undefined,
  };
}
