#!/usr/bin/env node
// Animierte Architektur-Skizze für den AI Race (98-ai-race), im Stil von ../banner.mjs.
//
//   node architecture.mjs              Aufbau in Wellen 1–5, danach fließt Traffic
//   node architecture.mjs --no-build   direkt zum Traffic
//   node architecture.mjs --frame 14   ein einzelnes Standbild (ohne Farben) ausgeben
//
// Standardmäßig läuft alles im Loop: nach 30 s Traffic beginnt der Aufbau von vorn.
//   --loop-in-sec 60   Traffic 60 s laufen lassen, dann neu starten
//   --no-loop          nur einmal aufbauen, danach endlos Traffic
//
// Tasten: Leertaste = Aufbau überspringen · r = neu starten · q = beenden
// Braucht ein Terminal mit Truecolor und mindestens ~81×27 Zeichen.

const out = process.stdout;
const args = process.argv.slice(2);
const FPS = 24;

function option(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
}

const LOOP_SEC = args.includes('--no-loop') ? Infinity : Number(option('--loop-in-sec', 30));
if (!(LOOP_SEC > 0)) {
  console.error('--loop-in-sec erwartet eine positive Zahl an Sekunden.');
  process.exit(1);
}

const C = {
  bg: [18, 90, 170], term: [12, 14, 20], box: [14, 70, 140],
  line: [120, 215, 255], dim: [55, 135, 210], lit: [255, 214, 90],
  white: [255, 255, 255], gray: [150, 160, 175], label: [175, 205, 235],
  red: [255, 105, 105], green: [130, 245, 160], pink: [255, 140, 225],
};
const REQ = C.lit;
const EVT = C.pink;
const RES = C.green;

// --- Diagramm (Koordinaten relativ zur linken oberen Ecke) ------------------------

const DW = 77;
const DH = 10;

const BOXES = {
  client: { x: 0, y: 0, w: 10, label: 'client', wave: 4, color: C.gray },
  http: { x: 16, y: 0, w: 12, label: 'HTTP API', wave: 4 },
  api: { x: 34, y: 0, w: 14, label: 'Lambda api', wave: 3 },
  bus: { x: 60, y: 0, w: 17, label: 'event bus', wave: 2 },
  ddb: { x: 34, y: 7, w: 14, label: 'DynamoDB', wave: 1 },
  writer: { x: 60, y: 7, w: 17, label: 'Lambda writer', wave: 3 },
};

const hline = (x0, x1, y) => Array.from({ length: Math.abs(x1 - x0) + 1 }, (_, i) => [x0 + i * Math.sign(x1 - x0), y]);
const vline = (x, y0, y1) => Array.from({ length: Math.abs(y1 - y0) + 1 }, (_, i) => [x, y0 + i * Math.sign(y1 - y0)]);

const EDGES = {
  e1: { from: 'client', to: 'http', cells: hline(10, 15, 1), head: '►', wave: 4 },
  e2: { from: 'http', to: 'api', cells: hline(28, 33, 1), head: '►', wave: 4 },
  e3: { from: 'api', to: 'bus', cells: hline(48, 59, 1), head: '►', wave: 3, label: [49, 0, 'PutEvents'] },
  e4: { from: 'api', to: 'ddb', cells: vline(41, 3, 6), head: '▼', wave: 3, label: [33, 4, 'GetItem'] },
  e5: { from: 'bus', to: 'writer', cells: vline(68, 3, 6), head: '▼', wave: 2, label: [44, 5, 'rule: source = race.api'] },
  e6: { from: 'writer', to: 'ddb', cells: hline(59, 48, 8), head: '◄', wave: 3, label: [50, 7, 'PutItem'] },
};

// --- Zeitplan: Aufbau ---------------------------------------------------------------

const WAVE = 2.0;
const WAVES = [
  'DynamoDB-Tabelle',
  'Event Bus und Regel, noch ohne Ziel',
  'IAM-Rollen, beide Lambdas, Regel-Ziel, Invoke-Permission',
  'HTTP API, Integration, Routen, Stage, Invoke-Permission',
  'nichts Neues, nur ./verify 5 grün bekommen',
];
const waveStart = (n) => 0.6 + (n - 1) * WAVE;
const verifyAt = (n) => waveStart(n) + (n === 5 ? 1.0 : 1.6);
const BUILD_END = verifyAt(5) + 1.2;

const clamp = (v) => Math.max(0, Math.min(1, v));
const boxProgress = (b, t) => clamp((t - waveStart(b.wave)) / 0.8);
// Die Regel steht ab Welle 2 (gestrichelt), ihr Ziel kommt in Welle 3 dazu.
const edgeProgress = (e, t) => clamp((t - waveStart(e.wave) - 0.8) / 0.6);
const ruleTargeted = (t) => t >= waveStart(3) + 0.8;

