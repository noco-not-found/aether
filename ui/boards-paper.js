// The paper world: handmade paper under window light, prints held by washi tape and pins, gouache
// colour chips, pencilled placeholders. Everything is painted here, so a board exports exactly as it looks.
// Painters draw around (0,0) in board units; the caller has already moved, turned and scaled the context.

export const TAU = Math.PI * 2;
export function rng(seed) {
  let a = 2166136261;
  for (const ch of String(seed)) a = Math.imul(a ^ ch.charCodeAt(0), 16777619);
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const canvas = (w, h) => { const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ------------------------------------------------------------------ colour
export const hex = (r, g, b) => "#" + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");
export const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return hex(...x.map((v, i) => v + (y[i] - v) * t)); };
export const lum = (h) => { const [r, g, b] = rgb(h); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };
function lab(h) {
  const [r, g, b] = rgb(h).map((v) => { v /= 255; return v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92; });
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const dist = (a, b) => { const x = lab(a), y = lab(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };

const NAMES = { "Soot": "#1f1e22", "Wet slate": "#3f4752", "Rain cloud": "#7d8791", "Dove": "#b9bcc0", "Eggshell": "#eeeae1", "Chalk": "#f8f8f6", "Oat": "#d9c9ab", "Cork": "#b08a5e", "Walnut": "#5d4130", "Cocoa": "#3b2620",
  "Brick": "#9b4434", "Rust": "#b8562c", "Persimmon": "#ea6a2f", "Apricot": "#f3ab74", "Peach skin": "#f5cdb2", "Marigold": "#f0a51e", "Butter": "#f6dd8b", "Mustard": "#c3971f", "Pistachio": "#b9cb8a", "Moss": "#6f7a36",
  "Pine": "#24483a", "Fern": "#4b8a4c", "Sage": "#9dae93", "Mint": "#b5e0cc", "Lagoon": "#1f8f92", "Sea glass": "#8ec7c4", "Sky": "#8fc1ea", "Cornflower": "#5b84d8", "Ultramarine": "#2a3fa8", "Midnight": "#161c3f",
  "Denim": "#3f5d86", "Iris": "#6b57b5", "Wisteria": "#ac9be0", "Lilac": "#d3c4ea", "Plum": "#5b2a56", "Orchid": "#c46bb8", "Sakura": "#f4c6d2", "Rose": "#dd6f8e", "Raspberry": "#b0234f", "Poppy": "#d9302c", "Wine": "#5e1828", "Clay": "#a87464" };
export function colourName(h) { let best = "", d = 1e9; for (const [n, v] of Object.entries(NAMES)) { const e = dist(h, v); if (e < d) { d = e; best = n; } } return best; }

/** The n main colours of some pictures: k-means in Lab, favouring colours that carry the mood over greys. */
export function palette(images, n = 5) {
  const px = [];
  const c = canvas(28, 28), x = c.getContext("2d", { willReadFrequently: true });
  for (const im of images) {
    x.clearRect(0, 0, 28, 28); x.drawImage(im, 0, 0, 28, 28);
    const d = x.getImageData(0, 0, 28, 28).data;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) { const h = hex(d[i], d[i + 1], d[i + 2]); const l = lab(h); px.push({ h, l, w: 1 + Math.hypot(l[1], l[2]) / 18 }); }
  }
  if (!px.length) return [];
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const mid = [px.reduce((a, b) => (b.w > a.w ? b : a)).l];
  while (mid.length < n) { let far = px[0], fd = -1; for (const p of px) { const e = Math.min(...mid.map((m) => d2(p.l, m))) * p.w; if (e > fd) { fd = e; far = p; } } mid.push(far.l); }
  let own = [];
  for (let it = 0; it < 9; it++) {
    const s = mid.map(() => [0, 0, 0, 0]);
    own = px.map((p) => { let b = 0, bd = 1e12; mid.forEach((m, i) => { const e = d2(p.l, m); if (e < bd) { bd = e; b = i; } }); const t = s[b]; t[0] += p.l[0] * p.w; t[1] += p.l[1] * p.w; t[2] += p.l[2] * p.w; t[3] += p.w; return b; });
    s.forEach((t, i) => { if (t[3]) mid[i] = [t[0] / t[3], t[1] / t[3], t[2] / t[3]]; });
  }
  // a real pixel nearest each centre, so the colour exists in the picture
  return mid.map((m, i) => { let b = px[0], bd = 1e12; px.forEach((p, j) => { if (own[j] !== i) return; const e = d2(p.l, m); if (e < bd) { bd = e; b = p; } }); return b.h; })
    .sort((a, b) => lab(b)[0] - lab(a)[0]);
}

// ------------------------------------------------------------------- paper
export const SURFACES = {
  kozo: { name: "Kozo", base: "#dde3dd", dark: "#8c9b92", light: "#fafdf8", ink: "#27332f" },
  rain: { name: "Rain", base: "#bccbd8", dark: "#73889d", light: "#e7f1f8", ink: "#1f2d3d" },
  sakura: { name: "Sakura", base: "#ecd3d6", dark: "#b88a93", light: "#fff3f3", ink: "#45242e" },
  indigo: { name: "Indigo", base: "#2f3f70", dark: "#1b264b", light: "#7d90c9", ink: "#e9eefc" },
};
const tiles = {};
function tile(key) {
  if (tiles[key]) return tiles[key];
  const S = SURFACES[key], N = 768, c = canvas(N, N), x = c.getContext("2d"), r = rng("paper" + key);
  x.fillStyle = S.base; x.fillRect(0, 0, N, N);
  // cloudy pulp: big soft blots, drawn wrapped so the sheet has no seams
  const wrap = (px, py, rad, f) => { for (const ox of [-N, 0, N]) for (const oy of [-N, 0, N]) if (px + ox > -rad && px + ox < N + rad && py + oy > -rad && py + oy < N + rad) f(px + ox, py + oy); };
  for (let i = 0; i < 70; i++) {
    const px = r() * N, py = r() * N, rad = 40 + r() * 150, col = r() < 0.5 ? S.light : S.dark;
    wrap(px, py, rad, (a, b) => { const g = x.createRadialGradient(a, b, 0, a, b, rad); g.addColorStop(0, col + "14"); g.addColorStop(1, col + "00"); x.fillStyle = g; x.fillRect(a - rad, b - rad, rad * 2, rad * 2); });
  }
  // long bark fibres
  x.lineCap = "round";
  for (let i = 0; i < 420; i++) {
    const px = r() * N, py = r() * N, len = 14 + r() * r() * 150, a = r() * TAU, k = (r() - 0.5) * 1.6, light = r() < 0.55;
    x.strokeStyle = (light ? S.light : S.dark) + (light ? "66" : r() < 0.12 ? "88" : "2b"); x.lineWidth = 0.4 + r() * (light ? 1.1 : 0.7);
    wrap(px, py, len, (u, v) => { x.beginPath(); x.moveTo(u, v); x.quadraticCurveTo(u + Math.cos(a) * len * 0.5, v + Math.sin(a) * len * 0.5, u + Math.cos(a + k) * len, v + Math.sin(a + k) * len); x.stroke(); });
  }
  // tooth
  const d = x.getImageData(0, 0, N, N), p = d.data;
  for (let i = 0; i < p.length; i += 4) { const n = (r() - 0.5) * 9; p[i] += n; p[i + 1] += n; p[i + 2] += n; }
  x.putImageData(d, 0, 0);
  return (tiles[key] = c);
}

// Late sun through a window with a branch outside: fixed to the screen like real light on a desk.
let lightC = null, lightKey = "";
function windowLight(W, H, dark) {
  const key = `${W}x${H}${dark}`;
  if (key === lightKey) return lightC;
  lightKey = key;
  const s = 0.25, w = W * s, h = H * s, c = canvas(w, h), x = c.getContext("2d"), r = rng("branch");
  x.filter = `blur(${Math.max(1.4, w / 190)}px)`; x.save(); x.translate(w * 0.42, h * 0.06); x.transform(1, 0.13, -0.5, 1, 0, 0);
  x.fillStyle = "#fff"; const pw = w * 0.165, ph = h * 0.27;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) x.fillRect(i * (pw + w * 0.018), j * (ph + h * 0.035), pw, ph);
  x.globalCompositeOperation = "destination-out"; x.strokeStyle = "#000"; x.lineCap = "round";
  const twig = (px, py, a, len, wd) => {
    if (len < h * 0.035) return;
    const ex = px + Math.cos(a) * len, ey = py + Math.sin(a) * len;
    x.globalAlpha = 0.5; x.lineWidth = wd; x.beginPath(); x.moveTo(px, py); x.lineTo(ex, ey); x.stroke();
    for (let i = 0; i < 4; i++) { const t = r(), l = h * (0.016 + r() * 0.026); x.globalAlpha = 0.42; x.beginPath(); x.ellipse(px + (ex - px) * t + (r() - 0.5) * l * 1.6, py + (ey - py) * t + (r() - 0.5) * l * 1.6, l, l * 0.36, a + (r() - 0.5) * 2, 0, TAU); x.fill(); }
    twig(ex, ey, a + 0.25 + r() * 0.4, len * 0.78, wd * 0.7); twig(ex, ey, a - 0.3 - r() * 0.45, len * 0.7, wd * 0.7);
  };
  twig(w * 0.56, h * 0.02, 2.0, h * 0.17, h * 0.012); twig(w * 0.02, h * 0.88, -0.7, h * 0.13, h * 0.009);
  x.restore(); x.filter = "none"; x.globalCompositeOperation = "source-in"; x.fillStyle = dark ? "#b9c8ff" : "#fff6dc"; x.fillRect(0, 0, w, h);
  return (lightC = c);
}

export function drawDesk(ctx, W, H, v, surface) {
  const S = SURFACES[surface] || SURFACES.kozo, dark = surface === "indigo";
  ctx.save();
  const p = ctx.createPattern(tile(SURFACES[surface] ? surface : "kozo"), "repeat"), k = clamp(v.s, 0.45, 1.6) * v.dpr;
  p.setTransform(new DOMMatrix([k, 0, 0, k, v.x * v.dpr, v.y * v.dpr]));
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = p; ctx.fillRect(0, 0, W * v.dpr, H * v.dpr);
  ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
  ctx.imageSmoothingQuality = "high";
  ctx.globalCompositeOperation = "soft-light"; ctx.globalAlpha = dark ? 0.4 : 0.85; ctx.drawImage(windowLight(W, H, dark), 0, 0, W, H);
  ctx.globalCompositeOperation = "multiply"; ctx.globalAlpha = 1;
  const g = ctx.createRadialGradient(W * 0.6, H * 0.4, Math.min(W, H) * 0.3, W * 0.5, H * 0.5, Math.hypot(W, H) * 0.62);
  g.addColorStop(0, "#ffffff"); g.addColorStop(1, mix("#ffffff", S.dark, dark ? 0.75 : 0.42)); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

// ------------------------------------------------------------------ pieces
/** A rectangle whose edge wanders: small = cut paper, large = torn paper. */
function edge(ctx, w, h, amp, seed, step = 7) {
  const r = rng(seed), P = [];
  let n = 0; const j = () => { n = n * 0.6 + (r() - 0.5) * amp * 1.6; return n + (r() - 0.5) * amp * 0.7; };
  const side = (x0, y0, x1, y1, nx, ny) => { const L = Math.hypot(x1 - x0, y1 - y0), k = Math.max(2, Math.round(L / step)); for (let i = 0; i < k; i++) { const t = i / k, o = j(); P.push([x0 + (x1 - x0) * t + nx * o, y0 + (y1 - y0) * t + ny * o]); } };
  const a = w / 2, b = h / 2;
  side(-a, -b, a, -b, 0, 1); side(a, -b, a, b, 1, 0); side(a, b, -a, b, 0, 1); side(-a, b, -a, -b, 1, 0);
  ctx.beginPath(); P.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
}

// light comes from the upper right everywhere, whatever way the piece is turned
function shadow(ctx, it, k, blur, d, col, paint) {
  const a = 2.2 - (it.r || 0);
  ctx.save(); ctx.shadowColor = col; ctx.shadowBlur = blur * k; ctx.shadowOffsetX = Math.cos(a) * d * k; ctx.shadowOffsetY = Math.sin(a) * d * k; paint(); ctx.restore();
}
function sheet(ctx, it, k, w, h, amp, col, lift = 1) {
  const go = () => { edge(ctx, w, h, amp, it.id); ctx.fillStyle = col; ctx.fill(); };
  shadow(ctx, it, k, 26 * lift, 13 * lift, "rgba(28,34,52,.30)", go);
  shadow(ctx, it, k, 4, 2, "rgba(28,34,52,.38)", go);
}
export function cover(ctx, im, w, h) {
  const iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height, s = Math.max(w / iw, h / ih);
  ctx.imageSmoothingQuality = "high"; ctx.drawImage(im, (iw - w / s) / 2, (ih - h / s) / 2, w / s, h / s, -w / 2, -h / 2, w, h);
}

const WASHI = ["#9fc4e8", "#f2b3c4", "#f1cf6d", "#a9cf9b", "#e88f6b", "#b9a9e6"];
function tape(ctx, x, y, w, a, i, seed) {
  const h = clamp(w * 0.29, 15, 30), r = rng(seed), c = WASHI[i % WASHI.length], z = h / 6;
  ctx.save(); ctx.translate(x, y); ctx.rotate(a);
  ctx.beginPath(); ctx.moveTo(-w / 2, -h / 2); ctx.lineTo(w / 2, -h / 2);
  for (let q = 1; q <= 6; q++) ctx.lineTo(w / 2 + (q % 2 ? 2.6 : 0), -h / 2 + z * q);
  ctx.lineTo(-w / 2, h / 2); for (let q = 5; q >= 0; q--) ctx.lineTo(-w / 2 - (q % 2 ? 2.6 : 0), -h / 2 + z * q); ctx.closePath();
  ctx.save(); ctx.shadowColor = "rgba(28,34,52,.22)"; ctx.shadowBlur = 5; ctx.shadowOffsetY = 1.5; ctx.fillStyle = c + "d6"; ctx.fill(); ctx.restore();
  ctx.clip(); ctx.globalAlpha = 0.5; ctx.strokeStyle = ctx.fillStyle = "#fff";
  if (i % 3 === 0) { ctx.lineWidth = 3.4; for (let q = -w; q < w; q += 11) { ctx.beginPath(); ctx.moveTo(q, h); ctx.lineTo(q + h * 2, -h); ctx.stroke(); } }
  else if (i % 3 === 1) for (let q = -w / 2, n = 0; q < w / 2; q += 7, n++) { ctx.beginPath(); ctx.arc(q, (n % 2 ? 1 : -1) * h * 0.22, 1.7, 0, TAU); ctx.fill(); }
  else { ctx.lineWidth = 1.2; for (const q of [-0.3, 0, 0.3]) { ctx.beginPath(); ctx.moveTo(-w, q * h); ctx.lineTo(w, q * h); ctx.stroke(); } }
  ctx.globalAlpha = 0.16; ctx.strokeStyle = "#fff"; ctx.lineWidth = 0.6; for (let q = 0; q < 14; q++) { const yy = (r() - 0.5) * h; ctx.beginPath(); ctx.moveTo(-w / 2, yy); ctx.lineTo(w / 2, yy + (r() - 0.5) * 3); ctx.stroke(); }
  ctx.restore();
}
const PINS = ["#d8412f", "#2d57c4", "#e9b01f", "#2f8f6a", "#ef8fae", "#f2f0ea"];
function pin(ctx, x, y, i, it) {
  const c = PINS[i % PINS.length], a = 2.2 - (it.r || 0);
  ctx.save(); ctx.translate(x, y);
  ctx.save(); ctx.filter = "blur(1.5px)"; ctx.strokeStyle = "rgba(20,24,40,.42)"; ctx.lineCap = "round"; ctx.lineWidth = 9; ctx.beginPath(); ctx.moveTo(2, 2); ctx.lineTo(Math.cos(a) * 15, Math.sin(a) * 15); ctx.stroke(); ctx.restore();
  const g = ctx.createRadialGradient(3, -4, 1, 0, 0, 10.5); g.addColorStop(0, mix(c, "#ffffff", 0.75)); g.addColorStop(0.35, c); g.addColorStop(1, mix(c, "#101426", 0.45));
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 9.5, 0, TAU); ctx.fill(); ctx.restore();
}

export const LOOKS = ["print", "polaroid", "torn", "bare"];
export const HOLDS = ["tape", "pin", "none"];
/** How far a picture's paper reaches past the picture itself: [side, top, bottom]. */
export function margins(it) {
  const m = clamp(Math.min(it.w, it.h) * 0.055, 6, 16);
  return it.look === "bare" ? [0, 0, 0] : it.look === "polaroid" ? [m, m, m * 4.2] : it.look === "torn" ? [7, 7, 7] : [m, m, m];
}

export function drawPic(ctx, it, im, k) {
  const { w, h } = it, [sx, st, sb] = margins(it), r = rng(it.id + "x");
  ctx.save(); ctx.translate(0, (sb - st) / 2);
  const W = w + sx * 2, H = h + st + sb;
  sheet(ctx, it, k, W, H, it.look === "torn" ? 5 : it.look === "bare" ? 0 : 0.55, it.look === "bare" ? "#ccd" : "#fafaf7");
  ctx.restore();
  ctx.save();
  if (it.look === "torn") edge(ctx, w - 4, h - 4, 4.4, it.id + "in"); else { ctx.beginPath(); ctx.rect(-w / 2, -h / 2, w, h); }
  ctx.fillStyle = it.color || "#c9ced3"; ctx.fill();
  if (im) { ctx.clip(); cover(ctx, im, w, h); }
  ctx.restore();
  if (it.look !== "bare") { ctx.save(); ctx.strokeStyle = "rgba(30,34,50,.14)"; ctx.lineWidth = 0.6; if (it.look !== "torn") ctx.strokeRect(-w / 2, -h / 2, w, h); ctx.restore(); }
  // a breath of light across the print's surface
  ctx.save(); ctx.beginPath(); ctx.rect(-w / 2, -h / 2, w, h); ctx.clip(); const g = ctx.createLinearGradient(w / 2, -h / 2, -w / 2, h / 2); g.addColorStop(0, "rgba(255,255,255,.13)"); g.addColorStop(0.5, "rgba(255,255,255,0)"); ctx.fillStyle = g; ctx.fillRect(-w / 2, -h / 2, w, h); ctx.restore();
  const ty = -h / 2 - st, i = it.tone ?? Math.floor(r() * 6);
  if (it.hold === "tape") {
    const tw = clamp(w * 0.3, 44, 96);
    if (w > 330) { tape(ctx, -w / 2 + 6, ty + 8, tw, -0.72 + r() * 0.1, i, it.id + 1); tape(ctx, w / 2 - 6, ty + 8, tw, 0.7 + r() * 0.1, i, it.id + 2); }
    else tape(ctx, (r() - 0.5) * w * 0.16, ty, tw, (r() - 0.5) * 0.14, i, it.id);
  } else if (it.hold === "pin") pin(ctx, (r() - 0.5) * 6, ty + Math.max(12, st), i, it);
}

/** A pencilled place for a picture you haven't chosen yet. */
export function drawSlot(ctx, it, ink) {
  const { w, h } = it, r = rng(it.id);
  ctx.save(); ctx.strokeStyle = ink; ctx.lineCap = "round";
  for (let p = 0; p < 2; p++) {
    ctx.globalAlpha = p ? 0.28 : 0.5; ctx.lineWidth = p ? 0.8 : 1.3; const o = () => (r() - 0.5) * 5, a = w / 2, b = h / 2, e = 7;
    for (const [x0, y0, x1, y1] of [[-a - e, -b, a + e, -b], [a, -b - e, a, b + e], [a + e, b, -a - e, b], [-a, b + e, -a, -b - e]]) { ctx.beginPath(); ctx.moveTo(x0 + o(), y0 + o()); ctx.quadraticCurveTo((x0 + x1) / 2 + o(), (y0 + y1) / 2 + o(), x1 + o(), y1 + o()); ctx.stroke(); }
  }
  ctx.globalAlpha = 0.85; ctx.fillStyle = ink; ctx.textAlign = "center"; ctx.textBaseline = "middle"; const fs = clamp(w / 8, 20, 32); ctx.font = `${fs}px "Nanum Pen Script"`;
  const L = wrap(ctx, it.label || "Click to choose a picture", w - 24); L.forEach((l, i) => ctx.fillText(l, 0, (i - (L.length - 1) / 2) * fs * 1.02));
  ctx.restore();
}

export function drawChip(ctx, it, k) {
  const { w, h } = it, c = it.c || "#b9bcc0", r = rng(it.id + "g"), ph = h * 0.72, top = -h / 2;
  sheet(ctx, it, k, w, h, 0.5, "#fbfbf8", 0.6);
  if (!it.c) { // nothing mixed yet: a pencilled patch
    ctx.save(); ctx.beginPath(); ctx.rect(-w / 2 + 9, top + 9, w - 18, ph - 6); ctx.strokeStyle = "rgba(42,47,60,.4)"; ctx.lineWidth = 0.9; ctx.stroke(); ctx.clip(); ctx.globalAlpha = 0.45;
    for (let q = -w; q < w; q += 9) { ctx.beginPath(); ctx.moveTo(q + r() * 3, top + ph + 6); ctx.lineTo(q + ph + r() * 3, top); ctx.stroke(); } ctx.restore();
  } else {
  // gouache: dragged side to side, streaky, not quite reaching the edges
  ctx.save(); ctx.translate(0, top + ph / 2 + 5); ctx.lineCap = "round"; const pw = w - 18, n = Math.ceil(ph / 7);
  for (let i = 0; i < n; i++) { const y = -ph / 2 + 9 + (i / (n - 1)) * (ph - 18); ctx.strokeStyle = mix(c, r() < 0.5 ? "#ffffff" : "#000000", r() * 0.06); ctx.lineWidth = 12; ctx.beginPath(); ctx.moveTo(-pw / 2 + 6 + r() * 5, y + (r() - 0.5) * 3); ctx.lineTo(pw / 2 - 6 - r() * 7, y + (r() - 0.5) * 3); ctx.stroke(); }
  for (let i = 0; i < 26; i++) { const y = (r() - 0.5) * (ph - 14), x0 = (r() - 0.5) * pw * 0.8; ctx.strokeStyle = r() < 0.6 ? "rgba(255,255,255,.13)" : "rgba(0,0,0,.09)"; ctx.lineWidth = 0.5 + r() * 1.3; ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(clamp(x0 + 14 + r() * pw * 0.6, -pw / 2 + 8, pw / 2 - 8), y + (r() - 0.5) * 2); ctx.stroke(); }
  ctx.restore();
  }
  ctx.fillStyle = "#2a2f3c"; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic"; const fs = clamp(w * 0.17, 13, 30);
  ctx.font = `${fs}px "Nanum Pen Script"`; ctx.fillText(it.c ? colourName(c) : "mixes itself", -w / 2 + 10, h / 2 - h * 0.115, w - 18);
  ctx.globalAlpha = 0.62; ctx.font = `${fs * 0.55}px "Atkinson Hyperlegible"`; if (it.c) ctx.fillText(c, -w / 2 + 10, h / 2 - h * 0.035, w - 18); ctx.globalAlpha = 1;
}

// -------------------------------------------------------------------- words
export const VOICES = {
  pen: { name: "Pen", css: '"Nanum Pen Script"', lh: 0.94, style: "" },
  fell: { name: "Old print", css: '"IM Fell DW Pica"', lh: 1.12, style: "italic " },
  poster: { name: "Poster", css: '"Dela Gothic One"', lh: 1.04, style: "" },
  pixel: { name: "Pixel", css: '"Pixelify Sans"', lh: 1.08, style: "600 " },
};
export const fontOf = (it, px = it.size) => { const v = VOICES[it.voice] || VOICES.pen; return `${v.style}${px}px ${v.css}, "Segoe UI", sans-serif`; };
export function wrap(ctx, s, w) {
  const out = [];
  for (const para of String(s).split("\n")) {
    let line = "";
    for (const word of para.split(" ")) { const t = line ? line + " " + word : word; if (line && ctx.measureText(t).width > w) { out.push(line); line = word; } else line = t; }
    out.push(line);
  }
  return out;
}
const probe = canvas(1, 1).getContext("2d");
export function measure(it) { probe.font = fontOf(it); const lh = it.size * (VOICES[it.voice] || VOICES.pen).lh; const L = wrap(probe, it.s || " ", it.w); return { lines: L, lh, h: L.length * lh, tw: Math.max(...L.map((l) => probe.measureText(l).width)) }; }

export function drawText(ctx, it, k, dark) {
  const m = measure(it);
  if (it.scrap) sheet(ctx, it, k, m.tw + it.size * 1.1, m.h + it.size * 0.8, 3.2, "#fbfaf5", 0.55);
  ctx.font = fontOf(it); ctx.fillStyle = it.c || "#27332f"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  if (dark && !it.scrap) { ctx.shadowColor = "rgba(8,12,44,.85)"; ctx.shadowBlur = Math.max(10, it.size * 0.5) * k; } // words stay readable over anything in the sky
  m.lines.forEach((l, i) => ctx.fillText(l, 0, (i + 0.5) * m.lh - m.h / 2));
}

export function drawInk(ctx, it) {
  const P = it.pts; if (!P?.length) return;
  ctx.strokeStyle = ctx.fillStyle = it.c; ctx.lineCap = ctx.lineJoin = "round";
  if (P.length < 3) { ctx.beginPath(); ctx.arc(P[0][0], P[0][1], it.size * 0.6, 0, TAU); ctx.fill(); return; }
  for (let i = 1; i < P.length - 1; i++) { // the line swells a little where the hand slows down
    const [ax, ay] = P[i - 1], [bx, by] = P[i], [cx, cy] = P[i + 1], sp = Math.hypot(cx - ax, cy - ay);
    ctx.lineWidth = it.size * clamp(1.25 - sp / 90, 0.6, 1.25); ctx.beginPath(); ctx.moveTo((ax + bx) / 2, (ay + by) / 2); ctx.quadraticCurveTo(bx, by, (bx + cx) / 2, (by + cy) / 2); ctx.stroke();
  }
}
