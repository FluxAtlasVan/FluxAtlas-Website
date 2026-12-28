// Fetches the workbench's files into the browser's cache while someone reads the page, so that it opens sooner.
// Only files, from our own site. The workbench itself does not start, so no map provider is contacted and no memory is used.
// scripts/workbench-files.mjs makes the list.
const AT_ONCE = 6;
const SETTLED_MS = 2000; // after the page has loaded, so that its own pictures and globe come first

// It is about 5 MB. Someone on a phone, or who saves data, only gets it when they reach for a button that needs it.
const spare = () => {
  const { saveData, effectiveType = "4g" } = navigator.connection ?? {};
  return !saveData && effectiveType === "4g" && !matchMedia("(pointer: coarse)").matches;
};

// root: the address of the workbench's folder. isOpen: whether it was opened, which makes this pointless.
export function headStart(root, buttons, isOpen) {
  let started = false;
  async function start() {
    if (started || isOpen()) return;
    started = true;
    try {
      const waiting = await (await fetch(new URL("welcome/workbench-files.json", root))).json();
      const worker = async () => {
        while (waiting.length && !isOpen()) {
          const file = new URL(waiting.shift(), root).href;
          // The workbench keeps its files for the next visit by itself.
          if (await globalThis.caches?.match(file)) continue;
          await (await fetch(file, { priority: "low" })).arrayBuffer();
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
    } catch { /* it then loads when it is opened, as it would without this */ }
  }
  for (const button of buttons) for (const reach of ["pointerenter", "focus", "touchstart"]) button.addEventListener(reach, start, { once: true, passive: true });
  const soon = () => setTimeout(() => {
    const go = () => { if (spare()) start(); };
    if (document.visibilityState === "visible") go();
    else document.addEventListener("visibilitychange", go, { once: true });
  }, SETTLED_MS);
  if (document.readyState === "complete") soon();
  else window.addEventListener("load", soon, { once: true });
}
