// Suggests the day a scan was made from its file name. The date stored inside a LAS file is the
// day it was exported, often weeks later, so it is not used.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export const EARLIEST = "2015-01-01";

export function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

// A real day, not in the future. The text must be YYYY-MM-DD.
export function isPossible(text) {
  const time = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === text
    && text >= EARLIEST && text <= today();
}

// Returns YYYY-MM-DD, or "" when the name has no date, or more than one.
export function dateFromName(name) {
  const found = new Set();
  const add = (year, month, day) => {
    const text = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (isPossible(text)) found.add(text);
  };
  const month = `(${MONTHS.join("|")})[a-z]*`;
  const after = new RegExp(`(?<![a-z])${month}[-_. ]*(\\d{1,2})(?:st|nd|rd|th)?[-_., ]+(20\\d\\d)(?!\\d)`, "gi");
  for (const [, m, d, y] of name.matchAll(after)) add(y, MONTHS.indexOf(m.toLowerCase()) + 1, d);
  if (!found.size) { // otherwise "Sept_7th_2025_10_23_15", which ends in a time, also looks like October 23
    for (const [, y, m, d] of name.matchAll(/(?<!\d)(20\d\d)[-_. ]?(\d\d)[-_. ]?(\d\d)(?!\d)/g)) add(y, m, d);
  }
  return found.size === 1 ? [...found][0] : "";
}
