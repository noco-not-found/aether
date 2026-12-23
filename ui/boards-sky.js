// North Star: a sky with no instructions. Behind it the solar system travels (a video that the graphics
// chip plays, or its still), or the star trails turn around one point. What is painted here: the trails,
// lens and dream pictures, gold, glow, tonight's real moon, signs, and the stars that let-go things become.
import { TAU, rng, canvas, cover, wrap, mix } from "./boards-paper.js";

export const SKYLOOKS = { dream: "Dream", lens: "Lens", print: "Print", polaroid: "Polaroid", torn: "Torn", bare: "No border" };

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const GOLD = "#ffd27a", MOON = "#cdd6ff";
export const SWEEP = 0.72;                       // how far the sky turned while the shutter was open
const TINT = ["#ffffff", "#cfe0ff", "#a9c4ff", "#ffe3b8", "#ffc79a"];

const STARS = (() => { // bucketed by colour and brightness, so thousands of arcs cost a few strokes
  const r = rng("polaris"), B = new Map();
  for (let i = 0; i < 3300; i++) {
    const rad = 26 + 3000 * r() ** 1.35, tint = Math.floor(r() ** 1.5 * 5), mag = Math.floor(r() ** 2.6 * 4), key = tint * 4 + mag;
    if (!B.has(key)) B.set(key, []);
    B.get(key).push([rad, r() * TAU]);
  }
  return [...B].map(([k, list]) => ({ tint: TINT[k >> 2], mag: k & 3, list }));
})();

let backC = null, backKey = "";
function backdrop(W, H, dpr) { // sky, last light and the ridge line; cached until the window changes
  const key = [W, H, dpr].join();
  if (key === backKey) return backC;
  backKey = key;
  const q = Math.min(1, dpr), c = canvas(W * q, H * q), x = c.getContext("2d"); x.scale(q, q);
  const g = x.createLinearGradient(0, 0, 0, H);
  for (const [o, col] of [[0, "#0c1445"], [0.36, "#152363"], [0.64, "#2b3c8c"], [0.82, "#5a5aa6"], [0.92, "#a9739f"], [1, "#e79a86"]]) g.addColorStop(o, col);
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  const r = rng("haze"), u = Math.min(1, W / 1300); x.globalCompositeOperation = "screen"; // the Milky Way, smeared by the same turning
  for (let i = 0; i < 60; i++) { const t = r(), px = W * (0.02 + t * 0.95) + (r() - 0.5) * 160 * u, py = H * (0.75 - t * 0.7) + (r() - 0.5) * 190 * u, R = (70 + r() * 190) * u, h = x.createRadialGradient(px, py, 0, px, py, R); h.addColorStop(0, r() < 0.3 ? "rgba(190,120,170,.075)" : "rgba(110,140,235,.085)"); h.addColorStop(1, "rgba(0,0,0,0)"); x.fillStyle = h; x.fillRect(px - R, py - R, R * 2, R * 2); }
  x.globalCompositeOperation = "source-over";
  const d = x.getImageData(0, 0, c.width, c.height), p = d.data; // film grain, which also hides banding
  for (let i = 0; i < p.length; i += 4) { const n = (r() - 0.5) * 11; p[i] += n; p[i + 1] += n; p[i + 2] += n; }
  x.putImageData(d, 0, 0);
  return (backC = c);
}

let ridgeC = null, ridgeKey = "";
function ridges(W, H) {
  const key = W + "," + H; if (key === ridgeKey) return ridgeC; ridgeKey = key;
  const h = Math.min(190, H * 0.24), c = canvas(W, h), x = c.getContext("2d"), r = rng("ridge");
  const layer = (base, amp, col, to, seed, trees) => {
    const s = rng(seed), f = [0.004, 0.011, 0.027].map((q) => [q, s() * 9]);
    const y = (px) => h * base - f.reduce((a, [q, o], i) => a + Math.sin(px * q + o) * amp / (i * 1.7 + 1), 0);
    const hz = x.createLinearGradient(0, h * base - amp * 1.6, 0, h); hz.addColorStop(0, col); hz.addColorStop(1, to); x.fillStyle = hz; x.beginPath(); x.moveTo(0, h); for (let px = 0; px <= W + 4; px += 4) x.lineTo(px, y(px)); x.lineTo(W, h); x.fill();
    if (trees) for (let px = -6; px < W + 6; px += 3 + r() * 6) { const t = 8 + r() * r() * 34, b = y(px) + 4, tw = t * 0.2; x.beginPath(); x.moveTo(px, b - t); for (let i = 1; i <= 4; i++) { x.lineTo(px + tw * (i / 4), b - t + (t * i) / 4); x.lineTo(px + tw * (i / 4) * 0.55, b - t + (t * i) / 4); } for (let i = 4; i >= 1; i--) { x.lineTo(px - tw * (i / 4) * 0.55, b - t + (t * i) / 4); x.lineTo(px - tw * (i / 4), b - t + (t * i) / 4); } x.closePath(); x.fill(); }
  };
  layer(0.4, 22, "#51498c", "#a4749f", "a"); layer(0.64, 17, "#2e3273", "#5f5595", "b"); layer(0.87, 11, "#111a49", "#0c1445", "c", true);
  return (ridgeC = c);
}

