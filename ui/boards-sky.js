// North Star: a long-exposure photograph of the night. Every star turns around one point, as the real
// sky turns around Polaris, and that point is the sentence you steer by. Wishes are pictures seen
// through an eyepiece. One that came true turns gold and leaves its own trail among the others, so the
// sky slowly fills with them.
import { TAU, rng, canvas, cover, wrap, mix } from "./boards-paper.js";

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
  for (const w of wishes) if (w.done) goldTrail(ctx, W, v, w, w._t ?? 1);
  ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
}

// Moving around only slides the field, so it is kept with a margin and slid until it runs out.
const M = 260; let fieldC = null, fieldKey = "", fieldAt = [0, 0], lastS = 0;
/** v = {x, y, s, dpr}: where the pole is on screen. open 0..1: how long the shutter has been open. */
export function drawSky(ctx, W, H, v, wishes, open = 1, land = true, keep = false) {
  ctx.save(); ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
  ctx.drawImage(backdrop(W, H, v.dpr), 0, 0, W, H);
  const done = wishes.filter((w) => w.done), steady = keep && open === 1 && v.s === lastS && !done.some((w) => w._t != null);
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
/** Same number of lines, but no lonely last word. */
function balanced(ctx, s, w) { let L = wrap(ctx, s, w); if (L.length < 2 || s.includes("\n")) return L; for (let q = w * 0.94; q > w * 0.45; q *= 0.94) { const M = wrap(ctx, s, q); if (M.length > L.length || M.some((l) => ctx.measureText(l).width > q)) break; L = M; } return L; }
const MONTHS = "January February March April May June July August September October November December".split(" ");
export const saidDate = (d) => { const [y, m, day] = String(d).split("-").map(Number); return `${day ? day + " " : ""}${MONTHS[m - 1]} ${y}`; };

export function wishText(ctx, w) {
  const fs = clamp(w.w * 0.125, 18, 34); ctx.font = `${fs}px ${FELL}`;
  return { fs, lines: w.s ? balanced(ctx, w.s, w.w * 1.35) : [], date: w.done ? `Since ${saidDate(w.done)}` : w.when ? `By ${saidDate(w.when)}` : "" };
}
export function wishWidth(ctx, w) { const t = wishText(ctx, w); return Math.max(w.w, ...t.lines.map((l) => ctx.measureText(l).width), t.date ? t.fs * 6 : 0); }
export function wishHeight(ctx, w) { const t = wishText(ctx, w); return w.w / 2 + 26 + t.lines.length * t.fs * 1.12 + (t.date ? t.fs : 0); }

export function drawWish(ctx, w, im) {
  const R = w.w / 2, done = !!w.done, t = done ? (w._t ?? 1) : 0, col = t > 0.5 ? GOLD : MOON;
  const g = ctx.createRadialGradient(0, 0, R * 0.8, 0, 0, R * 1.55); g.addColorStop(0, "rgba(8,13,50,.62)"); g.addColorStop(1, "rgba(8,13,50,0)"); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R * 1.55, 0, TAU); ctx.fill();
  if (t) { ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.globalAlpha = 0.34 * t; const h = ctx.createRadialGradient(0, 0, R * 0.9, 0, 0, R * 1.7); h.addColorStop(0, "#e59a4a"); h.addColorStop(1, "#e59a4a00"); ctx.fillStyle = h; ctx.beginPath(); ctx.arc(0, 0, R * 1.7, 0, TAU); ctx.fill(); ctx.restore(); }
  ctx.save(); ctx.beginPath(); ctx.arc(0, 0, R - 3, 0, TAU);
  if (im) {
    ctx.clip(); ctx.save(); if (t < 1) ctx.filter = `saturate(${0.5 + 0.5 * t}) brightness(${0.86 + 0.14 * t})`; cover(ctx, im, w.w, w.w); ctx.restore();
    if (t < 1) { ctx.globalCompositeOperation = "soft-light"; ctx.globalAlpha = (1 - t) * 0.75; ctx.fillStyle = "#3247b8"; ctx.fillRect(-R, -R, R * 2, R * 2); ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1; }
    const v = ctx.createRadialGradient(R * 0.1, -R * 0.12, R * 0.55, 0, 0, R); v.addColorStop(0, "rgba(8,13,50,0)"); v.addColorStop(1, "rgba(8,13,50,.62)"); ctx.fillStyle = v; ctx.fillRect(-R, -R, R * 2, R * 2);
  } else {
    ctx.fillStyle = "rgba(14,22,72,.46)"; ctx.fill(); ctx.fillStyle = MOON; ctx.globalAlpha = 0.86; ctx.textAlign = "center"; ctx.textBaseline = "middle"; const fs = clamp(w.w * 0.105, 15, 28); ctx.font = `italic ${fs}px ${FELL}`;
    const L = wrap(ctx, w.missing ? "This picture was deleted" : w.label || "Choose a picture", w.w * 0.68); L.forEach((l, i) => ctx.fillText(l, 0, (i - (L.length - 1) / 2) * fs * 1.15));
  }
  ctx.restore();
  engraving(ctx, R, col, im ? 0.95 : 0.6);
  star(ctx, 0, -R - 5, 13 + 31 * t, t > 0.02 ? GOLD : MOON, 0.7 + 0.3 * t);
  const T = wishText(ctx, w); let y = R + 26 + T.fs * 0.55;
  if (T.lines.length || T.date) { const n = T.lines.length + (T.date ? 1 : 0), tw = Math.max(...T.lines.map((l) => ctx.measureText(l).width), T.date ? T.fs * 6 : 0); hush(ctx, 0, y + ((n - 1) * T.fs) / 2, tw * 0.66 + 44, n * T.fs * 0.72 + 26, 0.72); }
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.shadowColor = "rgba(8,13,50,.9)"; ctx.shadowBlur = 10; ctx.fillStyle = "#f3f4ff";
  ctx.font = `${T.fs}px ${FELL}`; for (const l of T.lines) { ctx.fillText(l, 0, y); y += T.fs * 1.12; }
  if (T.date) { ctx.font = `italic ${T.fs * 0.8}px ${FELL}`; ctx.fillStyle = t > 0.5 ? GOLD : MOON; ctx.fillText(T.date, 0, y - T.fs * 0.04); }
  ctx.shadowBlur = 0;
}

