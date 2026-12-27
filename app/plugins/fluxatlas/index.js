// Registers the FluxAtlas panel with GeoLibre. GeoLibre loads this file on its own, so the
// rest of the plugin is imported by its full address when the panel opens.
const PANEL_ID = "fluxatlas";

// GeoLibre throws a panel away when another tab is opened, and asks for it again later. Ours holds a visitor's work, so there is
// one panel for as long as the page is open. It is only taken out of the page and put back.
let kept;

function start(app) {
  const box = document.createElement("div");
  const panel = { box, closed: false, close: () => {}, forget: keepScroll(box) };
  import(new URL("plugins/fluxatlas/panel.js", document.baseURI)).then(({ render }) => {
    if (!panel.closed) panel.close = render(box, app);
  }).catch((error) => {
    box.textContent = `FluxAtlas could not start: ${error.message}`;
  });
  return panel;
}

// An element that leaves the page forgets how far it was scrolled. GeoLibre sometimes asks for the panel again and sometimes
// puts the old one back without asking, so this looks at the panel's own size: nothing while it is away.
function keepScroll(box) {
  let [shown, scrolled] = [false, 0];
  const scroller = () => {
    let one = box.parentElement;
    while (one && !/auto|scroll/.test(getComputedStyle(one).overflowY)) one = one.parentElement;
    return one;
  };
  const remember = ({ target }) => { if (shown && box.isConnected && target === scroller()) scrolled = target.scrollTop; };
  document.addEventListener("scroll", remember, true);
  const watch = new ResizeObserver(() => {
    const now = box.isConnected && box.offsetWidth > 0;
    if (now && !shown && scrolled) scroller()?.scrollTo(0, scrolled);
    shown = now;
  });
  watch.observe(box);
  return () => { document.removeEventListener("scroll", remember, true); watch.disconnect(); };
}

// On a phone the panel is a sheet that can be swiped away. GeoLibre's own way back is in a menu that we hide.
function offerReopen(box, app) {
  const button = Object.assign(document.createElement("button"), { type: "button", className: "fluxatlas-reopen", textContent: "Open the steps", hidden: true });
  button.addEventListener("click", () => app.openRightPanel(PANEL_ID));
  document.body.append(button);
  const watch = new ResizeObserver(() => {
    button.hidden = (box.isConnected && box.offsetWidth > 0) || !document.querySelector("[data-mobile-shell]");
  });
  watch.observe(box);
  watch.observe(document.documentElement); // a phone that is turned can change to the wide layout
  return () => { watch.disconnect(); button.remove(); };
}

export default {
  id: "fluxatlas",
  name: "FluxAtlas",
  version: "0.1.0",
  pluginApiVersion: "^1.0.0",
  restoresPanelCollapseState: true, // without this, GeoLibre closes the panel again whenever we open it
  activate(app) {
    // GeoLibre's own background is not used. panel.js adds ours, which the client can switch off.
    app.setBasemap("");
    // web/deployment.json opens this panel at startup.
    app.registerRightPanel({
      id: PANEL_ID, title: "FluxAtlas", defaultWidth: 380,
      render: (container) => {
        if (!kept) {
          kept = start(app);
          const [forget, away] = [kept.forget, offerReopen(kept.box, app)];
          kept.forget = () => { forget(); away(); };
        }
        const { box } = kept;
        container.replaceChildren(box);
        return () => { if (box.parentElement === container) box.remove(); }; // it may be shown elsewhere by now
      },
    });
  },
  deactivate(app) {
    app.unregisterRightPanel(PANEL_ID);
    if (kept) {
      kept.closed = true;
      kept.close();
      kept.forget();
      kept = undefined;
    }
  },
};