function starField(ctx, W, H, v, wishes, open) {
  const k = v.s ** 0.55, small = W < 420, cx = v.x, cy = v.y, sweep = Math.max(0.0015, SWEEP * open);
  const nx = clamp(cx, 0, W), ny = clamp(cy, 0, H), near = Math.hypot(cx - nx, cy - ny) / k;
  const far = Math.max(...[[0, 0], [W, 0], [0, H], [W, H]].map(([a, b]) => Math.hypot(a - cx, b - cy))) / k;
  ctx.globalCompositeOperation = "screen"; ctx.lineCap = "round";
  for (const { tint, mag, list } of STARS) {
    if (small && mag < 2) continue; // a preview only has room for the bright ones
    ctx.strokeStyle = tint; ctx.globalAlpha = [0.14, 0.27, 0.46, 0.78][mag] * (0.72 + 0.28 * (1 - open)); ctx.lineWidth = [0.6, 0.85, 1.15, 1.6][mag] * (1 + (1 - open) * 0.7) * (small ? 0.5 : 1);
    ctx.beginPath();
    for (const [r, a] of list) if (r > near && r < far) { ctx.moveTo(cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k); ctx.arc(cx, cy, r * k, a, a + sweep); }
    ctx.stroke();
  }
  for (const w of wishes) goldTrail(ctx, W, v, w, w._t ?? 1);
  ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
}

// Moving around only slides the field, so it is kept with a margin and slid until it runs out.
const M = 260; let fieldC = null, fieldKey = "", fieldAt = [0, 0], lastS = 0;
/** v = {x, y, s, dpr}: where the pole is on screen. open 0..1: how long the shutter has been open. */
export function drawSky(ctx, W, H, v, wishes, open = 1, land = true, keep = false) {
  ctx.save(); ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
  ctx.drawImage(backdrop(W, H, v.dpr), 0, 0, W, H);
  const done = wishes.filter((w) => w.gold), steady = keep && open === 1 && v.s === lastS && !done.some((w) => w._t != null);
  if (keep) lastS = v.s;
  if (!steady) starField(ctx, W, H, v, done, open);
  else {
    const key = [W, H, v.s, v.dpr, ...done.map((w) => w.id + w.x + "," + w.y)].join();
    if (key !== fieldKey || Math.abs(v.x - fieldAt[0]) > M || Math.abs(v.y - fieldAt[1]) > M) {
      const w = (W + M * 2) * v.dpr, h = (H + M * 2) * v.dpr; fieldC ||= canvas(1, 1); fieldC.width = w; fieldC.height = h;
      const x = fieldC.getContext("2d"); x.setTransform(v.dpr, 0, 0, v.dpr, 0, 0); starField(x, W + M * 2, H + M * 2, { ...v, x: v.x + M, y: v.y + M }, done, 1);
      fieldKey = key; fieldAt = [v.x, v.y];
    }
    ctx.drawImage(fieldC, v.x - fieldAt[0] - M, v.y - fieldAt[1] - M, W + M * 2, H + M * 2);
  }
  if (land) { const r = ridges(W, H); ctx.drawImage(r, 0, H - r.height + 2); }
  ctx.restore();
}

