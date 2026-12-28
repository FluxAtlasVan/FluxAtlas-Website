// Fills the table on data.html from countries.json, which can be edited by hand. In it, kind is "open" (free for any
// use), "ask" (needs an account, a request or a look at the terms) or "none", and metres is the finest cell size.
const countries = await fetch(new URL("countries.json", import.meta.url)).then((response) => response.json()).catch((error) => {
  document.getElementById("count").textContent = "The table could not be loaded. Check your connection, then reload the page.";
  throw error;
});
const body = document.getElementById("countries");
const find = document.getElementById("find");

const plain = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const add = (parent, tag, text, properties) => {
  const item = Object.assign(document.createElement(tag), { textContent: text }, properties);
  parent.append(item);
  return item;
};

for (const { name, kind, metres, about, link, inside, drone } of countries) {
  const row = add(body, "tr", "", {});
  row.dataset.name = plain(name);
  row.dataset.kind = kind;
  add(row, "th", name, { scope: "row" });
  const ground = add(row, "td", "");
  if (kind === "none") ground.textContent = "None found";
  else {
    if (kind === "ask") add(ground, "span", "Ask first", { className: "badge ask" }).after(" ");
    ground.append(`${metres ? `Down to ${metres} m. ` : ""}${about} `);
    if (link) {
      add(ground, "a", "Source", { href: link });
      row.className = "leads"; // the whole row opens the source
      row.addEventListener("click", ({ target }) => { if (!target.closest("a") && !String(getSelection())) location.assign(link); });
    }
  }
  // On a phone each of these has its heading beside it. See welcome.css.
  add(row, "td", inside?.join(", ") ?? "").dataset.head = "Inside FluxAtlas";
  add(row, "td", drone ? drone.toLocaleString("en-CA") : "None").dataset.head = "Pictures on OpenAerialMap";
}

// Three quarters of the countries have nothing finer than 30 m, so those wait behind a button. A search looks through all.
const all = document.getElementById("all-countries");
all.addEventListener("click", () => {
  const first = [...body.rows].find((row) => row.hidden);
  all.hidden = true;
  filter();
  first.scrollIntoView({ block: "center", behavior: "instant" });
});
function filter() {
  const wanted = plain(find.value.trim());
  let shown = 0;
  for (const row of body.rows) {
    row.hidden = wanted ? !row.dataset.name.includes(wanted) : row.dataset.kind === "none" && !all.hidden;
    shown += !row.hidden;
  }
  document.getElementById("count").textContent = wanted
    ? shown ? `${shown} of ${countries.length} countries and territories.` : "No country or territory has that name here."
    : `${countries.length} countries and territories. ${countries.filter(({ kind }) => kind === "open").length} have open ground heights finer than 30 m.`;
}
all.textContent = `Show the ${countries.filter(({ kind }) => kind === "none").length} without any too`;
all.hidden = false;
find.addEventListener("input", filter);
filter();
