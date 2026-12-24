// EXPERIMENTAL. Shows the 3D comparison as points that can be turned, coloured by how far the surface moved.
// Drawn with the browser's own WebGL, so nothing is sent anywhere and no library is needed.
const [LOST, SAME, GAINED, UNSURE] = [[208, 47, 48], [239, 239, 239], [35, 112, 205], [150, 156, 160]];
const VIEW_ANGLE = (40 * Math.PI) / 180;

const VERTEX = `#version 300 es
in vec3 place; in vec3 facing; in vec3 colour;
uniform mat4 view; uniform float size; uniform vec3 light;
out vec3 shown;
void main() {
  gl_Position = view * vec4(place, 1.0);
  gl_PointSize = clamp(size / gl_Position.w, 2.0, 60.0);
  shown = colour * (0.72 + 0.28 * dot(facing, light));
}`;
const FRAGMENT = `#version 300 es
precision mediump float;
in vec3 shown; out vec4 result;
void main() {
  if (length(gl_PointCoord - 0.5) > 0.5) discard;
  result = vec4(shown, 1.0);
}`;

// One colour (0 to 255, three numbers) for a point.
export function colourOf(change, clear, scale) {
  if (!clear) return UNSURE;
  const share = Math.min(1, Math.abs(change) / scale);
  return SAME.map((from, i) => Math.round(from + share * ((change < 0 ? LOST : GAINED)[i] - from)));
}

export function reading(change, range, clear) {
  const cm = `${(100 * Math.abs(change)).toFixed(0)} cm`;
  const about = `± ${Math.max(1, Math.ceil(100 * range))} cm`;
  return clear ? `${change < 0 ? "Lost" : "Gained"} ${cm} ${about}` : `No clear change (${cm} ${about})`;
}

const minus = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const cross = ([a, b, c], [d, e, f]) => [b * f - c * e, c * d - a * f, a * e - b * d];
const unit = (a) => a.map((v) => v / Math.hypot(...a));

// Where the camera is, and its right, up and forward directions. Up is the third axis.
export function camera({ target, turn, tilt, away }) {
  const back = [Math.cos(tilt) * Math.cos(turn), Math.cos(tilt) * Math.sin(turn), Math.sin(tilt)];
  const right = [-Math.sin(turn), Math.cos(turn), 0];
  return { eye: target.map((v, i) => v + away * back[i]), right, up: cross(back, right), back };
}

// Column by column, as WebGL wants it.
export function viewMatrix(pose, aspect) {
  const { eye, right, up, back } = camera(pose);
  const [near, far] = [pose.away / 100, pose.away * 20];
  const f = 1 / Math.tan(VIEW_ANGLE / 2);
  const [a, b] = [(far + near) / (near - far), (2 * far * near) / (near - far)];
  const rows = [right.map((v) => (v * f) / aspect), up.map((v) => v * f), back.map((v) => v * a), back.map((v) => -v)];
  const shifts = [(-dot(right, eye) * f) / aspect, -dot(up, eye) * f, -dot(back, eye) * a + b, dot(back, eye)];
  return new Float32Array([0, 1, 2].flatMap((c) => rows.map((row) => row[c])).concat(shifts));
}

// Look straight at the steep part, from in front and a little above.
export function startPose({ points, facing }) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], out = [0, 0];
  for (let i = 0; i < points.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      low[k] = Math.min(low[k], points[i + k]);
      high[k] = Math.max(high[k], points[i + k]);
    }
    if (Math.abs(facing[i + 2]) < 0.6) { out[0] += facing[i]; out[1] += facing[i + 1]; }
  }
  const target = low.map((v, k) => (v + high[k]) / 2);
  return { target, turn: Math.hypot(...out) > 5 ? Math.atan2(out[1], out[0]) : -Math.PI / 2, tilt: 0.2,
    away: 0.75 * Math.hypot(...minus(high, low)) };
}

function program(gl) {
  const made = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(made, shader);
  }
  gl.linkProgram(made);
  if (!gl.getProgramParameter(made, gl.LINK_STATUS)) throw new Error("the 3D view could not start");
  return made;
}