// The path a granted wish has burned across the sky: bright at the star, thinning into the dark behind it.
function goldTrail(ctx, W, v, w, t) {
  if (t <= 0) return;
  const R = Math.hypot(w.x, w.y) * v.s, a0 = Math.atan2(w.y, w.x), span = Math.min(2.5, Math.max(1.25, 640 / Math.max(120, Math.hypot(w.x, w.y))) + rng(w.id)() * 0.5) * t, z = clamp(v.s, W < 420 ? 0.2 : 0.85, 2.4);
  if (R < 2) return;
  const fade = (rgb, pow) => { const g = ctx.createConicGradient(a0, v.x, v.y); for (let i = 0; i <= 8; i++) g.addColorStop((i / 8) * (span / TAU), `rgba(${rgb},${((1 - i / 8) ** pow).toFixed(3)})`); g.addColorStop(Math.min(1, span / TAU + 0.001), `rgba(${rgb},0)`); return g; };
  ctx.lineCap = "butt"; const line = (r, wd, al, st, sp = span) => { if (R + r < 1) return; ctx.globalAlpha = al; ctx.lineWidth = wd * z; ctx.strokeStyle = st; ctx.beginPath(); ctx.arc(v.x, v.y, R + r * z, a0, a0 + sp); ctx.stroke(); };
  const amber = fade("255,132,38", 1.4), gold = fade("255,194,74", 0.9), white = fade("255,238,190", 2.4);
  ctx.globalCompositeOperation = "source-over";
  for (const [wd, al] of [[60, 0.1], [36, 0.13], [18, 0.24]]) line(0, wd, al, amber);
  const r = rng(w.id + "dust"); for (let i = 0; i < 16; i++) line((r() - 0.5) * 34, 0.7 + r() * 1.1, 0.25 + r() * 0.5, gold, span * (0.45 + r() * 0.55)); // finer threads beside it
  line(0, 5.5, 0.95, gold); line(0, 2, 0.95, white);
  ctx.lineCap = "round"; ctx.globalCompositeOperation = "screen";
}

/** A star as a lens draws it: a hot core and four long needles. */
export function star(ctx, x, y, r, col, glow = 1) {
  ctx.save(); ctx.translate(x, y); ctx.globalCompositeOperation = "lighter";
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 1.5); g.addColorStop(0, col + "cc"); g.addColorStop(0.18, col + "55"); g.addColorStop(1, col + "00"); ctx.globalAlpha = glow; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r * 1.5, 0, TAU); ctx.fill();
  ctx.globalAlpha = 1; ctx.fillStyle = mix(col, "#ffffff", 0.55);
  for (const [len, wd, off] of [[r, r * 0.055, 0], [r * 0.42, r * 0.045, Math.PI / 4]]) for (let i = 0; i < 4; i++) { ctx.save(); ctx.rotate(off + (i * Math.PI) / 2); ctx.beginPath(); ctx.moveTo(0, -wd); ctx.quadraticCurveTo(len * 0.22, -wd * 0.3, len, 0); ctx.quadraticCurveTo(len * 0.22, wd * 0.3, 0, wd); ctx.fill(); ctx.restore(); }
  ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(0, 0, r * 0.1, 0, TAU); ctx.fill(); ctx.restore();
}

const FELL = '"IM Fell DW Pica", Georgia, serif';
function engraving(ctx, R, col, a) { // the graduated ring of an old instrument
  ctx.save(); ctx.strokeStyle = col; ctx.globalAlpha = a; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.stroke(); ctx.lineWidth = 0.7; ctx.beginPath(); ctx.arc(0, 0, R + 10, 0, TAU); ctx.stroke();
  for (let i = 0; i < 120; i++) { const t = (i / 120) * TAU, l = i % 10 === 0 ? 10 : i % 5 === 0 ? 6.5 : 3.6; ctx.lineWidth = i % 10 === 0 ? 1.1 : 0.55; ctx.beginPath(); ctx.moveTo(Math.cos(t) * R, Math.sin(t) * R); ctx.lineTo(Math.cos(t) * (R + l), Math.sin(t) * (R + l)); ctx.stroke(); }
  ctx.restore();
}
const MONTHS = "January February March April May June July August September October November December".split(" ");
export const saidDate = (t) => { const d = new Date(t); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
/** Quiet the sky behind words. */
export function hush(ctx, x, y, w, h, a = 0.7) { ctx.save(); ctx.translate(x, y); ctx.scale(w, h); const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1); g.addColorStop(0, `rgba(10,16,58,${a})`); g.addColorStop(0.55, `rgba(10,16,58,${a * 0.8})`); g.addColorStop(1, "rgba(10,16,58,0)"); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 1, 0, TAU); ctx.fill(); ctx.restore(); }

