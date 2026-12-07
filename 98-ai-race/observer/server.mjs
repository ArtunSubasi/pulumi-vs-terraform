#!/usr/bin/env node
// Race observer: polls the five checks for both sides and serves the dashboard.
//
//   AWS_PROFILE=race-observer node observer/server.mjs        real checks (checks/checks.mjs)
//   node observer/server.mjs --simulate [--speed 10]          fake race, no AWS
//
// Env: PORT (default 8787), HOST (default 127.0.0.1), SIMULATE=1, SPEED=<n>.
// Built-in modules only. HTTP API: see ../CONTRACT.md "Observer HTTP API".

import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, "public");
const CHECKS_PATH = path.join(HERE, "..", "checks", "checks.mjs");

const { values: args } = parseArgs({
  options: {
    simulate: { type: "boolean", default: false },
    speed: { type: "string" },
    port: { type: "string" },
  },
});

const SIMULATE = args.simulate || process.env.SIMULATE === "1";
const SPEED = Math.max(0.1, Number(args.speed ?? process.env.SPEED ?? 1) || 1);
const PORT = Number(args.port ?? process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";
// Real checks every 3 s; the simulation polls faster when sped up so lights don't lag.
const POLL_MS = SIMULATE ? Math.max(250, Math.round(3000 / SPEED)) : 3000;
// Safety net: a side whose checks hang longer than this is abandoned for that tick.
const CHECK_TIMEOUT_MS = 25_000;

// Fallback copy of WAVES from the contract (used before/without checks.mjs).
const WAVES = [
  { wave: 1, key: "table", label: "Table" },
  { wave: 2, key: "bus", label: "Bus" },
  { wave: 3, key: "lambda", label: "λ" },
  { wave: 4, key: "api", label: "API" },
  { wave: 5, key: "e2e", label: "E2E" },
];

const SIDES = {
  tf: { label: "Terraform", prefix: "race-tf-" },
  pulumi: { label: "Pulumi", prefix: "race-pulumi-" },
};

// ---------------------------------------------------------------- state

let startedAt = null;
let generation = 0; // bumped on start/reset; results from an older generation are dropped
let sides = freshSides();

function freshSides() {
  return Object.fromEntries(
    Object.entries(SIDES).map(([id, s]) => [
      id,
      {
        label: s.label,
        prefix: s.prefix,
        finishedAt: null,
        checkedAt: null, // extra (not in CONTRACT): last completed check, for the debug view
        alert: null, // { kind: "auth" | "error", detail } while checks can't look at AWS
        lights: WAVES.map((w) => ({
          ...w,
          ok: false,
          error: false,
          detail: "not started",
          firstGreenAt: null,
          everGreen: false,
        })),
      },
    ]),
  );
}

const inFlight = { tf: false, pulumi: false };

function fmtElapsed(ms) {
  if (startedAt == null) return "--:--";
  const s = Math.max(0, Math.floor((ms - startedAt) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function log(msg) {
  console.log(`${new Date().toISOString()} ${msg}`);
}

function applyResults(id, results, at) {
  const side = sides[id];
  side.checkedAt = at;
  for (const r of results) {
    const light = side.lights.find((l) => l.wave === r.wave || l.key === r.key);
    if (!light) continue;
    const ok = r.ok === true;
    const detail = String(r.detail ?? "");
    if (ok !== light.ok) {
      log(`[${fmtElapsed(at)}] ${side.label.padEnd(9)} ${light.wave} ${light.label.padEnd(5)} ${ok ? "GREEN" : light.everGreen ? "RED  " : "red  "} ${detail}`);
    }
    light.ok = ok;
    light.error = !ok && r.error === true;
    light.detail = detail;
    if (ok && !light.everGreen) {
      light.everGreen = true;
      light.firstGreenAt = at;
    }
    if (ok && light.key === "e2e" && side.finishedAt == null) {
      side.finishedAt = at;
      log(`[${fmtElapsed(at)}] ${side.label} FINISHED in ${fmtElapsed(at)}`);
    }
  }
  updateAlert(side, at);
}

// Expired/missing/invalid credentials, from the SDK's error names and messages.
const AUTH_RE = /credential|expired|token|signature|UnrecognizedClient|InvalidClientTokenId|AccessDenied|not authorized/i;

function updateAlert(side, at) {
  const bad = side.lights.find((l) => l.error);
  const alert = bad ? { kind: AUTH_RE.test(bad.detail) ? "auth" : "error", detail: bad.detail } : null;
  if ((alert?.kind ?? null) !== (side.alert?.kind ?? null)) {
    log(`[${fmtElapsed(at)}] ${side.label.padEnd(9)} ${alert ? `ALERT ${alert.kind}: ${alert.detail}` : "alert cleared"}`);
  }
  side.alert = alert;
}

function failAll(id, detail, at) {
  applyResults(id, WAVES.map((w) => ({ wave: w.wave, key: w.key, ok: false, error: true, detail })), at);
}

// ---------------------------------------------------------------- checks: real

let checksPromise = null;
let importAttempt = 0;

// One shared import for both sides; on failure the next tick retries (cache-busted, so a
// checks.mjs that appears or gets fixed later is picked up without restarting).
function loadChecks() {
  if (!checksPromise) {
    const url = pathToFileURL(CHECKS_PATH).href + (importAttempt++ ? `?retry=${importAttempt}` : "");
    checksPromise = import(url).then(
      (mod) => {
        if (typeof mod.runAll !== "function") throw new Error("checks.mjs has no runAll export");
        log(`loaded ${path.relative(process.cwd(), CHECKS_PATH) || CHECKS_PATH}`);
        return mod;
      },
    );
    checksPromise.catch((err) => {
      checksPromise = null;
      log(`cannot load checks.mjs: ${err.message.split("\n")[0]}`);
    });
  }
  return checksPromise;
}

async function realRunAll(prefix) {
  let mod;
  try {
    mod = await loadChecks();
  } catch (err) {
    return WAVES.map((w) => ({ ...w, ok: false, detail: `checks.mjs unavailable: ${err.message.split("\n")[0]}` }));
  }
  return mod.runAll({ prefix });
}

// ---------------------------------------------------------------- checks: simulation

// Per side: cumulative green times per wave (ms after start), plus flicker windows in which an
// already-green light reads red again (e.g. an agent replacing a resource).
let simPlan = null;

function makeSimPlan() {
  const rnd = (a, b) => a + Math.random() * (b - a);
  const plan = {};
  for (const id of Object.keys(SIDES)) {
    let t = 0;
    const greenAt = WAVES.map((w) => {
      // E2E usually follows API quickly; the other waves take 8–22 s each at speed 1.
      t += (w.key === "e2e" ? rnd(2, 10) : rnd(8, 22)) * 1000;
      return t;
    });
    const flickers = [];
    // ~60 %: one earlier light flickers red once, somewhere after it went green.
    if (Math.random() < 0.6) {
      const idx = Math.floor(rnd(0, 3)); // table, bus or λ
      const from = rnd(greenAt[idx] + 2000, greenAt[3]);
      flickers.push({ idx, from, to: from + rnd(3000, 7000) });
    }
    // ~40 %: E2E fails a few seconds after API went green before it finally passes.
    if (Math.random() < 0.4) greenAt[4] += rnd(4, 10) * 1000;
    plan[id] = { greenAt, flickers };
  }
  // Make sure the finishes are clearly apart (>= 3 s), otherwise the 🏆 is a coin toss.
  const [a, b] = Object.values(plan);
  const gap = a.greenAt[4] - b.greenAt[4];
  if (Math.abs(gap) < 3000) (gap >= 0 ? a : b).greenAt[4] += 3000 - Math.abs(gap);
  // Speed scales all timings.
  for (const p of Object.values(plan)) {
    p.greenAt = p.greenAt.map((x) => x / SPEED);
    p.flickers = p.flickers.map((f) => ({ ...f, from: f.from / SPEED, to: f.to / SPEED }));
  }
  return plan;
}

async function simRunAll(prefix) {
  const id = Object.keys(SIDES).find((k) => SIDES[k].prefix === prefix);
  const p = simPlan[id];
  const elapsed = Date.now() - startedAt;
  // A bit of latency, like real checks.
  await new Promise((r) => setTimeout(r, 50 + Math.random() * 150));
  return WAVES.map((w, i) => {
    const flicker = p.flickers.find((f) => f.idx === i && elapsed >= f.from && elapsed < f.to);
    const ok = elapsed >= p.greenAt[i] && !flicker;
    let detail;
    if (flicker) detail = `[sim] ${w.label} being replaced`;
    else if (ok) detail = `[sim] ${prefix}${w.key} ok`;
    else if (w.key === "e2e" && elapsed >= p.greenAt[3]) detail = `[sim] GET /race/{id} 404 after 10 s`;
    else detail = `[sim] ${prefix}${w.key} missing`;
    return { wave: w.wave, key: w.key, ok, detail };
  });
}

// ---------------------------------------------------------------- poll loop

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`checks timed out after ${ms / 1000} s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function checkSide(id) {
  if (inFlight[id]) return; // previous tick for this side still running: skip
  inFlight[id] = true;
  const gen = generation;
  const run = SIMULATE ? simRunAll : realRunAll;
  try {
    const results = await withTimeout(Promise.resolve().then(() => run(SIDES[id].prefix)), CHECK_TIMEOUT_MS);
    if (gen !== generation) return; // reset/restarted meanwhile
    if (!Array.isArray(results)) throw new Error("runAll returned no array");
    applyResults(id, results, Date.now());
  } catch (err) {
    if (gen !== generation) return;
    failAll(id, `check error: ${err?.message ?? err}`, Date.now());
  } finally {
    inFlight[id] = false;
  }
}

function tick() {
  if (startedAt == null) return;
  // Both sides independently and in parallel; neither waits for the other.
  for (const id of Object.keys(SIDES)) checkSide(id);
}

setInterval(tick, POLL_MS);

// ---------------------------------------------------------------- HTTP

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
};

function send(res, code, body, type = "text/plain; charset=utf-8") {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

async function serveStatic(res, pathname) {
  const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, "forbidden");
  try {
    const body = await readFile(file);
    send(res, 200, body, TYPES[path.extname(file)] ?? "application/octet-stream");
  } catch {
    send(res, 404, "not found");
  }
}

function status() {
  return { startedAt, now: Date.now(), mode: SIMULATE ? "simulate" : "real", sides };
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  try {
    if (pathname === "/status" && (req.method === "GET" || req.method === "HEAD")) {
      return send(res, 200, JSON.stringify(status()), "application/json; charset=utf-8");
    }
    if (pathname === "/start") {
      if (req.method !== "POST") return send(res, 405, "use POST");
      if (startedAt == null) {
        generation++;
        sides = freshSides();
        for (const s of Object.values(sides)) for (const l of s.lights) l.detail = "waiting for first check";
        startedAt = Date.now();
        if (SIMULATE) simPlan = makeSimPlan();
        log(`START${SIMULATE ? ` (simulation, speed ${SPEED})` : ""}`);
        tick(); // first check right away
      }
      res.writeHead(204).end();
      return;
    }
    if (pathname === "/reset") {
      if (req.method !== "POST") return send(res, 405, "use POST");
      generation++;
      startedAt = null;
      sides = freshSides();
      simPlan = null;
      log("RESET");
      res.writeHead(204).end();
      return;
    }
    if (req.method === "GET" || req.method === "HEAD") return serveStatic(res, pathname);
    send(res, 405, "method not allowed");
  } catch (err) {
    send(res, 500, String(err?.message ?? err));
  }
});

server.listen(PORT, HOST, () => {
  log(`observer on http://${HOST}:${PORT}/ — ${SIMULATE ? `SIMULATION (speed ${SPEED}, poll ${POLL_MS} ms)` : "real checks"}`);
});

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(0));
