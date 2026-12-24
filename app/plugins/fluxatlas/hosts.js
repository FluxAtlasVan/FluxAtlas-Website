// The only outside addresses that terrain may come from. The security policy in scripts/serve.mjs uses this
// list too. The published copy cannot give its worker a policy, so terrain.js checks the list itself.
export const TERRAIN_HOSTS = [
  "https://datacube.services.geo.ca", // Natural Resources Canada: catalogue
  "https://canelevation-dem.s3.ca-central-1.amazonaws.com", // and terrain
  "https://tnmaccess.nationalmap.gov", // USGS: catalogue
  "https://prd-tnm.s3.amazonaws.com", // and terrain
];

export function knownHost(url) {
  try { return TERRAIN_HOSTS.includes(new URL(url).origin); } catch { return false; }
}
