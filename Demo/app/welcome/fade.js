// Fades back and forth between two pictures, resting on each, until its button is pressed.
// After that, each press switches the picture. People who ask their computer for less motion start there.
export const FADE_MS = 2000; // as in welcome.css
export const REST_MS = 3000;

export function fader(button, show) {
  let timer;
  let first = true;
  const turn = (on) => { first = on; show(on); };
  const stop = () => { clearInterval(timer); timer = undefined; button.textContent = "Switch view"; };
  button.addEventListener("click", () => (timer ? stop() : turn(!first)));
  return {
    start() {
      stop();
      turn(true);
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      timer = setInterval(() => turn(!first), REST_MS + FADE_MS);
      button.textContent = "Pause";
    },
    stop,
  };
}
