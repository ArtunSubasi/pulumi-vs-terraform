#!/usr/bin/env node
// Retro-ASCII-Banner für "Terraform vs. Pulumi – 100% Code, 0% Folien" (IT-Tage 2026).
//
//   node banner.mjs              Intro ("Lade Folien … 0%") und danach das Banner
//   node banner.mjs --no-intro   direkt das Banner
//   node banner.mjs --frame 12   ein einzelnes Standbild (ohne Farben) ausgeben
//
// Standardmäßig läuft alles im Loop: nach 30 s Banner beginnt es wieder mit dem Intro.
//   --loop-in-sec 60   Banner 60 s stehen lassen, dann neu starten
//   --no-loop          nur einmal abspielen
//
// Tasten: Leertaste = Intro überspringen · r = neu starten · q = beenden
// Braucht ein Terminal mit Truecolor und mindestens ~74×27 Zeichen.

const out = process.stdout;
const args = process.argv.slice(2);
const FPS = 24;
const INTRO_END = 8.4;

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
  bg: [18, 90, 170], term: [12, 14, 20], shadow: [8, 52, 112],
  line: [120, 215, 255], dim: [55, 135, 210], lit: [255, 214, 90],
  white: [255, 255, 255], gray: [150, 160, 175], black: [16, 18, 26],
  red: [255, 105, 105], green: [130, 245, 160],
};

const FONT = {
  I: ['███', ' █ ', ' █ ', ' █ ', '███'],
  T: ['█████', '  █  ', '  █  ', '  █  ', '  █  '],
  '-': ['   ', '   ', '███', '   ', '   '],
  A: [' ███ ', '█   █', '█████', '█   █', '█   █'],
  G: [' ████', '█    ', '█  ██', '█   █', ' ████'],
  E: ['█████', '█    ', '████ ', '█    ', '█████'],
  '2': ['████ ', '    █', ' ███ ', '█    ', '█████'],
  '0': [' ███ ', '█  ██', '█ █ █', '██  █', ' ███ '],
  '6': [' ███ ', '█    ', '████ ', '█   █', ' ███ '],
  ' ': ['  ', '  ', '  ', '  ', '  '],
};
const TITLE = 'IT-TAGE 2026';
const TITLE_PIX = [];
let titleWidth = -1;
for (const c of TITLE) {
  FONT[c].forEach((row, y) => [...row].forEach((p, i) => p !== ' ' && TITLE_PIX.push([titleWidth + 1 + i, y])));
  titleWidth += FONT[c][0].length + 1;
}

const LINES = [
  { color: C.line, tape: [['type', 'Artun Subasi']] },
  { color: C.white, tape: [['type', 'Terraform vs. Pulumi']] },
  { color: C.lit, tape: [['type', '100% Code, 100% Folien'], ['wait', 1.0], ['del', 11], ['wait', 0.5], ['type', '0% Folien']] },
];
const CPS = 16;

// --- Framebuffer --------------------------------------------------------------

let W, H, ch, fg, bg, L;
let clipX = 0;

function put(x, y, c, f, b) {
  if (x < clipX || x < 0 || y < 0 || x >= W || y >= H) return;
  const i = y * W + x;
  ch[i] = c;
  if (f) fg[i] = f;
  if (b) bg[i] = b;
}

function text(x, y, s, f) {
  [...s].forEach((c, i) => put(x + i, y, c, f));
  return x + [...s].length;
}

const mul = (c, k) => c.map((v) => Math.round(v * k));

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Layout und Skyline -------------------------------------------------------

function layout() {
  W = out.columns || Number(process.env.COLUMNS) || 100;
  H = out.rows || Number(process.env.LINES) || 30;
  ch = new Array(W * H);
  fg = new Array(W * H);
  bg = new Array(W * H);
  // Von oben aufgebaut, damit alles in der gut sichtbaren oberen Hälfte der Leinwand
  // landet: Flaggenspitze in Zeile 2, darunter Skyline, Titel und Text.
  const towerTop = 8;
  const ground = towerTop + Math.min(12, H - 22);
  const titleY = ground + 2;
  const textY = titleY + 7;
  const sw = Math.min(W - 4, 64);
  const x0 = Math.floor((W - sw) / 2);
  L = {
    textY, titleY, ground, x0, x1: x0 + sw - 1,
    titleX: Math.max(2, Math.floor((W - titleWidth) / 2)),
    ok: ground - towerTop >= 5 && W >= titleWidth + 4,
  };
  if (L.ok) buildCity(ground - towerTop);
}