export function northLayout(ctx, n) { const fs = n.size || 46; ctx.font = `italic ${fs}px ${FELL}`; const lines = balanced(ctx, n.s || "What do you steer by?", n.w || 460); return { fs, lines, h: 62 + lines.length * fs * 1.08 }; }
/** Quiet the sky behind words. */
export function hush(ctx, x, y, w, h, a = 0.7) { ctx.save(); ctx.translate(x, y); ctx.scale(w, h); const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1); g.addColorStop(0, `rgba(14,24,84,${a})`); g.addColorStop(0.55, `rgba(14,24,84,${a * 0.8})`); g.addColorStop(1, "rgba(14,24,84,0)"); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 1, 0, TAU); ctx.fill(); ctx.restore(); }
export function drawNorth(ctx, n) {
  const { fs, lines } = northLayout(ctx, n), tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
  hush(ctx, 0, 96 + ((lines.length - 1) * fs * 1.08) / 2, tw * 0.72 + 60, lines.length * fs * 0.8 + 46, 0.78);
  star(ctx, 0, 0, 92, "#e9efff"); ctx.font = `italic ${fs}px ${FELL}`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#fff"; ctx.globalAlpha = n.s ? 1 : 0.74; ctx.shadowColor = "rgba(8,13,50,.95)"; ctx.shadowBlur = 16;
  lines.forEach((l, i) => { ctx.fillText(l, 0, 96 + i * fs * 1.08); }); ctx.shadowBlur = 0; ctx.globalAlpha = 1;
}
