"use strict";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));
const canvas = $("#canvas");
const context = canvas.getContext("2d");
const overlay = $("#overlay");

let socket = null;
let chip = location.hash === "#edit" ? "edit" : "big";
let state = null;
let practice = null;
let mouse = { x: 0, y: 0 };
let press = null;          // where the left button went down, in view pixels
let panFrom = null;
let spaceDown = false;
let flashed = "";
let toastTimer = 0;
let sent = 0;              // edits sent on this connection

/* Messages that can change the drawing: the old verdict no longer stands. */
const edits = (message) => message.type === "cmd"
  ? ["undo", "redo", "delete"].includes(message.name)
  : message.type === "mouse" && message.action !== "move" && state && state.mode !== "select";

function send(message) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  if (edits(message)) { message.seq = ++sent; showVerdict(); }
  socket.send(JSON.stringify(message));
}
const command = (name, arg) => send({ type: "cmd", name, arg });

function connect() {
  if (socket) { socket.onclose = null; socket.close(); }
  state = null;
  sent = 0;
  showVerdict();
  socket = new WebSocket(`ws://${location.host}/ws?chip=${chip}`);
  socket.binaryType = "blob";
  socket.onopen = () => { $("#offline").hidden = true; resize(true); };
  socket.onclose = () => { state = null; showVerdict(); $("#offline").hidden = false; setTimeout(connect, 1000); };
  socket.onmessage = async (event) => {
    if (typeof event.data !== "string") {
      const image = await createImageBitmap(event.data);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      image.close();
      return;
    }
    const message = JSON.parse(event.data);
    if (message.type === "state" && message.chip === chip) { state = message; render(); }
    else if (message.type === "toast") toast(message.text);
    else if (message.type === "reload") location.reload();
  };
}

// closing would lose what only the server's memory holds, or an edit still on its way
window.addEventListener("beforeunload", (event) => {
  if (state && (state.dirty || sent > state.ack)) event.preventDefault();
});

function toast(text) {
  const element = $("#toast");
  element.textContent = text;
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 3200);
}

// ------------------------------------------------------------------ geometry

const ratio = () => window.devicePixelRatio || 1;

function resize(force) {
  const width = Math.round(canvas.clientWidth * ratio());
  const height = Math.round(canvas.clientHeight * ratio());
  if (!force && width === canvas.width && height === canvas.height) return;
  canvas.width = width;
  canvas.height = height;
  send({ type: "resize", w: width, h: height });
}

/* layout µm -> CSS pixels on the stage */
function toScreen(x, y) {
  const [left, bottom, right, top] = state.box;
  return [(x - left) * canvas.clientWidth / (right - left),
          (top - y) * canvas.clientHeight / (top - bottom)];
}

function position(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: (event.clientX - rect.left) * ratio(), y: (event.clientY - rect.top) * ratio() };
}

// ------------------------------------------------------------------- drawing

function element(tag, attributes, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text) node.textContent = text;
  return node;
}

function screenRect(box, pad) {
  const [x1, y1] = toScreen(box[0], box[3]);
  const [x2, y2] = toScreen(box[2], box[1]);
  return { x: x1 - pad, y: y1 - pad, width: x2 - x1 + 2 * pad, height: y2 - y1 + 2 * pad };
}

function drawOverlay() {
  const marks = [];
  for (const violation of state.violations) {
    const inner = screenRect(violation.box, 0);
    inner.width = Math.max(inner.width, 2);
    inner.height = Math.max(inner.height, 2);
    marks.push(element("rect", { class: "badfill", ...inner }));
    const cx = inner.x + inner.width / 2;
    const cy = inner.y + inner.height / 2;
    const radius = Math.max(22, Math.hypot(inner.width, inner.height) / 2 + 8);
    marks.push(element("circle", { class: "bad pulse", cx, cy, r: radius }));
  }
  for (const step of state.history.slice(0, state.cursor)) {
    if (step.actor !== "you" && step.box) {
      marks.push(element("rect", { class: "agent-made", rx: 4, ...screenRect(step.box, 4) }));
    }
  }
  const last = state.history[state.cursor - 1];
  overlay.querySelectorAll(".by-agent, .by-agent-label").forEach((node) => {
    // keep the running animation; only follow zoom and pan
    if (last && node.dataset.key === flashed) {
      const rect = screenRect(last.box, 10);
      if (node.tagName === "rect") Object.entries(rect).forEach(([k, v]) => node.setAttribute(k, v));
      else { node.setAttribute("x", rect.x); node.setAttribute("y", rect.y - 8); }
    } else node.remove();
  });
  overlay.querySelectorAll(".bad, .badfill, .agent-made").forEach((node) => node.remove());
  overlay.append(...marks);
  if (last && last.actor !== "you" && last.box) {
    const key = `${state.cursor}:${last.text}:${last.box}`;
    if (key !== flashed) {
      flashed = key;
      const rect = screenRect(last.box, 10);
      const ring = element("rect", { class: "by-agent", rx: 8, ...rect });
      const label = element("text", { class: "by-agent-label", x: rect.x, y: rect.y - 8 }, last.actor);
      ring.dataset.key = label.dataset.key = key;
      overlay.append(ring, label);
    }
  }
}

