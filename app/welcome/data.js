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
  add(row, "td", inside?.join(", ") ?? "");
  add(row, "td", drone ? drone.toLocaleString("en-CA") : "None");
}

function filter() {
  const wanted = plain(find.value.trim());
  let shown = 0;
  for (const row of body.rows) {
    row.hidden = !row.dataset.name.includes(wanted);
    shown += !row.hidden;
  }
  document.getElementById("count").textContent = wanted
    ? shown ? `${shown} of ${countries.length} countries and territories.` : "No country or territory has that name here."
    : `${countries.length} countries and territories. ${countries.filter(({ kind }) => kind === "open").length} have open ground heights finer than 30 m.`;
}
find.addEventListener("input", filter);
filter();
