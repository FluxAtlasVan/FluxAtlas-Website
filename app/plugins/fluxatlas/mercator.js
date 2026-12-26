// Longitude and latitude to the flat grid that UTM and New Zealand's maps use, to about a metre: enough to name a file.
// middle is the longitude of the middle line. east and north are added so that no number is negative.
export function transverseMercator([longitude, latitude], { middle, east, north }) {
  const [a, f] = [6378137, 1 / 298.257222101];
  const e2 = 2 * f - f * f;
  const phi = (latitude * Math.PI) / 180;
  const nu = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const t = Math.tan(phi) ** 2;
  const c = (e2 / (1 - e2)) * Math.cos(phi) ** 2;
  const w = (((longitude - middle) * Math.PI) / 180) * Math.cos(phi);
  const m = a * ((1 - e2 / 4 - (3 * e2 ** 2) / 64) * phi - ((3 * e2) / 8 + (3 * e2 ** 2) / 32) * Math.sin(2 * phi)
    + ((15 * e2 ** 2) / 256) * Math.sin(4 * phi));
  return [east + 0.9996 * nu * (w + ((1 - t + c) * w ** 3) / 6),
    north + 0.9996 * (m + nu * Math.tan(phi) * (w ** 2 / 2 + ((5 - t + 9 * c) * w ** 4) / 24))];
}
