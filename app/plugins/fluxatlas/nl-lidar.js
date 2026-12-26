// Finds the four national lidar surveys of the Netherlands: AHN2 to AHN5. nl-lidar.txt, made by scripts/make_nl_lidar.py, says
// in which years each square kilometre was flown, so nobody is asked until a survey is chosen. The heights come from map
// services that https://www.ahn.nl/dataroom links to. The "current" service of PDOK is not used here, because it could move
// to a newer survey one day, and our dates would then be wrong.
const SERVICE = "https://api.ellipsis-drive.com/v3/ogc/wcs/";
const SURVEYS = { // the ids of the service and of its layer of ground heights
  AHN2: ["e96b10b9-e964-414c-958c-57a9dbe24e62", "f380e0a0-4446-4d79-b2d1-3d4df40cbc93"],
  AHN3: ["69f81443-c000-4479-b08f-2078e3570394", "393408cf-842d-4181-af87-94f6123bdff0"],
  AHN4: ["8b60a159-42ed-480c-ba86-7f181dcf4b8a", "54e1e21c-50fe-42a4-b9fb-1f25ccb199af"],
  AHN5: ["51e11c02-1065-463d-a0b0-263d80293b16", "41eaf86f-fa84-48f7-a949-355044ed0e4e"],
};
const GRID = { epsg: 28992, cell: 0.5, most: 2048 }; // it sends at most 2048 by 2048 cells at a time
const [WEST, NORTH] = [10_000, 620_000]; // the corner of the squares in the list, in metres of the Dutch grid
const AROUND_M = 540; // half of the 1 km that is compared, and a little more because the grid is turned

// Longitude and latitude to metres of the Dutch grid (EPSG:28992), by the usual series around Amersfoort. Good to about 1 m,
// so it is only used to look up squares.
export function dutchGrid([longitude, latitude]) {
  const [p, l] = [0.36 * (latitude - 52.1551744), 0.36 * (longitude - 5.38720621)];
  const sum = (terms) => terms.reduce((total, [i, j, factor]) => total + factor * p ** i * l ** j, 0);
  return [
    155_000 + sum([[0, 1, 190094.945], [1, 1, -11832.228], [2, 1, -114.221], [0, 3, -32.391], [1, 0, -0.705], [3, 1, -2.34], [1, 3, -0.608], [0, 2, -0.008], [2, 3, 0.148]]),
    463_000 + sum([[1, 0, 309056.544], [0, 2, 3638.893], [2, 0, 73.077], [1, 2, -157.984], [3, 0, 59.788], [0, 1, 0.433], [2, 2, -6.439], [1, 1, -0.032], [0, 4, 0.092], [1, 4, -0.054]]),
  ];
}

// The surveys that were flown at a place: { survey, first, last }, with the years of all flights within half a kilometre.
export function dutchYearsAt(list, point) {
  const [legend, ...lines] = list.trim().split("\n");
  const years = Object.fromEntries(legend.split(" ").map((entry) => [entry[0], entry.slice(1).split("-")]));
  const [east, north] = dutchGrid(point);
  const square = ([x, y]) => [Math.floor((x - WEST) / 1000), Math.floor((NORTH - y) / 1000)];
  const flown = (rows, [column, row]) => {
    let left = column;
    for (const [, count, letter] of (rows[row] ?? "").matchAll(/(\d*)([a-zA-Z.])/g)) {
      left -= Number(count || 1);
      if (left < 0) return years[letter];
    }
    return undefined;
  };
  return lines.flatMap((line) => {
    const [survey, squares] = line.split(" ");
    const rows = squares.split("/");
    if (!flown(rows, square([east, north]))) return [];
    const near = [-1, 1].flatMap((x) => [-1, 1].map((y) => flown(rows, square([east + x * AROUND_M, north + y * AROUND_M])))).filter(Boolean);
    near.push(flown(rows, square([east, north])));
    return [{ survey, first: near.map(([first]) => first).sort()[0], last: near.map(([, last]) => last).sort().at(-1) }];
  });
}

export async function searchNlLidar(place, ground) {
  const response = await fetch(new URL("./nl-lidar.txt", import.meta.url));
  if (!response.ok) throw new Error(`the list of flights is missing (error ${response.status})`);
  return dutchYearsAt(await response.text(), place).map(({ survey, first, last }) => {
    const [service, layer] = SURVEYS[survey];
    return { year: last, label: `${survey}, flown ${first === last ? `in ${last}` : `${first} to ${last}`} · ${ground}`, grid: GRID,
      url: `${SERVICE}${service}?service=WCS&version=1.0.0&request=GetCoverage&requestedEpsg=28992&coverage=${layer}` +
        "&crs=EPSG:28992&bbox={west},{south},{east},{north}&width={columns}&height={rows}&format=GeoTIFF" };
  });
}
