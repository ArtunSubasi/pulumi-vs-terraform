// AI race dashboard. Polls /status every second; renders two columns of five lights.
//
// Light states (shape AND colour):
//   ok       solid green disc with ✓            light.ok
//   failing  solid red disc with ✗              !ok && everGreen  (was green, now broken)
//                                               or E2E: !ok while the API light is green
//                                               (the end-to-end call was really attempted)
//   pending  hollow grey ring, no mark          everything else
//
// Keys: s start · d debug · t timeline · r (twice within 3 s) reset · Esc back to lights.
"use strict";

const SIDE_IDS = ["tf", "pulumi"];
const POLL_MS = 1000;

const $ = (sel, root = document) => root.querySelector(sel);
const raceEl = $("#race");
const timelineEl = $("#timeline");
const tlGrid = $("#tl-grid");
const toastEl = $("#toast");

let status = null;      // last /status payload
let clockOffset = 0;    // server clock - browser clock
let view = "lights";    // "lights" | "timeline"
const cols = {};        // id -> { root, timer, state, trophy, lights: [li], debug: [li] }

// ------------------------------------------------------------------ helpers

function fmt(ms) {
  if (ms == null || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

const serverNow = () => Date.now() + clockOffset;

function lightState(light, side) {
  if (light.ok) return "ok";
  if (light.error) return "unknown";
  if (light.everGreen) return "failing";
  if (light.key === "e2e" && side.lights.some((l) => l.key === "api" && l.ok)) return "failing";
  return "pending";
}

// Earliest finisher(s) get the trophy.
function winners() {
  if (!status) return new Set();
  const fin = SIDE_IDS.map((id) => status.sides[id]?.finishedAt).filter((t) => t != null);
  if (!fin.length) return new Set();
  const best = Math.min(...fin);
  return new Set(SIDE_IDS.filter((id) => status.sides[id]?.finishedAt === best));
}

function elapsedFor(side) {
  if (!status || status.startedAt == null) return 0;
  return (side.finishedAt ?? serverNow()) - status.startedAt;
}

let toastTimer;
function toast(msg, kind = "warn", ms = 3000) {
  toastEl.textContent = msg;
  toastEl.className = `toast ${kind === "info" ? "info" : ""}`;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), ms);
}

// ------------------------------------------------------------------ build + render: lights view

function buildColumns(s) {
  raceEl.textContent = "";
  for (const id of SIDE_IDS) {
    const side = s.sides[id];
    const root = $("#side-tpl").content.firstElementChild.cloneNode(true);
    root.classList.add(id);
    $(".label", root).textContent = side.label;
    const lightsOl = $(".lights", root);
    const debugOl = $(".debug", root);
    const lights = [];
    const debug = [];
    for (const l of side.lights) {
      const li = $("#light-tpl").content.firstElementChild.cloneNode(true);
      $(".lbl", li).textContent = l.label;
      lightsOl.append(li);
      lights.push(li);
      const d = document.createElement("li");
      debugOl.append(d);
      debug.push(d);
    }
    const checked = document.createElement("li");
    debugOl.append(checked);
    raceEl.append(root);
    cols[id] = { root, timer: $(".timer", root), state: $(".state", root), trophy: $(".trophy", root),
                 alert: $(".alert", root), lights, debug, checked };
  }
}

function render() {
  if (!status) return;
  if (!cols.tf) buildColumns(status);
  const started = status.startedAt != null;
  document.body.classList.toggle("waiting", !started);
  const win = winners();

  for (const id of SIDE_IDS) {
    const side = status.sides[id];
    const c = cols[id];
    const finished = side.finishedAt != null;
    c.root.classList.toggle("finished", finished);
    c.trophy.hidden = !win.has(id);
    c.state.textContent = !started ? "waiting" : finished ? "finished" : "";
    const a = side.alert;
    c.alert.hidden = !a;
    if (a) {
      c.alert.className = `alert ${a.kind}`;
      c.alert.textContent = a.kind === "auth"
        ? "⚠ observer can't see AWS: credentials expired? → aws login --profile race-observer"
        : "⚠ checks failing, lights may be stale";
      c.alert.title = a.detail;
    }

    side.lights.forEach((l, i) => {
      const st = lightState(l, side);
      const li = c.lights[i];
      li.className = `light ${st}`;
      li.title = l.detail;
      li.setAttribute("aria-label", `${l.label}: ${st === "ok" ? "green" : st === "unknown" ? "unknown (check error)" : st}`);

      const fg = l.firstGreenAt != null && started ? fmt(l.firstGreenAt - status.startedAt) : "--:--";
      const d = c.debug[i];
      d.className = st;
      d.textContent = "";
      const b = document.createElement("b");
      b.textContent = `${l.wave} ${l.label.padEnd(5)} ${st === "ok" ? "✓" : st === "failing" ? "✗" : st === "unknown" ? "?" : "·"}`;
      d.append(b, ` ${fg}  ${l.detail}`);
      d.title = l.detail;
    });
    c.checked.textContent = started
      ? `last check ${side.checkedAt ? fmt(side.checkedAt - status.startedAt) : "--:--"} · ${side.prefix}`
      : side.prefix;
  }
  renderTimers();
  if (view === "timeline") renderTimeline();
}

