// The "Compare two public surveys" part of the panel. It needs no scan. The checks and the measuring are in Python:
// core/src/fluxatlas_core/surveys.py.
export const PAIR_PANEL = `
    <section data-part="pair" data-for="surveys">
      <h3>Compare two public surveys <span class="fluxatlas-tag">Experimental</span></h3>
      <p>No scan is needed. Where a government has flown lidar more than once, this shows what changed between two years,
        and measures how far a bank moved.</p>
      <p>Zoom in until the bank is in the middle of the map, then:</p>
      <button type="button" data-action="pair-find">Find surveys here</button>
      <p class="fluxatlas-small">Only the mapping agencies that cover the place, or the companies that host their maps, are asked. They will see roughly where you are
        looking.</p>
      <div data-part="pair-choice" hidden>
        <label>Earlier survey <select name="pair-earlier"></select></label>
        <label>Later survey <select name="pair-later"></select></label>
        <button type="button" data-action="pair-compare">Compare them</button>
        <p class="fluxatlas-small">Reads 1 km by 1 km around the place, and closes any scan you have open.</p>
      </div>
      <p data-part="pair-note" role="status"></p>
    </section>
`;

const CLOSE_ZOOM = 13;
const HALF_KM = 0.5;

// 1 km by 1 km around a place, as west, south, east, north.
export function around([longitude, latitude]) {
  const up = HALF_KM / 111.195;
  const across = up / Math.cos((latitude * Math.PI) / 180);
  return [longitude - across, latitude - up, longitude + across, latitude + up];
}

// "2020 · PEI Prince Edward Island 2020 1m · bare ground" without the year in front and the kind of ground behind.
export const surveyName = ({ label, year }) => label.replace(`${year} · `, "").replace(/ · bare ground$/, "");

// What the catalogue found, in one or two sentences.
export function foundWords({ sources, asked, failed, incomplete }) {
  const years = [...new Set(sources.map(({ year }) => year))].sort();
  const trouble = failed.length || incomplete ? " Not every survey could be checked, so there may be more. Try again later." : "";
  if (!asked.length) return "We do not know of public lidar here that a browser can read.";
  if (!years.length && failed.length) return `Could not reach ${failed.join(" or ")}. Try again later.`;
  if (!years.length) return `${asked.join(" and ")} had no dated survey with heights here.${trouble}`;
  if (years.length === 1) return `Only one dated survey has heights here, from ${years[0]}. It takes two to see change.${trouble}`;
  return `${sources.length} surveys have heights here: ${years.join(", ")}.${trouble}`;
}

// "2020", or a day such as "2020-07-01", as a number of years. NaN when it is not known.
export function inYears(when) {
  const [year, month = 1, day = 1] = when.split("-").map(Number);
  return when ? year + (month - 1) / 12 + (day - 1) / 365 : NaN;
}

// How fast, in metres a year, when the years are far enough apart for that to mean something. Otherwise null.
export function yearly({ mean_m, range_m }, { earlier, later }) {
  const years = Number((inYears(later.year) - inYears(earlier.year)).toFixed(1));
  if (!(years >= 3) || Math.abs(mean_m) <= range_m) return null;
  // Such as "Phase 4, flown 2017 to 2019". We count from the last year, so the real time between them can be longer or shorter.
  const spread = [earlier, later].some(({ label = "" }) => /flown \d{4} to \d{4}/.test(label));
  return { rate: Math.abs(mean_m / years).toFixed(2), years,
    care: `Banks often move in jumps.${spread ? " One survey was flown over more than one year, so the yearly figure is rough." : ""}` };
}

export function rateWords(moved, surveys) {
  const found = yearly(moved, surveys);
  return found ? ` That is about ${found.rate} m a year on average over ${found.years} years. ${found.care}` : "";
}

export class SurveyPair {
  // on.step runs something in the worker, like step() in panel.js. on.compared gets the answer.
  constructor(app, container, on) {
    Object.assign(this, { app, container, on, sources: [], centre: null });
    this.button("pair-find").addEventListener("click", () => this.find());
    this.button("pair-compare").addEventListener("click", () => this.compare());
    for (const which of ["earlier", "later"]) this.select(which).addEventListener("change", () => this.check());
  }

  part(name) { return this.container.querySelector(`[data-part="${name}"]`); }
  button(name) { return this.container.querySelector(`[data-action="${name}"]`); }
  select(which) { return this.container.querySelector(`select[name="pair-${which}"]`); }
  chosen(which) { return this.sources[Number(this.select(which).value)]; }
  say(text) { this.part("pair-note").textContent = text; }

  refresh(busy) {
    this.busy = busy;
    this.button("pair-find").disabled = busy;
    this.check();
  }

  bounds() { return around(this.centre); }

  // What is on the map now came from somewhere else, such as a project file.
  forget() { this.compared = null; }

  // Where the pair on the map was compared, and all surveys there from later years than its earlier one. Kept from then,
  // because someone may look for surveys at another place in the meantime.
  others() { return this.compared ?? { bounds: null, sources: [] }; }

  // The later survey must be from a later year.
  check() {
    const [earlier, later] = [this.chosen("earlier"), this.chosen("later")];
    this.button("pair-compare").disabled = this.busy || !earlier || !later || !(earlier.year < later.year);
  }

  find() {
    const map = this.app.getMap();
    this.part("pair-choice").hidden = true;
    if (map.getZoom() < CLOSE_ZOOM) return this.say("Zoom in closer first, so that only a kilometre or two of land shows.");
    const { lng, lat } = map.getCenter();
    this.centre = [lng, lat];
    this.say("");
    return this.on.step("surveys", "Looking for surveys", { place: this.centre, bounds: around(this.centre) }, (found) => {
      this.sources = found.sources.sort((a, b) => a.year.localeCompare(b.year));
      for (const which of ["earlier", "later"]) {
        this.select(which).replaceChildren(...this.sources.map((source, i) => new Option(`${source.year} · ${surveyName(source)}`, i)));
      }
      this.select("later").value = String(this.sources.length - 1);
      const enough = new Set(this.sources.map(({ year }) => year)).size > 1;
      this.part("pair-choice").hidden = !enough;
      this.say(foundWords(found));
      this.on.status(enough ? "Surveys found. Nothing is compared yet: check the two years, then press “Compare them”." : "");
      this.check();
    });
  }

  async compare() {
    const pair = { earlier: this.chosen("earlier"), later: this.chosen("later") };
    this.on.begin();
    this.say("");
    let passed = false;
    const bounds = this.bounds();
    const later = this.sources.filter(({ year }) => year > pair.earlier.year);
    await this.on.step("compareSurveys", "Downloading and comparing the two surveys", { ...pair, bounds }, (result) => {
      this.say(`${pair.earlier.year} and ${pair.later.year}, in ${result.cell_m} m cells. Heights above ${pair.later.height_reference}. ` +
        `${pair.later.credit}.`);
      this.compared = { bounds, sources: later };
      this.on.compared(pair, result);
      passed = result.passed;
    });
    const years = new Set(this.sources.map(({ year }) => year)).size;
    if (!passed && years > 2) this.say(`${this.part("pair-note").textContent} Another pair of years may work here.`.trim());
  }
}
