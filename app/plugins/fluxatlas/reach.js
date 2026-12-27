// When could a moving edge reach something inland? A chance for each coming year, from where the edge was in the past.
// The limits below come from forecasts for 182 Australian beaches that were checked against later years, and for a frozen bluff in Alaska: docs/when-reached.md.
// Nothing here touches the page.

const FUTURES = 4000; // made-up futures. A chance from them is right to within 2%.
export const FEWEST = 4; // dates
export const SHORTEST = 8; // years from the first date to the last
export const FURTHEST = 20; // years ahead that we could check
const APART = 0.15; // the share of the record that two dates must be apart to show how far the edge wanders

// Numbers between 0 and 1, the same every time, so that the same lines always give the same answer.
function steady(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// rows: [{ when, metres }], the edge at each date, in metres from the thing at risk towards the water. From movement() in shorelines.js.
// Returns { now, until, chances: [{ year, chance }] }: the chance that yearly lines like these have shown the edge there at least
// once up to that year. What a storm does between them is not in it. now: metres that are left on the fitted line at the last date. Or { refused }.
export function reach(rows) {
  const n = rows.length;
  const last = rows.at(-1)?.when;
  const span = last - rows[0]?.when;
  if (n < FEWEST) return { refused: `it needs lines from at least ${FEWEST} dates, and there ${n === 1 ? "is" : "are"} ${n}` };
  if (span < SHORTEST) return { refused: `the lines must cover at least ${SHORTEST} years, and these cover ${span.toFixed(0)}` };

  // The steady part: a straight line through the dates.
  const [middle, mean] = ["when", "metres"].map((name) => rows.reduce((sum, row) => sum + row[name], 0) / n);
  const across = rows.reduce((sum, { when }) => sum + (when - middle) ** 2, 0);
  const rate = rows.reduce((sum, { when, metres }) => sum + (when - middle) * (metres - mean), 0) / across;
  const left = rows.map(({ when, metres }) => metres - mean - rate * (when - middle));
  const scatter = Math.sqrt(left.reduce((sum, v) => sum + v * v, 0) / (n - 2));
  const now = mean + rate * (last - middle);
  if (now <= 0) return { refused: "the edge is already there" };

  // The wandering part: how far the edge strays from that line, and further as time goes on.
  let [strayed, pairs] = [0, 0];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const years = rows[j].when - rows[i].when;
    if (years >= APART * span - 1e-9) { strayed += (left[j] - left[i]) ** 2 / years; pairs++; }
  }
  const wander = Math.sqrt(strayed / pairs);

  const random = steady(1);
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const ahead = Math.floor(Math.min(FURTHEST, span));
  const reached = new Array(ahead).fill(0);
  for (let f = 0; f < FUTURES; f++) {
    // With few dates the scatter itself is poorly known, so each future gets its own, as in Student's t.
    let squares = 0;
    for (let k = 0; k < n - 2; k++) squares += normal() ** 2;
    const wider = Math.sqrt((n - 2) / squares);
    const level = mean + normal() * wider * (scatter / Math.sqrt(n));
    const speed = rate + normal() * wider * (scatter / Math.sqrt(across));
    let strays = 0;
    for (let k = 0; k < ahead; k++) {
      strays += normal() * wider * wander;
      if (level + speed * (last + k + 1 - middle) + strays + normal() * wider * scatter <= 0) {
        for (let later = k; later < ahead; later++) reached[later]++;
        break;
      }
    }
  }
  return { now, until: last + ahead, chances: reached.map((count, k) => ({ year: Math.floor(last) + k + 1, chance: count / FUTURES })) };
}

// On beaches the chances held up to one half. Above that we said too much: of the places given 94%, 69% were reached.
// On a frozen bluff that wore away faster and faster, small chances were badly wrong: of the places given 2%, 40% were reached.
// Large ones held. So for anything but a beach this can warn, but never say that something is safe.
export function chanceWords(chance, beach) {
  if (chance > 0.5) return "more likely than not";
  if (!beach) return "we cannot say";
  return chance < 0.1 ? "under 10%" : `about ${Math.round(chance * 10) * 10}%`;
}

// The years to show: a few, from this year on.
export function yearsToShow(chances, thisYear) {
  const coming = chances.filter(({ year }) => year > thisYear);
  const fives = coming.filter(({ year }) => year % 5 === 0);
  return coming.length && !fives.includes(coming.at(-1)) ? [...fives, coming.at(-1)] : fives;
}
