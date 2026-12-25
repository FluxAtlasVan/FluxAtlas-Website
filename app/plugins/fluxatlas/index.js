// Registers the FluxAtlas panel with GeoLibre. GeoLibre loads this file on its own, so the
// rest of the plugin is imported by its full address when the panel opens.
const PANEL_ID = "fluxatlas";

function render(app, container) {
  let close;
  let closed = false;
  import(new URL("plugins/fluxatlas/panel.js", document.baseURI)).then((panel) => {
    if (!closed) close = panel.render(container, app);
  }).catch((error) => {
    container.textContent = `FluxAtlas could not start: ${error.message}`;
  });
  return () => { closed = true; close?.(); };
}

export default {
  id: "fluxatlas",
  name: "FluxAtlas",
  version: "0.1.0",
  pluginApiVersion: "^1.0.0",
  activate(app) {
    // GeoLibre's own background is not used. panel.js adds ours, which the client can switch off.
    app.setBasemap("");
    // web/deployment.json opens this panel at startup.
    app.registerRightPanel({
      id: PANEL_ID, title: "FluxAtlas", defaultWidth: 380,
      render: (container) => render(app, container),
    });
  },
  deactivate(app) {
    app.unregisterRightPanel(PANEL_ID);
  },
};
