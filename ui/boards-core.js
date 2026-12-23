// What a board is and how it is painted: templates, sizes, picture loading, one paint() used for the
// editor, the little previews and exports alike.
import { canvas, rng, SURFACES, drawDesk, drawPic, drawSlot, drawChip, drawText, drawInk, measure, margins, palette } from "./boards-paper.js";
import { drawSky, drawWish, drawNorth, wishHeight, wishWidth, northLayout } from "./boards-sky.js";

export const uid = () => Math.random().toString(36).slice(2, 9);
export const isSky = (b) => b.kind === "star";
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// --------------------------------------------------------------- templates
const slot = (label, x, y, w, h, r, look = "print", hold = "tape", tone = 0) => ({ id: uid(), t: "pic", a: null, label, x, y, w, h, r, look, hold, tone });
export function template(kind) {
  if (kind === "canvas") return { surface: "kozo", items: [] };
  if (kind === "mood") return { surface: "rain", items: [
    slot("The one picture that says it all", -250, 10, 420, 540, -0.022, "print", "tape", 0),
    slot("The light", 178, -170, 360, 236, 0.03, "torn", "none", 1),
    slot("A texture you want to touch", 505, -96, 236, 300, -0.04, "polaroid", "pin", 1),
    slot("Somewhere it could happen", 150, 122, 300, 264, -0.018, "print", "tape", 4),
    slot("A small detail", 412, 196, 196, 196, 0.055, "print", "pin", 0),
    slot("A face or a figure", -620, 60, 250, 336, 0.036, "torn", "tape", 2),
    { id: uid(), t: "text", s: "Name the feeling", voice: "poster", size: 62, w: 640, c: "#1f2d3d", x: -440, y: -338, r: -0.012 },
    { id: uid(), t: "text", s: "What should someone feel when they see this?", voice: "pen", size: 30, w: 230, c: "#2d57c4", scrap: true, x: 545, y: -330, r: 0.04 },
    ...[0, 1, 2, 3, 4].map((i) => ({ id: uid(), t: "chip", auto: i, x: -20 + i * 128, y: 385 + [0, 6, -4, 5, -2][i], w: 112, h: 138, r: [-0.03, 0.02, -0.012, 0.035, -0.02][i] })),
  ] };
  const labels = ["Something you will make", "Work you would be proud of", "A place to wake up in", "Someone to be closer to", "How you want to feel", "Something you will learn"];
  return { items: [{ id: uid(), t: "north", s: "", x: 0, y: 0, size: 46, w: 460 },
    ...labels.map((label, i) => { const a = -Math.PI / 2 + (i + 0.5) * (Math.PI / 3), R = [440, 610, 450, 440, 610, 450][i]; return { id: uid(), t: "wish", a: null, label, s: "", when: null, done: null, x: Math.round(Math.cos(a) * R * 1.12), y: Math.round(Math.sin(a) * R * 0.86) - 20, w: [206, 184, 200, 196, 210, 186][i], r: 0 }; })] };
}

// ------------------------------------------------------------------- sizes
const probe = canvas(1, 1).getContext("2d");
/** The box a piece fills, relative to its (x, y): {x, y, w, h}. */
export function box(it) {
  if (it.t === "pic") { const [s, t, b] = it.a == null ? [4, 4, 4] : margins(it); return { x: -it.w / 2 - s, y: -it.h / 2 - t, w: it.w + s * 2, h: it.h + t + b }; }
  if (it.t === "text") { const m = measure(it), p = it.scrap ? it.size * 0.55 : 6; return { x: -m.tw / 2 - p, y: -m.h / 2 - p * 0.7, w: m.tw + p * 2, h: m.h + p * 1.4 }; }
  if (it.t === "wish") { const R = it.w / 2 + 11; const hw = Math.max(R, wishWidth(probe, it) / 2 + 6); return { x: -hw, y: -R, w: hw * 2, h: R + wishHeight(probe, it) }; }
  if (it.t === "north") { const L = northLayout(probe, it); return { x: -(it.w || 460) / 2, y: -46, w: it.w || 460, h: 46 + L.h + 8 }; }
  if (it.t === "ink") { const xs = it.pts.map((p) => p[0]), ys = it.pts.map((p) => p[1]), p = it.size + 6, x = Math.min(...xs) - p, y = Math.min(...ys) - p; return { x, y, w: Math.max(...xs) + p - x, h: Math.max(...ys) + p - y }; }
  return { x: -it.w / 2, y: -it.h / 2, w: it.w, h: it.h };
}
export function corners(it) { const b = box(it), c = Math.cos(it.r || 0), s = Math.sin(it.r || 0); return [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => [it.x + x * c - y * s, it.y + x * s + y * c]); }
export function bounds(items) {
  if (!items.length) return { x: -480, y: -300, w: 960, h: 600 };
  let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
  for (const it of items) for (const [x, y] of corners(it)) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
  return { x: a, y: b, w: c - a, h: d - b };
}
export function fit(items, W, H, pad = 0.08, max = 1.25, top = 0, bottom = 0) {
  const b = bounds(items), h = H - top - bottom, s = clamp(Math.min((W * (1 - pad * 2)) / b.w, (h * (1 - pad * 2)) / b.h), 0.05, max);
  return { s, x: W / 2 - (b.x + b.w / 2) * s, y: top + h / 2 - (b.y + b.h / 2) * s };
}
export function hit(it, x, y) {
  const dx = x - it.x, dy = y - it.y, c = Math.cos(-(it.r || 0)), s = Math.sin(-(it.r || 0)), lx = dx * c - dy * s, ly = dx * s + dy * c, b = box(it);
  if (lx < b.x || ly < b.y || lx > b.x + b.w || ly > b.y + b.h) return false;
  return it.t !== "ink" || it.pts.some((p) => Math.hypot(p[0] - lx, p[1] - ly) < it.size + 10);
}