const BUILD_LOG = WAVES.map((desc, i) => ({
  at: waveStart(i + 1),
  text: `Welle ${i + 1}  ${desc}`.padEnd(DW - 10),
  color: C.gray,
  suffix: { at: verifyAt(i + 1), text: i === 4 ? '✓ exit 0' : `✓ verify ${i + 1}`, color: C.green },
}));

// --- Zeitplan: Traffic --------------------------------------------------------------

const SPEED = 14; // Zellen pro Sekunde
const DWELL = 0.3;

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const scripts = new Map();

// Ein Durchlauf, wie ihn die Handler in src/api und src/writer abarbeiten: POST antwortet
// mit 202, sobald das Event auf dem Bus liegt; der writer schreibt parallel in die Tabelle.
function traffic(k) {
  if (scripts.has(k)) return scripts.get(k);
  const r = rng(k + 1);
  const hex = (n) => Array.from({ length: n }, () => Math.floor(r() * 16).toString(16)).join('');
  const id = `${hex(8)}-${hex(4)}-4${hex(3)}-${hex(4)}-${hex(12)}`;
  const short = id.slice(0, 8) + '…';
  const receivedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  const hops = [];
  const logs = [];
  const tags = [];
  const log = (at, text, color) => logs.push({ at, text, color });
  const hop = (edge, rev, color, at) => {
    const dur = EDGES[edge].cells.length / SPEED;
    hops.push({ edge, rev, color, t0: at, dur });
    return at + dur + DWELL;
  };

  let t = 0.3;
  log(t, '$ curl -X POST $URL/race', C.green);
  const post = t;
  t = hop('e1', false, REQ, t + 0.4);
  t = hop('e2', false, REQ, t);
  log(t, `  api     PutEvents  source=race.api  detail={"id":"${short}"}`, EVT);
  t = hop('e3', false, EVT, t);
  const fork = t;
  let res = hop('e2', true, RES, fork);
  res = hop('e1', true, RES, res);
  log(res - DWELL, `← 202 {"id":"${id}"}`, RES);
  tags.push({ from: post, to: res + 0.6, text: 'POST /race', color: REQ });
  log(fork + 0.2, '  bus     Regel source = race.api passt → writer', EVT);
  let ev = hop('e5', false, EVT, fork + 0.2);
  log(ev, `  writer  PutItem    id=${short}  receivedAt=${receivedAt}`, EVT);
  ev = hop('e6', false, EVT, ev);

  t = Math.max(res, ev) + 1.0;
  log(t, `$ curl $URL/race/${short}`, C.green);
  const get = t;
  t = hop('e1', false, REQ, t + 0.4);
  t = hop('e2', false, REQ, t);
  log(t, `  api     GetItem    id=${short}`, REQ);
  t = hop('e4', false, REQ, t);
  t = hop('e4', true, RES, t);
  t = hop('e2', true, RES, t);
  t = hop('e1', true, RES, t);
  log(t - DWELL, `← 200 {"id":"${short}","receivedAt":"${receivedAt}"}`, RES);
  tags.push({ from: get, to: t + 0.6, text: 'GET /race/{id}', color: REQ });

  const s = { hops, logs, tags, end: t + 1.6 };
  scripts.set(k, s);
  return s;
}

const CYCLE = traffic(0).end;

// --- Framebuffer --------------------------------------------------------------------

let W, H, ch, fg, bg, L;

function put(x, y, c, f, b) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = y * W + x;
  ch[i] = c;
  if (f) fg[i] = f;
  if (b) bg[i] = b;
}

function text(x, y, s, f, b) {
  [...s].forEach((c, i) => put(x + i, y, c, f, b));
  return x + [...s].length;
}

const mul = (c, k) => c.map((v) => Math.round(v * k));
const mix = (a, b, k) => a.map((v, i) => Math.round(v + (b[i] - v) * k));

function layout() {
  W = out.columns || Number(process.env.COLUMNS) || 100;
  H = out.rows || Number(process.env.LINES) || 30;
  ch = new Array(W * H);
  fg = new Array(W * H);
  bg = new Array(W * H);
  const ox = Math.max(2, Math.floor((W - DW) / 2));
  L = { ox, headY: 1, oy: 6, legendY: 6 + DH + 1, logY: 6 + DH + 3, ok: W >= DW + 4 && H >= 27 };
}

// --- Zeichnen -------------------------------------------------------------------------

const at = (x, y) => [L.ox + x, L.oy + y];