export function drawLens(ctx, it, im) { // seen through an eyepiece
  const R = it.w / 2, g = ctx.createRadialGradient(0, 0, R * 0.8, 0, 0, R * 1.4); g.addColorStop(0, "rgba(8,13,50,.55)"); g.addColorStop(1, "rgba(8,13,50,0)"); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R * 1.4, 0, TAU); ctx.fill();
  ctx.save(); ctx.beginPath(); ctx.arc(0, 0, R - 3, 0, TAU); ctx.fillStyle = it.color || "#1b2660"; ctx.fill(); ctx.clip(); if (im) cover(ctx, im, it.w, it.w);
  const v = ctx.createRadialGradient(R * 0.1, -R * 0.12, R * 0.6, 0, 0, R); v.addColorStop(0, "rgba(8,13,50,0)"); v.addColorStop(1, "rgba(8,13,50,.55)"); ctx.fillStyle = v; ctx.fillRect(-R, -R, R * 2, R * 2); ctx.restore();
  engraving(ctx, R, it.gold ? GOLD : MOON, 0.95);
}

export function drawDream(ctx, it, im, k) { // no edges: the picture dissolves into the dark, never twice the same way
  const { w, h } = it, q = Math.min(k, 1500 / Math.max(w, h)), c = canvas(w * q, h * q), x = c.getContext("2d"), r = rng(it.id + "d"), m = Math.min(w, h);
  x.scale(q, q); x.translate(w / 2, h / 2);
  x.save(); x.filter = `blur(${m * 0.085 * q}px)`; x.beginPath(); const n = 26, ph = [r() * TAU, r() * TAU, r() * TAU];
  for (let i = 0; i <= n; i++) { const a = (i / n) * TAU, co = Math.cos(a), si = Math.sin(a), e = 0.56, wob = 1 + 0.045 * Math.sin(a * 3 + ph[0]) + 0.035 * Math.sin(a * 5 + ph[1]) + 0.02 * Math.sin(a * 9 + ph[2]); const px = Math.sign(co) * Math.abs(co) ** e * (w / 2 - m * 0.19) * wob, py = Math.sign(si) * Math.abs(si) ** e * (h / 2 - m * 0.19) * wob; i ? x.lineTo(px, py) : x.moveTo(px, py); }
  x.fillStyle = "#000"; x.fill(); x.restore(); x.globalCompositeOperation = "source-in"; x.fillStyle = it.color || "#1b2660"; if (im) cover(x, im, w, h); else x.fillRect(-w / 2, -h / 2, w, h);
  ctx.imageSmoothingQuality = "high"; ctx.drawImage(c, -w / 2, -h / 2, w, h);
}

// ----------------------------------------------------------------- attention
const DAY = 864e5;
/** How brightly something still glows: attention warms it, and it halves every two weeks without any. */
export const glowOf = (it) => it._g ?? (it.glow ? it.glow * 0.5 ** ((Date.now() - (it.glowAt || 0)) / (14 * DAY)) : 0);
export function drawGlow(ctx, b, g, gold) {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2, rx = b.w / 2, ry = b.h / 2, e = 34 + 52 * g; ctx.save(); ctx.translate(cx, cy); ctx.globalAlpha = Math.min(1, g);
  const sx = rx + e, sy = ry + e, m = Math.max(sx, sy); ctx.scale(sx / m, sy / m); const G = ctx.createRadialGradient(0, 0, m * 0.25, 0, 0, m), c = gold ? "255,206,110" : "255,212,132";
  const rim = gold ? "255,120,30" : "255,138,60", q = 1 - e / m; // brightest right at its edge, then quickly gone
  G.addColorStop(0, `rgba(${c},.9)`); G.addColorStop(Math.min(0.9, Math.max(0.05, (q - 0.25) / 0.75 - 0.12)), `rgba(${c},.8)`); G.addColorStop(Math.min(0.94, Math.max(0.1, (q - 0.25) / 0.75 + 0.12)), `rgba(${rim},.34)`); G.addColorStop(0.97, `rgba(${rim},.05)`); G.addColorStop(1, `rgba(${rim},0)`); ctx.fillStyle = G; ctx.beginPath(); ctx.arc(0, 0, m, 0, TAU); ctx.fill(); ctx.restore();
}