// ---------------------------------------------------------------- pictures
/** Thumbnails first, the original once a picture is shown big enough to need it. */
export class Pictures {
  constructor(onload) { this.meta = {}; this.im = new Map(); this.onload = onload; }
  add(meta) { Object.assign(this.meta, meta); }
  load(url) {
    let e = this.im.get(url);
    if (!e) {
      const img = new Image(); e = { img, ok: false, bad: false };
      e.done = new Promise((res) => { img.onload = () => (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(() => { e.ok = true; res(); this.onload?.(); }); img.onerror = () => { e.bad = true; res(); this.onload?.(); }; });
      img.decoding = "async"; img.src = url; this.im.set(url, e);
    }
    return e;
  }
  get(a, px) {
    const m = this.meta[a]; if (!m) return null;
    const t = this.load(m.thumb);
    if (px > 320) { const f = this.load(m.url); if (f.ok) return f.img; }
    return t.ok ? t.img : null;
  }
  thumb(a) { const m = this.meta[a]; return m && this.load(m.thumb).ok ? this.load(m.thumb).img : null; }
  full(ids) { return Promise.all(ids.filter((a) => this.meta[a]).flatMap((a) => [this.load(this.meta[a].thumb).done, this.load(this.meta[a].url).done])); }
  ready(ids) { return Promise.all(ids.filter((a) => this.meta[a]).map((a) => this.load(this.meta[a].thumb).done)); }
}

// ------------------------------------------------------------------- paint
const sprites = new Map();
function raw(ctx, it, k, pics, ink) {
  const im = it.a != null ? pics.get(it.a, it.w * k) : null, missing = it.a != null && !pics.meta[it.a];
  if (it.t === "pic") { if (it.a == null || missing) drawSlot(ctx, missing ? { ...it, label: "This picture was deleted" } : it, ink); else drawPic(ctx, { ...it, color: pics.meta[it.a].color }, im, k); }
  else if (it.t === "chip") drawChip(ctx, it, k);
  else if (it.t === "text") drawText(ctx, it, k);
  else if (it.t === "ink") drawInk(ctx, it);
  else if (it.t === "wish") drawWish(ctx, { ...it, missing }, im);
  else if (it.t === "north") drawNorth(ctx, it);
}
export function drawItem(ctx, it, k, pics, ink, cache) {
  ctx.save(); ctx.translate(it.x, it.y); if (it.r) ctx.rotate(it.r);
  if (!cache || it.t === "ink" || it.t === "north" || (it.t === "text" && !it.scrap)) { raw(ctx, it, k, pics, ink); ctx.restore(); return; }
  // soft shadows are slow to paint, so each finished piece is kept as a bitmap until it changes
  const b = box(it), pad = it.t === "wish" ? it.w * 0.42 : 52, w = b.w + pad * 2, h = b.h + pad * 2;
  const q = Math.min(2 ** (Math.ceil(Math.log2(k) * 2) / 2), 2600 / Math.max(w, h));
  const im = it.a != null ? pics.get(it.a, it.w * k) : null, key = JSON.stringify([it.t, it.a, it.w, it.h, it.r, it.look, it.hold, it.tone, it.label, it.c, it.s, it.voice, it.size, it.when, it.done, it._t, q, im?.src, im?.naturalWidth, ink, it.a != null && !pics.meta[it.a]]);
  let e = sprites.get(it.id);
  if (!e || e.key !== key) {
    const c = canvas(w * q, h * q), x = c.getContext("2d"); x.scale(q, q); x.translate(pad - b.x, pad - b.y); raw(x, it, q, pics, ink);
    e = { key, c }; sprites.delete(it.id); sprites.set(it.id, e);
    if (sprites.size > 400) sprites.delete(sprites.keys().next().value);
  }
  ctx.imageSmoothingQuality = "high"; ctx.drawImage(e.c, b.x - pad, b.y - pad, w, h); ctx.restore();
}
export function forget(id) { sprites.delete(id); }

/** Paint a board into ctx (W x H css pixels, v = {x, y, s, dpr}). */
export function paint(ctx, W, H, board, v, pics, { open = 1, cache = true, land = true, skip = null } = {}) {
  const sky = isSky(board), items = board.doc.items;
  if (sky) drawSky(ctx, W, H, v, items.filter((i) => i.t === "wish"), open, land, cache); else drawDesk(ctx, W, H, v, board.doc.surface);
  const ink = sky ? "#cdd6ff" : (SURFACES[board.doc.surface] || SURFACES.kozo).ink, k = v.s * v.dpr;
  ctx.setTransform(k, 0, 0, k, v.x * v.dpr, v.y * v.dpr);
  const vis = (it) => { const b = box(it), R = Math.hypot(Math.max(-b.x, b.x + b.w), Math.max(-b.y, b.y + b.h)) + 60, x = v.x + it.x * v.s, y = v.y + it.y * v.s, q = R * v.s; return x > -q && y > -q && x < W + q && y < H + q; };
  for (const it of items) if (it.id !== skip && vis(it)) drawItem(ctx, it, k, pics, ink, cache);
  ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
}

// -------------------------------------------------------- colours, arranging
/** Colour chips nobody has fixed by hand follow the pictures on the board. */
export function autoChips(items, pics) {
  const chips = items.filter((i) => i.t === "chip" && i.auto != null); if (!chips.length) return;
  const ims = items.filter((i) => i.t === "pic" && i.a != null).map((i) => pics.thumb(i.a)).filter(Boolean);
  const P = ims.length ? palette(ims, Math.max(5, chips.length)) : [];
  for (const c of chips) c.c = P[c.auto % Math.max(1, P.length)] || null;
}

/** New places for everything that can move: a map of id -> {x, y, w, h, r}. */
export function arrange(board, seed) {
  const r = rng("arr" + seed), out = {}, items = board.doc.items, shuffled = (l) => l.map((v) => [r(), v]).sort((a, b) => a[0] - b[0]).map((q) => q[1]);
  if (isSky(board)) {
    const w = shuffled(items.filter((i) => i.t === "wish")); let n = 0;
    for (let ring = 0; n < w.length; ring++) { const room = 6 + ring * 5, part = w.slice(n, n + room), off = r() * 6.28; n += part.length; part.forEach((it, i) => { const a = off + (i / part.length) * Math.PI * 2, R = 470 + ring * 400 + (i % 2) * 120; out[it.id] = { x: Math.cos(a) * R * 1.15, y: Math.sin(a) * R * 0.88 - 20 }; }); }
    return out;
  }
  const P = shuffled(items.filter((i) => i.t === "pic")); if (!P.length) return out;
  // justified rows with one big picture, then everything nudged as if placed by hand
  const area = P.length * 300 * 300, W = Math.max(700, Math.sqrt(area * 1.75)); let y = 0, row = [], rowW = 0; const rows = [];
  const target = () => 230 + r() * 120; let H = target();
  P.forEach((it, i) => { const asp = it.w / it.h; row.push([it, asp]); rowW += asp * H; if (rowW > W * 0.92 || i === P.length - 1) { rows.push([row, H, rowW]); row = []; rowW = 0; H = target(); } });
  for (const [line, h0, w0] of rows) { const h = line.length * 1 && w0 > W * 0.55 ? (h0 * W) / w0 : h0, tw = line.reduce((a, [, s]) => a + s * h, 0); let x = -Math.min(W, tw) / 2; for (const [it, s] of line) { const w = s * h; out[it.id] = { x: x + w / 2 + (r() - 0.5) * 12, y: y + h / 2 + (r() - 0.5) * 16, w: w - 20, h: (w - 20) / s, r: (r() - 0.5) * 0.085 }; x += w; } y += h + 6; }
  const chips = items.filter((i) => i.t === "chip"), texts = items.filter((i) => i.t === "text"), cy = y / 2;
  let cx = -((chips.length - 1) * 128) / 2; for (const c of chips) { out[c.id] = { x: cx, y: y + 126 + (r() - 0.5) * 12, r: (r() - 0.5) * 0.08 }; cx += 128; }
  let tx = -W / 2; for (const t of texts) { const b = box(t); out[t.id] = { x: tx + b.w / 2, y: -b.h / 2 - 46 }; tx += b.w + 50; }
  for (const k in out) out[k].y -= cy;
  return out;
}