function buildCity(maxH) {
  const r = rng(2026);
  const { x0, x1, ground } = L;
  const city = [];
  for (let x = x0; x < x1 - 2; ) {
    const w = Math.min(3 + Math.floor(r() * 4), x1 - x + 1);
    city.push({ x, w, h: Math.max(2, Math.round(maxH * (0.3 + r() * 0.5))) });
    x += w - (r() < 0.4 ? 1 : 0);
  }
  const tower = city[Math.floor(city.length * 0.55)];
  Object.assign(tower, { w: 5, h: maxH });
  city[Math.floor(city.length * 0.3)].h = Math.round(maxH * 0.85);
  for (const k of city) {
    k.win = [];
    for (let y = ground - k.h + 2; y < ground; y += 2)
      for (let x = k.x + 1; x < k.x + k.w - 1; x++) k.win.push({ x, y, on: r() < 0.35 });
  }
  city.sort((a, b) => b.h - a.h); // hohe Gebäude zuerst, also hinten

  const dots = [];
  for (let i = 0; i < 28; i++) {
    const dx = 1 + Math.floor(r() * 9);
    dots.push({
      x: r() < 0.5 ? x0 - dx : x1 + dx,
      y: ground - 1 - Math.floor(r() * 6),
      phase: r() * 6.28, speed: 1 + r() * 3,
    });
  }
  Object.assign(L, { city, tower, dots });
}

// --- Banner -------------------------------------------------------------------

function drawCity(t) {
  const { ground, x0, x1 } = L;
  for (const k of L.city) {
    const top = ground - k.h;
    const right = k.x + k.w - 1;
    for (let y = top; y < ground; y++) for (let x = k.x; x <= right; x++) put(x, y, ' ', null, C.bg);
    for (let x = k.x + 1; x < right; x++) put(x, top, '─', C.line);
    put(k.x, top, '┌', C.line);
    put(right, top, '┐', C.line);
    for (let y = top + 1; y < ground; y++) {
      put(k.x, y, '│', C.line);
      put(right, y, '│', C.line);
    }
    for (const w of k.win) {
      if (Math.random() < 0.0015) w.on = !w.on;
      put(w.x, w.y, '▪', w.on ? C.lit : C.dim);
    }
  }
  for (let x = x0 - 10; x <= x1 + 10; x++) put(x, ground, '▀', x < x0 || x > x1 ? C.dim : C.line);
  for (const d of L.dots) {
    const v = Math.sin(t * d.speed + d.phase);
    put(d.x, d.y, '▪', v > 0.6 ? C.lit : v > -0.2 ? C.line : C.dim);
  }
  drawFlag(t);
}

// Zielflagge am Turm, in Halbblöcken gerendert (zwei "Pixel" pro Zeichenzelle).
function drawFlag(t) {
  const FW = 16;
  const FH = 8;
  const px = L.tower.x + 2;
  const top = L.ground - L.tower.h;
  const poleTop = top - 5;
  put(px, top, '┴', C.line);
  for (let y = poleTop; y < top; y++) put(px, y, '│', C.gray);
  put(px, poleTop - 1, '●', C.lit);
  for (let c = 0; c < FW; c++) {
    const phase = t * 5 - c * 0.5;
    const dy = Math.round(Math.sin(phase) * (0.4 + (1.4 * c) / FW));
    const shade = 0.72 + 0.28 * Math.cos(phase);
    for (let row = poleTop - 1; row <= poleTop + FH / 2; row++) {
      const [hi, lo] = [2 * row, 2 * row + 1].map((y) => {
        const fy = y - 2 * poleTop - dy;
        if (fy < 0 || fy >= FH) return null;
        return mul(((c >> 1) + (fy >> 1)) % 2 ? C.black : C.white, shade);
      });
      if (hi || lo) put(px + 1 + c, row, '▀', hi || C.bg, lo || C.bg);
    }
  }
}

