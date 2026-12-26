// Which listed Canadian surveys really have ground heights near a place. The catalogue only gives
// rectangles, and a survey of New Brunswick has one that covers Prince Edward Island.
import { hasHeights } from "../plugins/fluxatlas/terrain.js";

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

// The years with heights within about 500 m. Only Canadian files are opened: the others are small tiles.
const canadian = (provider) => provider === "Natural Resources Canada";
export async function yearsWithHeights(sources, longitude, latitude) {
  const point = nationalGrid(longitude, latitude);
  const surveys = sources.filter(({ provider, url, year }) => year && (!canadian(provider) || url.endsWith("-dtm.tif")));
  const years = await Promise.all(surveys.map(async ({ provider, url, year }) =>
    (!canadian(provider) || await hasHeights(url, (epsg) => (epsg === 3979 ? point : null)) ? year : null)));
  return [...new Set(years.filter(Boolean))].sort();
}
