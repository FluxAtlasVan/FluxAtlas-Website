// Which listed surveys of Canada, the US and New Zealand really have ground heights near a place. The lists only give
// rectangles, and a survey of New Brunswick has one that covers Prince Edward Island.
import { nzPosition } from "../plugins/fluxatlas/nz-lidar.js";
import { usPosition } from "../plugins/fluxatlas/us-lidar.js";

// Longitude and latitude to EPSG:3979, the national grid these files use (Lambert conformal conic).
export function nationalGrid(longitude, latitude) {
  const [a, f] = [6378137, 1 / 298.257222101];
  const e = Math.sqrt(2 * f - f * f);
  const rad = (degrees) => (degrees * Math.PI) / 180;
  const m = (p) => Math.cos(p) / Math.sqrt(1 - (e * Math.sin(p)) ** 2);
  const t = (p) => Math.tan(Math.PI / 4 - p / 2) / ((1 - e * Math.sin(p)) / (1 + e * Math.sin(p))) ** (e / 2);
  const [first, second] = [rad(49), rad(77)];
  const n = Math.log(m(first) / m(second)) / Math.log(t(first) / t(second));
  const scale = (a * m(first)) / (n * t(first) ** n);
  const radius = (p) => scale * t(p) ** n;
  const angle = n * rad(longitude + 95);
  return [radius(rad(latitude)) * Math.sin(angle), radius(first) - radius(rad(latitude)) * Math.cos(angle)];
}

// The years with heights within about 500 m. Files of other countries are not opened: they are small tiles.
export async function yearsWithHeights(sources, longitude, latitude) {
  const { hasHeights } = await import("../plugins/fluxatlas/terrain.js"); // brings half a megabyte, so only once someone asks
  const point = nationalGrid(longitude, latitude);
  const positions = { "Natural Resources Canada": (epsg) => (epsg === 3979 ? point : null), USGS: usPosition([longitude, latitude]),
    "Land Information New Zealand": nzPosition([longitude, latitude]) };
  const surveys = sources.filter(({ provider, url, year }) => year && (provider !== "Natural Resources Canada" || url.endsWith("-dtm.tif")));
  const years = await Promise.all(surveys.map(async ({ provider, url, year }) =>
    (!positions[provider] || await hasHeights(url, positions[provider]) ? year : null)));
  return [...new Set(years.filter(Boolean))].sort();
}