function drawTitle(t) {
  const shine = (((t * 0.3) % 1.5) - 0.2) * titleWidth;
  for (const [x, y] of TITLE_PIX) put(L.titleX + x + 1, L.titleY + y + 1, '█', C.shadow);
  for (const [x, y] of TITLE_PIX) put(L.titleX + x, L.titleY + y, '█', Math.abs(x - y - shine) < 3 ? C.lit : C.white);
}

function play(tape, t) {
  let s = '';
  for (const [op, a] of tape) {
    if (op === 'wait') {
      if ((t -= a) < 0) return [s, false];
      continue;
    }
    const cps = op === 'type' ? CPS : CPS * 1.5;
    const n = op === 'type' ? a.length : a;
    const k = Math.min(n, Math.floor(t * cps));
    s = op === 'type' ? s + a.slice(0, k) : s.slice(0, s.length - k);
    if ((t -= n / cps) < 0) return [s, false];
  }
  return [s, true];
}

const duration = (tape) =>
  tape.reduce((d, [op, a]) => d + (op === 'wait' ? a : op === 'type' ? a.length / CPS : a / (CPS * 1.5)), 0);

function drawText(t) {
  const blink = Math.floor(t * 2.5) % 2 === 0;
  let start = 1.2;
  let cursor = null;
  for (const [i, line] of LINES.entries()) {
    if (t < start) break;
    const [s, done] = play(line.tape, t - start);
    cursor = [text(L.titleX, L.textY + 2 * i, s, line.color), L.textY + 2 * i];
    if (!done) break;
    start += duration(line.tape) + 0.5;
  }
  if (cursor && blink) put(cursor[0], cursor[1], '█', C.white);
}

// --- Intro --------------------------------------------------------------------

function typed(s, t, cps) {
  return s.slice(0, Math.max(0, Math.floor(t * cps)));
}

function drawIntro(t) {
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) put(x, y, ' ', C.gray, C.term);
  const x = 3;
  let cursor = [text(x, 2, '$ ' + typed('open vortrag.pptx', t - 0.3, 14), C.green), 2];
  if (t > 1.8) {
    const spin = t < 4.6 ? '|/-\\'[Math.floor(t * 10) % 4] : ' ';
    const pct = t > 3.2 && t < 3.6 ? 1 : 0;
    text(x, 4, `Lade Folien ${spin} [${'░'.repeat(24)}] ${String(pct).padStart(3)}%`, C.gray);
    cursor = null;
  }
  if (t > 4.6) text(x, 6, '✗ Fehler: 0 Folien gefunden.', C.red);
  if (t > 5.4) cursor = [text(x, 8, '$ ' + typed('terraform apply && pulumi up   # Plan B', t - 5.6, 22), C.green), 8];
  if (cursor && Math.floor(t * 2.5) % 2 === 0) put(cursor[0], cursor[1], '█', C.green);
}

// --- Rendering ----------------------------------------------------------------

function draw(t) {
  ch.fill(' ');
  fg.fill(C.white);
  bg.fill(C.bg);
  if (!L.ok) {
    text(2, 1, `Terminal zu klein (${W}×${H}), mindestens ${titleWidth + 4}×27 nötig.`, C.white);
    return;
  }
  const tb = Math.max(0, t - INTRO_END);
  drawCity(tb);
  drawTitle(tb);
  drawText(tb);
  if (t < INTRO_END) {
    const wipe = Math.max(0, Math.floor(((t - INTRO_END + 0.8) / 0.8) * W));
    clipX = wipe;
    drawIntro(t);
    clipX = 0;
    if (wipe > 0) for (let y = 0; y < H; y++) put(wipe, y, '▓▒░'[y % 3], C.line, C.term);
  }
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
  draw(Number(option('--frame', INTRO_END + 12)));
  for (let y = 0; y < H; y++) console.log(ch.slice(y * W, (y + 1) * W).join('').trimEnd());
  process.exit(0);
}

let t0 = Date.now() / 1000 - (args.includes('--no-intro') ? INTRO_END : 0);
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
    if ((k === ' ' || k === '\r') && now() < INTRO_END) t0 = Date.now() / 1000 - INTRO_END;
    if (k === 'r') restart();
  });
}
const timer = setInterval(() => {
  if (now() >= INTRO_END + LOOP_SEC) restart();
  const t = now();
  draw(t);
  flush(t);
}, 1000 / FPS);