function drawScale() {
  const [left, , right] = state.box;
  const perPixel = (right - left) / canvas.clientWidth;
  const rough = perPixel * 140;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [5, 2, 1].map((m) => m * power).find((value) => value <= rough) || power;
  $("#scale i").style.width = `${step / perPixel}px`;
  $("#scale em").textContent = step >= 1 ? `${step} µm` : `${Math.round(step * 1000)} nm`;
}

function item(list, parts, onclick, className) {
  const row = document.createElement("li");
  row.append(...parts);
  if (onclick) row.onclick = onclick;
  if (className) row.className = className;
  list.append(row);
}

function span(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function goto(box) {
  const grow = Math.max(2, (box[2] - box[0]) / 2, (box[3] - box[1]) / 2);
  command("goto", [box[0] - grow, box[1] - grow, box[2] + grow, box[3] + grow]);
}

function showVerdict() {
  const known = state && state.checked && state.ack >= sent;
  const count = known ? state.violations.length : 0;
  $("#verdict").classList.toggle("checking", !known);
  $("#verdict").classList.toggle("bad", count > 0);
  $("#verdict strong").textContent =
    !known ? "Checking" : count ? `${count} error${count > 1 ? "s" : ""}` : "Clean";
  if (state) $("#verdict small").textContent = state.rules;
}

let shown = null;
function render() {
  document.body.classList.toggle("view-only", !state.editable);
  $("#chipname").textContent = `${state.title} · ${state.file} · sky130`
    + (state.editable ? (state.dirty ? " · unsaved changes" : " · saved") : " · view only");
  $$("[data-mode]").forEach((b) => b.classList.toggle("on", b.dataset.mode === state.mode));
  $$("[data-layer]").forEach((b) => b.classList.toggle("on", b.dataset.layer === state.layer));
  $("#devices").classList.toggle("on", state.devices);
  $("#save").classList.toggle("attention", state.dirty);

  showVerdict();
  const violations = $("#violations");
  violations.replaceChildren();
  for (const violation of state.violations.slice(0, 30)) {
    item(violations, [span("code", "", violation.rule), violation.message], () => goto(violation.box));
  }

  const history = $("#history");
  history.replaceChildren();
  state.history.map((step, index) => [step, index]).reverse().forEach(([step, index]) => {
    item(history, [span("span", `who ${step.actor === "you" ? "" : "agent"}`, step.actor), step.text],
         step.box && (() => goto(step.box)), index >= state.cursor ? "undone" : "");
  });
  if (!state.history.length) history.append(span("li", "empty", "No changes yet."));

  const agent = state.agent;
  const pill = $("#agent");
  pill.hidden = !(agent.recorded || (agent.note && agent.age < 60));
  pill.textContent = (agent.recorded ? "RECORDED RUN (replay) · " : "Agent · ") + agent.note;

  drawScale();
  drawOverlay();
  if (shown !== null && state.shown !== shown) $("#verdict").animate(
    [{ background: "var(--red-soft)" }, { background: "transparent" }], { duration: 900 });
  shown = state.shown;
}

// --------------------------------------------------------------------- input

const clickTools = () => state && state.mode !== "select";
let movePending = null;
/* Moves are sent once per frame, but always before the click that follows. */
function flushMove() {
  const move = movePending;
  movePending = null;
  if (move) send(move);
}
const mousePacket = (action, at, event, buttons) => ({
  type: "mouse", action, x: at.x, y: at.y, buttons,
  keys: (event.shiftKey ? 1 : 0) + (event.ctrlKey ? 2 : 0) + (event.altKey ? 4 : 0),
});
function mouseMessage(action, at, event, buttons) {
  flushMove();
  send(mousePacket(action, at, event, buttons));
}
function click(at, event) {
  mouseMessage("press", at, event, 1);
  mouseMessage("release", at, event, 1);
}

canvas.addEventListener("contextmenu", (event) => event.preventDefault());
canvas.addEventListener("mousedown", (event) => {
  event.preventDefault();
  canvas.focus();
  const at = position(event);
  const pan = event.button !== 0 || spaceDown || !state || !state.editable;
  if (pan) { panFrom = at; canvas.style.cursor = "grabbing"; return; }
  press = at;
  // Drawing and moving work by click … click; a drag is turned into the same.
  if (clickTools()) click(at, event);
  else mouseMessage("press", at, event, 1);
});

window.addEventListener("mousemove", (event) => {
  const at = position(event);
  mouse = at;
  if (panFrom) {
    send({ type: "pan", dx: at.x - panFrom.x, dy: at.y - panFrom.y });
    panFrom = at;
    return;
  }
  if (event.target !== canvas && !press) return;
  if (state) {
    const [left, bottom, right, top] = state.box;
    const x = left + at.x / canvas.width * (right - left);
    const y = top - at.y / canvas.height * (top - bottom);
    $("#coords").textContent = `x ${x.toFixed(2)}  y ${y.toFixed(2)} µm`;
  }
  if (!state || !state.editable) return;
  if (!movePending) requestAnimationFrame(flushMove);
  movePending = mousePacket("move", at, event, clickTools() ? 0 : (press ? 1 : 0));
});

window.addEventListener("mouseup", (event) => {
  if (panFrom) { panFrom = null; canvas.style.cursor = ""; return; }
  if (!press) return;
  const at = position(event);
  const dragged = Math.hypot(at.x - press.x, at.y - press.y) > 8 * ratio();
  press = null;
  if (!clickTools()) mouseMessage("release", at, event, 1);
  else if (dragged && state.mode !== "path") { mouseMessage("move", at, event, 0); click(at, event); }
});

canvas.addEventListener("dblclick", (event) => {
  if (state && state.editable) mouseMessage("double", position(event), event, 1);
});

canvas.addEventListener("wheel", (event) => {
  event.preventDefault();
  const at = position(event);
  const delta = event.deltaY || event.deltaX;
  send({ type: "zoom", x: at.x, y: at.y, factor: Math.exp(Math.sign(delta) * Math.min(Math.abs(delta), 100) / 400) });
}, { passive: false });

$$("[data-mode]").forEach((b) => { b.onclick = () => command("mode", b.dataset.mode); });
$$("[data-layer]").forEach((b) => { b.onclick = () => command("layer", b.dataset.layer); });
$$("[data-cmd]").forEach((b) => {
  b.onclick = () => {
    if (b.dataset.cmd === "practice") { if (practice) command("goto", practice); }
    else command(b.dataset.cmd);
  };
});

window.addEventListener("keydown", (event) => {
  if (!state) return;
  const key = event.key.toLowerCase();
  if (key === " ") { spaceDown = true; event.preventDefault(); return; }
  if (event.ctrlKey || event.metaKey) {
    if (key === "z") command(event.shiftKey ? "redo" : "undo");
    else if (key === "y") command("redo");
    else if (key === "s") command("save");
    else return;
  } else if (key === "f") command("fit");
  else if (!state.editable) return;
  else if (key === "delete" || key === "backspace") command("delete");
  else if (key === "escape") command("escape");
  else if (key === "enter") mouseMessage("double", mouse, event, 1);
  else if ({ s: 1, m: 1, b: 1, w: 1 }[key]) command("mode", { s: "select", m: "move", b: "box", w: "path" }[key]);
  else return;
  event.preventDefault();
});
window.addEventListener("keyup", (event) => { if (event.key === " ") spaceDown = false; });

function choose(next) {
  chip = next;
  location.hash = next;
  $$("[data-chip]").forEach((b) => b.classList.toggle("on", b.dataset.chip === next));
  overlay.replaceChildren();
  flashed = "";
  shown = null;
  document.body.classList.toggle("view-only", next === "big");
  connect();
}
$$("[data-chip]").forEach((b) => { b.onclick = () => choose(b.dataset.chip); });
window.addEventListener("hashchange", () => {
  const next = location.hash === "#edit" ? "edit" : "big";
  if (next !== chip) choose(next);
});

fetch("/api/info").then((r) => r.json()).then((info) => {
  practice = info.practice;
  if (info.circuit) { const link = $("#circuit"); link.href = info.circuit; link.hidden = false; }
});
if (new URLSearchParams(location.search).has("embed")) document.body.classList.add("embed");
new ResizeObserver(() => resize(false)).observe($("#stage"));
choose(chip);
