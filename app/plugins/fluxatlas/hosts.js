// The only outside addresses that terrain may come from. The security policy in scripts/serve.mjs uses this
// list too. The published copy cannot give its worker a policy, so providers.js checks the list itself.
export const TERRAIN_HOSTS = [
  "https://datacube.services.geo.ca", // Natural Resources Canada: catalogue
  "https://canelevation-dem.s3.ca-central-1.amazonaws.com", // and terrain
  "https://prd-tnm.s3.amazonaws.com", // USGS
  "https://noaa-nos-coastal-lidar-pds.s3.us-east-1.amazonaws.com", // NOAA: dated surveys of the US coast
  "https://srsp-open-data.s3.eu-west-2.amazonaws.com", // Scotland
  "https://service.pdok.nl", // the Netherlands: the newest heights
  "https://api.ellipsis-drive.com", // and each national survey by itself
  "https://geo.api.vlaanderen.be", // Flanders
  "https://data.geopf.fr", // France
  "https://dgm.stac.lgln.niedersachsen.de", // Lower Saxony: catalogues of ground
  "https://dom.stac.lgln.niedersachsen.de", // and surface,
  "https://dgm1.s3.eu-de.cloud-object-storage.appdomain.cloud", // and the terrain
  "https://dom1.s3.eu-de.cloud-object-storage.appdomain.cloud",
  "https://www.geodaten-mv.de", // Mecklenburg-Vorpommern
  "https://wcs.geonorge.no", // Norway
  "https://teenus.maaamet.ee", // Estonia
  "https://data.geo.admin.ch", // Switzerland
  "https://nz-elevation.s3-ap-southeast-2.amazonaws.com", // New Zealand
  "https://stac.pgc.umn.edu", // ArcticDEM: catalogue
  "https://pgc-opendata-dems.s3.us-west-2.amazonaws.com", // and heights
];

export function knownHost(url) {
  try { return TERRAIN_HOSTS.includes(new URL(url).origin); } catch { return false; }
}