/** Gold things join the journey: a wake streams behind them, the way the planets leave theirs. */
export function drawWake(ctx, it, b) {
  const t = it._t ?? 1; if (t <= 0) return;
  const r = rng(it.id + "w"), L = (620 + r() * 260) * t, w = Math.min(b.w, b.h) * 0.34; ctx.save(); ctx.translate(it.x, it.y); ctx.rotate(2.51); ctx.lineCap = "round";
  const fade = (c, a) => { const g = ctx.createLinearGradient(0, 0, L, 0); g.addColorStop(0, `rgba(${c},${a})`); g.addColorStop(0.3, `rgba(${c},${a * 0.6})`); g.addColorStop(1, `rgba(${c},0)`); return g; };
  ctx.fillStyle = fade("255,168,70", 0.17); ctx.beginPath(); ctx.moveTo(0, -w); ctx.quadraticCurveTo(L * 0.5, -w * 0.5, L, 0); ctx.quadraticCurveTo(L * 0.5, w * 0.5, 0, w); ctx.fill();
  for (let i = 0; i < 15; i++) { const o = (r() * 2 - 1) * w * 0.92, l = L * (0.4 + r() * 0.6), core = i < 3; ctx.strokeStyle = fade(core ? "255,226,160" : "255,190,84", core ? 0.95 : 0.35 + r() * 0.4); ctx.lineWidth = core ? 2.6 : 0.7 + r() * 1.3; ctx.beginPath(); ctx.moveTo(0, o); ctx.bezierCurveTo(l * 0.35, o * 0.9 + (r() - 0.5) * 16, l * 0.7, o * 0.45, l, o * 0.16); ctx.stroke(); }
  ctx.restore();
}

// ------------------------------------------------------------ let go, and signs
export function drawStar(ctx, it) { const r = rng(it.id); star(ctx, 0, 0, 17 + r() * 13, TINT[Math.floor(r() * 5)], 0.75); }
export const SIGN = 19;
export function signLines(ctx, it) { ctx.font = `italic ${SIGN}px ${FELL}`; return it.s ? wrap(ctx, it.s, 210) : []; }
export function drawSign(ctx, it) {
  const L = signLines(ctx, it); if (L.length) hush(ctx, 0, 24 + (L.length * SIGN) / 2, 60 + Math.max(...L.map((l) => ctx.measureText(l).width)) * 0.62, 22 + L.length * SIGN * 0.75, 0.8);
  star(ctx, 0, 0, 14, "#ffd9f0", 0.9); const r = rng(it.id); ctx.fillStyle = "#ffe9f6"; for (let i = 0; i < 5; i++) { const a = r() * TAU, d = 14 + r() * 16; ctx.globalAlpha = 0.35 + r() * 0.5; ctx.beginPath(); ctx.arc(Math.cos(a) * d, Math.sin(a) * d, 0.7 + r() * 0.9, 0, TAU); ctx.fill(); }
  ctx.globalAlpha = 0.9; ctx.font = `italic ${SIGN}px ${FELL}`; ctx.fillStyle = "#f6e9ff"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; L.forEach((l, i) => ctx.fillText(l, 0, 30 + i * SIGN * 1.1));
}