// result comes from compare_3d in fluxatlas_session.py.
export function openView(result) {
  const box = document.createElement("dialog");
  box.className = "fluxatlas-view";
  box.setAttribute("aria-label", "3D comparison");
  box.innerHTML = `
    <div class="view-tools">
      <strong>3D comparison <em>Experimental</em></strong>
      <span class="view-choices" role="group" aria-label="What to show">
        <button type="button" data-show="change" aria-pressed="true">Change</button>
        <button type="button" data-show="first" aria-pressed="false">First scan</button>
        <button type="button" data-show="later" aria-pressed="false">Later scan</button>
      </span>
      <button type="button" data-action="reset-view">Reset the view</button>
      <button type="button" data-action="close-view">Close</button>
    </div>
    <canvas tabindex="0" aria-label="The bank in 3D. Arrow keys turn it, plus and minus zoom."></canvas>
    <div class="view-foot">
      <p class="view-key"><span></span><i></i><span></span><b></b><span>too small to be sure</span></p>
      <p data-part="view-reading" role="status"></p>
      <p>Drag to turn. Scroll or pinch to zoom. Shift-drag or right-drag to move. Point at the bank to read a distance.
        Places without a result are left empty in Change.</p>
    </div>`;
  document.body.append(box);
  const canvas = box.querySelector("canvas");
  const says = box.querySelector('[data-part="view-reading"]');
  const [lost, gained] = box.querySelectorAll(".view-key span");
  lost.textContent = `${result.scale_m} m lost`;
  gained.textContent = `${result.scale_m} m gained`;

  const measured = [];
  for (let i = 0; i < result.change.length; i++) if (!Number.isNaN(result.change[i])) measured.push(i);
  const pick = (from) => Float32Array.from(measured.flatMap((i) => [from[3 * i], from[3 * i + 1], from[3 * i + 2]]));
  const earth = (length, colour) => Uint8Array.from({ length }, (_, i) => colour[i % 3]);
  const sets = {
    change: { points: pick(result.points), facing: pick(result.facing),
      colour: Uint8Array.from(measured.flatMap((i) => colourOf(result.change[i], result.clear[i], result.scale_m))) },
    first: { points: result.points, facing: result.facing, colour: earth(result.points.length, [150, 184, 222]) },
    later: { points: result.later_points, facing: result.later_facing, colour: earth(result.later_points.length, [232, 178, 142]) },
  };

  const gl = canvas.getContext("webgl2", { antialias: true });
  if (!gl) says.textContent = "This browser cannot show 3D. The true cross-section still works.";
  let pose = startPose(result), shown = "change", waiting = false, uses;
  const buffers = {};
  if (gl) {
    uses = program(gl);
    gl.useProgram(uses);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0.965, 0.973, 0.976, 1);
    for (const [name, set] of Object.entries(sets)) {
      buffers[name] = gl.createVertexArray();
      gl.bindVertexArray(buffers[name]);
      for (const [attribute, data, type] of [["place", set.points, gl.FLOAT], ["facing", set.facing, gl.FLOAT], ["colour", set.colour, gl.UNSIGNED_BYTE]]) {
        const at = gl.getAttribLocation(uses, attribute);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, 3, type, type !== gl.FLOAT, 0, 0);
      }
    }
  }

  function draw() {
    waiting = false;
    if (!gl || !box.open) return;
    const ratio = window.devicePixelRatio || 1;
    const [width, height] = [canvas.clientWidth, canvas.clientHeight].map((v) => Math.max(1, Math.round(v * ratio)));
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniformMatrix4fv(gl.getUniformLocation(uses, "view"), false, viewMatrix(pose, width / height));
    gl.uniform1f(gl.getUniformLocation(uses, "size"), (2.3 * result.spacing_m * height) / (2 * Math.tan(VIEW_ANGLE / 2)));
    const { right, up, back } = camera(pose);
    gl.uniform3fv(gl.getUniformLocation(uses, "light"), unit(back.map((v, i) => v + 0.5 * up[i] - 0.5 * right[i])));
    gl.bindVertexArray(buffers[shown]);
    gl.drawArrays(gl.POINTS, 0, sets[shown].points.length / 3);
  }
  const redraw = () => { if (!waiting) { waiting = true; requestAnimationFrame(draw); } };

  function turnBy(x, y) {
    pose.turn -= x;
    pose.tilt = Math.min(1.55, Math.max(-1.2, pose.tilt + y));
    redraw();
  }
  function moveBy(x, y) {
    const { right, up } = camera(pose);
    const metres = (2 * pose.away * Math.tan(VIEW_ANGLE / 2)) / canvas.clientHeight;
    pose.target = pose.target.map((v, i) => v - x * metres * right[i] + y * metres * up[i]);
    redraw();
  }
  function zoomBy(times) {
    pose.away = Math.min(500, Math.max(0.5, pose.away * times));
    redraw();
  }

  // The nearest measured point under the pointer.
  function read(x, y) {
    if (shown !== "change") { says.textContent = ""; return; }
    const m = viewMatrix(pose, canvas.clientWidth / canvas.clientHeight);
    const at = sets.change.points;
    let best = -1, nearest = Infinity;
    for (let i = 0; i < measured.length; i++) {
      const [e, n, u] = [at[3 * i], at[3 * i + 1], at[3 * i + 2]];
      const w = m[3] * e + m[7] * n + m[11] * u + m[15];
      if (w <= 0 || w >= nearest) continue;
      const sx = (((m[0] * e + m[4] * n + m[8] * u + m[12]) / w + 1) / 2) * canvas.clientWidth;
      const sy = ((1 - (m[1] * e + m[5] * n + m[9] * u + m[13]) / w) / 2) * canvas.clientHeight;
      if (Math.hypot(sx - x, sy - y) < 7) { best = measured[i]; nearest = w; }
    }
    says.textContent = best < 0 ? "" : reading(result.change[best], result.range[best], result.clear[best]);
  }

  const held = new Map();
  canvas.addEventListener("pointerdown", (event) => {
    canvas.setPointerCapture(event.pointerId);
    held.set(event.pointerId, [event.offsetX, event.offsetY]);
  });
  canvas.addEventListener("pointermove", (event) => {
    const now = [event.offsetX, event.offsetY];
    const before = held.get(event.pointerId);
    if (!before) { read(...now); return; }
    const other = [...held].find(([id]) => id !== event.pointerId)?.[1];
    held.set(event.pointerId, now);
    const [x, y] = minus(now, before);
    if (other) {
      zoomBy(Math.hypot(...minus(before, other)) / Math.max(1, Math.hypot(...minus(now, other))));
      moveBy(x / 2, y / 2);
    } else if (event.shiftKey || event.buttons & 2) moveBy(x, y);
    else turnBy(x * 0.008, y * 0.008);
  });
  for (const name of ["pointerup", "pointercancel"]) canvas.addEventListener(name, (event) => held.delete(event.pointerId));
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    zoomBy(Math.exp(Math.max(-60, Math.min(60, event.deltaY)) * 0.004));
  }, { passive: false });
  canvas.addEventListener("keydown", (event) => {
    const act = { ArrowLeft: () => turnBy(-0.1, 0), ArrowRight: () => turnBy(0.1, 0), ArrowUp: () => turnBy(0, 0.1),
      ArrowDown: () => turnBy(0, -0.1), "+": () => zoomBy(0.85), "=": () => zoomBy(0.85), "-": () => zoomBy(1.18) }[event.key];
    if (act) { event.preventDefault(); act(); }
  });
  for (const button of box.querySelectorAll("[data-show]")) {
    button.addEventListener("click", () => {
      shown = button.dataset.show;
      for (const other of box.querySelectorAll("[data-show]")) other.setAttribute("aria-pressed", other === button);
      box.querySelector(".view-key").style.visibility = shown === "change" ? "" : "hidden";
      says.textContent = "";
      redraw();
    });
  }
  box.querySelector('[data-action="reset-view"]').addEventListener("click", () => { pose = startPose(result); redraw(); });
  box.querySelector('[data-action="close-view"]').addEventListener("click", () => box.close());
  const sized = new ResizeObserver(redraw);
  sized.observe(canvas);
  box.addEventListener("close", () => {
    sized.disconnect();
    gl?.getExtension("WEBGL_lose_context")?.loseContext(); // browsers allow only a few at once
    box.remove();
  });
  box.showModal();
  canvas.focus();
  redraw();
  return box;
}