function drawBox(b, p, glow) {
  if (p <= 0) return;
  const h = 3;
  const right = b.x + b.w - 1;
  const bottom = b.y + h - 1;
  const ring = [
    ...hline(b.x, right, b.y),
    ...vline(right, b.y + 1, bottom),
    ...hline(right - 1, b.x, bottom),
    ...vline(b.x, bottom - 1, b.y + 1),
  ];
  const color = mix(b.color || C.line, C.lit, glow);
  if (p >= 1) {
    for (let y = b.y + 1; y < bottom; y++) for (let x = b.x + 1; x < right; x++) put(...at(x, y), ' ', null, C.box);
    const lx = b.x + Math.floor((b.w - b.label.length) / 2);
    text(...at(lx, b.y + 1), b.label, mix(C.white, C.lit, glow), C.box);
  }
  ring.slice(0, Math.ceil(p * ring.length)).forEach(([x, y]) => {
    const c = x === b.x ? (y === b.y ? '┌' : y === bottom ? '└' : '│')
      : x === right ? (y === b.y ? '┐' : y === bottom ? '┘' : '│') : '─';
    put(...at(x, y), c, color);
  });
}

function drawEdge(e, p, heat, dashed) {
  const n = Math.floor(p * e.cells.length);
  const vertical = e.cells[0][0] === e.cells[1][0];
  const color = mix(C.line, heat.color, heat.k);
  e.cells.slice(0, n).forEach(([x, y], i) => {
    const last = i === e.cells.length - 1;
    const c = dashed ? (vertical ? '┆' : '┄') : last ? e.head : vertical ? '│' : '─';
    put(...at(x, y), c, color);
  });
  if (p >= 1 && e.label) {
    const [x, y, s] = e.label;
    text(...at(x, y), s, mix(C.label, heat.color, heat.k));
  }
}

// Wie stark eine Kante oder Box gerade leuchtet: voll, solange ein Paket unterwegs ist,
// danach klingt es kurz aus.
function heatOf(hops, t, match) {
  let best = { k: 0, color: C.lit };
  for (const h of hops) {
    if (!match(h)) continue;
    const end = h.t0 + h.dur;
    const k = t < h.t0 ? 0 : t <= end ? 1 : clamp(1 - (t - end) / 0.6);
    if (k > best.k) best = { k, color: h.color };
  }
  return best;
}

function drawDiagram(t, hops, tc) {
  for (const [name, b] of Object.entries(BOXES)) {
    const glow = heatOf(hops, tc, (h) => (h.rev ? EDGES[h.edge].from : EDGES[h.edge].to) === name
      && tc >= h.t0 + h.dur).k;
    drawBox(b, boxProgress(b, t), glow * 0.8);
  }
  for (const [name, e] of Object.entries(EDGES)) {
    const heat = heatOf(hops, tc, (h) => h.edge === name && tc >= h.t0);
    const dashed = name === 'e5' && !ruleTargeted(t);
    drawEdge(e, dashed ? clamp((t - waveStart(2) - 0.8) / 0.6) : edgeProgress(e, t), heat, dashed);
  }
  for (const h of hops) {
    const f = (tc - h.t0) / h.dur;
    if (f < 0 || f >= 1) continue;
    const cells = h.rev ? [...EDGES[h.edge].cells].reverse() : EDGES[h.edge].cells;
    const i = Math.floor(f * cells.length);
    for (let j = Math.max(0, i - 2); j < i; j++) put(...at(...cells[j]), '•', mul(h.color, 0.55 + 0.2 * (j - i + 2)));
    put(...at(...cells[i]), '●', h.color);
  }
}

function drawHeader(t) {
  const { ox, headY } = L;
  let x = text(ox, headY, 'AI Race', C.lit);
  text(x, headY, ' · Zielarchitektur', C.white);
  const lights = 'Welle  ' + [1, 2, 3, 4, 5].map((n) => `■ ${n}`).join('  ');
  x = ox + DW - lights.length;
  text(x, headY, 'Welle', C.gray);
  const blink = Math.floor(t * 3) % 2 === 0;
  for (let n = 1; n <= 5; n++) {
    const lx = x + 7 + (n - 1) * 5;
    const state = t >= verifyAt(n) ? C.green : t >= waveStart(n) ? (blink ? C.lit : C.dim) : C.dim;
    put(lx, headY, '■', state);
    text(lx + 2, headY, String(n), t >= waveStart(n) ? C.white : C.dim);
  }
  let sub;
  if (t < waveStart(1)) sub = ['', C.white];
  else if (t < BUILD_END) {
    const n = Math.min(5, Math.floor((t - 0.6) / WAVE) + 1);
    sub = [`Welle ${n}: ${WAVES[n - 1]}`, C.white];
  } else sub = ['./verify 5 → exit 0 · jetzt fließt Traffic durch den Stack', C.green];
  text(ox, headY + 2, sub[0], sub[1]);
}