// ------------------------------------------------------------- tonight's moon
/** {lit: 0..1, waxing, name} from the mean elements with the main corrections (Meeus, ch. 48). */
export function moonNow(t = Date.now()) {
  const T = (t / DAY + 2440587.5 - 2451545) / 36525, d = Math.PI / 180, D = 297.8501921 + 445267.1114034 * T, M = 357.5291092 + 35999.0502909 * T, m = 134.9633964 + 477198.8675055 * T;
  const e = D + 6.289 * Math.sin(m * d) - 2.1 * Math.sin(M * d) + 1.274 * Math.sin((2 * D - m) * d) + 0.658 * Math.sin(2 * D * d) + 0.214 * Math.sin(2 * m * d) + 0.11 * Math.sin(D * d), a = ((e % 360) + 360) % 360;
  const lit = (1 - Math.cos(a * d)) / 2, waxing = a < 180, name = lit < 0.02 ? "New moon" : lit > 0.98 ? "Full moon" : Math.abs(lit - 0.5) < 0.05 ? (waxing ? "First quarter" : "Last quarter") : `${waxing ? "Waxing" : "Waning"} ${lit < 0.5 ? "crescent" : "gibbous"}`;
  return { lit, waxing, name, angle: a * d };
}
let moonC = null, moonKey = "";
function moonFace(angle) {
  const key = angle.toFixed(2); if (key === moonKey) return moonC; moonKey = key;
  const N = 420, c = canvas(N, N), x = c.getContext("2d"), t = canvas(N, N), y = t.getContext("2d"), r = rng("luna"), R = N / 2 - 2;
  y.fillStyle = "#e6e2da"; y.fillRect(0, 0, N, N);
  y.filter = "blur(9px)"; // the seas, roughly where they are
  for (const [a, b, w, h, o] of [[-0.32, -0.42, 0.3, 0.26, 0.5], [0.22, -0.36, 0.2, 0.18, 0.5], [0.36, -0.1, 0.24, 0.17, 0.55], [0.58, -0.3, 0.1, 0.13, 0.5], [0.62, 0.04, 0.14, 0.18, 0.42], [0.42, 0.16, 0.13, 0.12, 0.4], [-0.6, -0.08, 0.22, 0.42, 0.42], [-0.22, 0.3, 0.2, 0.13, 0.36], [-0.5, 0.36, 0.12, 0.11, 0.42], [0.02, -0.66, 0.34, 0.07, 0.3]]) { y.fillStyle = `rgba(112,112,126,${o})`; y.beginPath(); y.ellipse(N / 2 + a * R, N / 2 + b * R, w * R, h * R, r(), 0, TAU); y.fill(); }
  y.filter = "none"; for (let i = 0; i < 260; i++) { const a = r() * TAU, d = Math.sqrt(r()) * R, s = 1 + r() ** 5 * 13, px = N / 2 + Math.cos(a) * d, py = N / 2 + Math.sin(a) * d; y.strokeStyle = `rgba(255,255,255,${0.12 + r() * 0.2})`; y.fillStyle = `rgba(90,90,104,${0.08 + r() * 0.12})`; y.lineWidth = 0.8; y.beginPath(); y.arc(px, py, s, 0, TAU); y.fill(); y.stroke(); }
  for (const [a, b, l] of [[-0.06, 0.68, 0.62], [-0.33, -0.16, 0.2], [-0.62, -0.38, 0.13]]) for (let i = 0; i < 34; i++) { const an = r() * TAU, q = l * R * (0.35 + r() * 0.65); y.strokeStyle = `rgba(255,255,255,${0.05 + r() * 0.1})`; y.lineWidth = 0.8 + r() * 1.8; y.beginPath(); y.moveTo(N / 2 + a * R, N / 2 + b * R); y.lineTo(N / 2 + a * R + Math.cos(an) * q, N / 2 + b * R + Math.sin(an) * q); y.stroke(); }
  const src = y.getImageData(0, 0, N, N), p = src.data, lx = Math.sin(angle), lz = -Math.cos(angle);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const u = (i - N / 2 + 0.5) / R, w = (j - N / 2 + 0.5) / R, rr = u * u + w * w, o = (j * N + i) * 4; if (rr > 1.02) { p[o + 3] = 0; continue; } const z = Math.sqrt(Math.max(0, 1 - rr)), l = Math.max(0, Math.min(1, (u * lx + z * lz) * 3.2 + 0.08)), k = 0.055 + 0.98 * l ** 0.8 * (0.82 + 0.18 * z); p[o] *= k * 1.0; p[o + 1] *= k * 0.985; p[o + 2] *= k * (l > 0.2 ? 0.95 : 1.4); p[o + 3] = 255 * Math.min(1, Math.max(0, (1 - Math.sqrt(rr)) * R + 0.5)); }
  x.putImageData(src, 0, 0); return (moonC = c);
}
export function drawMoon(ctx, it) {
  const n = moonNow(), R = it.w / 2, g = ctx.createRadialGradient(0, 0, R * 0.9, 0, 0, R * 2.1); g.addColorStop(0, `rgba(214,222,255,${0.08 + 0.36 * n.lit})`); g.addColorStop(0.4, `rgba(190,202,255,${0.02 + 0.11 * n.lit})`); g.addColorStop(1, "rgba(190,202,255,0)");
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R * 2.1, 0, TAU); ctx.fill(); ctx.imageSmoothingQuality = "high"; ctx.drawImage(moonFace(n.angle), -R, -R, it.w, it.w);
}