function renderTimers() {
  if (!status) return;
  for (const id of SIDE_IDS) {
    if (cols[id]) cols[id].timer.textContent = fmt(elapsedFor(status.sides[id]));
  }
}

// ------------------------------------------------------------------ timeline view (reveal)

function niceStep(totalSec) {
  for (const step of [5, 10, 15, 30, 60, 120, 300, 600]) if (totalSec / step <= 6) return step;
  return 1200;
}

function renderTimeline() {
  tlGrid.textContent = "";
  if (!status || status.startedAt == null) {
    const p = document.createElement("div");
    p.className = "tl-side";
    p.style.color = "var(--muted)";
    p.textContent = "no race started";
    tlGrid.append(p);
    return;
  }
  const t0 = status.startedAt;
  const now = serverNow();
  const ends = SIDE_IDS.map((id) => (status.sides[id].finishedAt ?? now) - t0);
  // 15 % headroom on the right so the time labels after the bars always fit.
  const span = Math.max(30_000, ...ends) * 1.15;
  const pct = (ms) => `${Math.max(0, Math.min(100, (ms / span) * 100))}%`;
  const win = winners();

  const el = (cls, text) => {
    const e = document.createElement("div");
    e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  for (const id of SIDE_IDS) {
    const side = status.sides[id];
    const head = el(`tl-side ${id}`);
    head.append(side.label, el("t", fmt(elapsedFor(side)) + (win.has(id) ? " 🏆" : "")));
    head.lastChild.className = "t";
    tlGrid.append(head);

    let running = side.finishedAt == null; // draw at most one "in progress" bar per side
    side.lights.forEach((l, i) => {
      tlGrid.append(el("tl-label", l.label));
      const track = el("tl-track");
      // Segment for wave i: from the latest earlier first-green (<= own) to own first-green.
      const prev = side.lights
        .slice(0, i)
        .map((p) => p.firstGreenAt)
        .filter((t) => t != null && (l.firstGreenAt == null || t <= l.firstGreenAt));
      const from = (prev.length ? Math.max(...prev) : t0) - t0;
      if (l.firstGreenAt != null) {
        const to = l.firstGreenAt - t0;
        const bar = el(`tl-bar ${id}`);
        bar.style.left = pct(from);
        bar.style.width = `calc(${pct(to)} - ${pct(from)})`;
        const t = el("tl-time", fmt(to));
        t.style.left = pct(to);
        track.append(bar, t);
      } else if (running) {
        running = false;
        const bar = el(`tl-bar ${id} running`);
        bar.style.left = pct(from);
        bar.style.width = `calc(${pct(now - t0)} - ${pct(from)})`;
        track.append(bar);
      }
      tlGrid.append(track);
    });
  }

  // shared time axis
  tlGrid.append(el("tl-label", ""));
  const axis = el("tl-axis");
  const step = niceStep(span / 1000);
  for (let s = 0; s * 1000 <= span; s += step) {
    const tick = document.createElement("span");
    tick.textContent = fmt(s * 1000);
    tick.style.left = pct(s * 1000);
    axis.append(tick);
  }
  tlGrid.append(axis);
}

// ------------------------------------------------------------------ polling

async function poll() {
  try {
    const t = Date.now();
    const res = await fetch("/status", { cache: "no-store" });
    if (!res.ok) throw new Error(res.status);
    const s = await res.json();
    clockOffset = s.now - (t + Date.now()) / 2;
    status = s;
    $("#offline").hidden = true;
    $("#mode").textContent = s.mode ? `mode: ${s.mode}` : "";
    render();
  } catch {
    $("#offline").hidden = false;
  }
}

async function post(path) {
  try {
    const res = await fetch(path, { method: "POST" });
    if (!res.ok) throw new Error(`${res.status}`);
    await poll();
    return true;
  } catch (e) {
    toast(`${path} failed: ${e.message}`);
    return false;
  }
}

// ------------------------------------------------------------------ keys

let resetArmedUntil = 0;

document.addEventListener("keydown", async (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  switch (e.key.toLowerCase()) {
    case "s":
      if (status?.startedAt != null) toast("already running", "info", 1500);
      else if (await post("/start")) toast("started", "info", 1500);
      break;
    case "d":
      document.body.classList.toggle("debug");
      $("#hint").hidden = !document.body.classList.contains("debug");
      break;
    case "t":
      setView(view === "timeline" ? "lights" : "timeline");
      break;
    case "escape":
      setView("lights");
      break;
    case "r":
      if (Date.now() < resetArmedUntil) {
        resetArmedUntil = 0;
        if (await post("/reset")) toast("reset", "info", 1500);
      } else {
        resetArmedUntil = Date.now() + 3000;
        toast("Press r again to reset the race", "warn", 3000);
      }
      break;
  }
});

function setView(v) {
  view = v;
  raceEl.hidden = v !== "lights";
  timelineEl.hidden = v !== "timeline";
  if (v === "timeline") renderTimeline();
}

poll();
setInterval(poll, POLL_MS);
setInterval(renderTimers, 250);