function drawLegend(t) {
  if (t < BUILD_END) return;
  let x = L.ox;
  for (const [c, s] of [[REQ, 'Request'], [EVT, 'Event'], [RES, 'Response']]) {
    put(x, L.legendY, '●', c);
    x = text(x + 2, L.legendY, s, C.label) + 3;
  }
}

function drawLog(t, logs) {
  const { ox, logY } = L;
  for (let y = logY; y < logY + 7; y++) for (let x = ox - 2; x < ox + DW + 2; x++) put(x, y, ' ', C.gray, C.term);
  const visible = logs.filter((l) => l.at <= t).slice(-5);
  const cps = 60;
  let cursor = null;
  visible.forEach((l, i) => {
    const y = logY + 1 + i;
    const s = l.text.slice(0, Math.floor((t - l.at) * cps));
    cursor = [text(ox, y, s, l.color, C.term), y];
    if (l.suffix && t >= l.suffix.at) cursor = [text(cursor[0], y, l.suffix.text, l.suffix.color, C.term), y];
  });
  if (cursor && Math.floor(t * 2.5) % 2 === 0) put(cursor[0], cursor[1], '█', C.green, C.term);
}

function draw(t) {
  ch.fill(' ');
  fg.fill(C.white);
  bg.fill(C.bg);
  if (!L.ok) {
    text(2, 1, `Terminal zu klein (${W}×${H}), mindestens ${DW + 4}×27 nötig.`, C.white);
    return;
  }
  let hops = [];
  let tc = 0;
  let tags = [];
  const logs = [...BUILD_LOG];
  if (t >= BUILD_END) {
    const k = Math.floor((t - BUILD_END) / CYCLE);
    for (let j = Math.max(0, k - 1); j <= k; j++) {
      const t0 = BUILD_END + j * CYCLE;
      logs.push(...traffic(j).logs.map((l) => ({ ...l, at: l.at + t0 })));
    }
    tc = t - BUILD_END - k * CYCLE;
    ({ hops, tags } = traffic(k));
  }
  drawHeader(t);
  drawDiagram(t, hops, tc);
  for (const tag of tags) if (tc >= tag.from && tc < tag.to) text(...at(0, 4), tag.text, tag.color);
  drawLegend(t);
  drawLog(t, logs);
}

function flush(t) {
  const scan = Math.floor(t * 9) % (H + 25);
  const glitch = Math.random() < 0.03 ? { y: Math.floor(Math.random() * H), s: Math.random() < 0.5 ? -2 : 2 } : null;
  let s = '';
  let lf = '';
  let lb = '';
  for (let y = 0; y < H; y++) {
    s += `\x1b[${y + 1};1H`;
    const k = y === scan || y === scan - 1 ? 0.85 : 1;
    const shift = glitch && (y === glitch.y || y === glitch.y + 1) ? glitch.s : 0;
    for (let x = 0; x < W; x++) {
      const i = y * W + Math.min(W - 1, Math.max(0, x - shift));
      const f = mul(fg[i], k).join(';');
      const b = mul(bg[i], k).join(';');
      if (f !== lf) s += `\x1b[38;2;${(lf = f)}m`;
      if (b !== lb) s += `\x1b[48;2;${(lb = b)}m`;
      s += ch[i];
    }
  }
  out.write(s);
}

layout();

if (args.includes('--frame')) {
  draw(Number(option('--frame', BUILD_END + 3)));
  for (let y = 0; y < H; y++) console.log(ch.slice(y * W, (y + 1) * W).join('').trimEnd());
  process.exit(0);
}

let t0 = Date.now() / 1000 - (args.includes('--no-build') ? BUILD_END : 0);
const now = () => Date.now() / 1000 - t0;
const restart = () => (t0 = Date.now() / 1000);

function quit() {
  clearInterval(timer);
  out.write('\x1b[0m\x1b[?25h\x1b[?1049l');
  process.exit(0);
}

out.write('\x1b[?1049h\x1b[?25l');
out.on('resize', layout);
process.on('SIGINT', quit);
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', (key) => {
    const k = key.toString();
    if (k === 'q' || k === '\x03') quit();
    if ((k === ' ' || k === '\r') && now() < BUILD_END) t0 = Date.now() / 1000 - BUILD_END;
    if (k === 'r') restart();
  });
}
const timer = setInterval(() => {
  if (now() >= BUILD_END + LOOP_SEC) restart();
  const t = now();
  draw(t);
  flush(t);
}, 1000 / FPS);
