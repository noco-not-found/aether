// What a board is and how it is painted: templates, sizes, picture loading, one paint() used for the
// editor, the little previews and exports alike.
import { canvas, rng, SURFACES, drawDesk, drawPic, drawSlot, drawChip, drawText, drawInk, measure, margins, palette } from "./boards-paper.js";
import { drawSky, drawLens, drawDream, drawGlow, drawWake, drawStar, drawSign, drawMoon, signLines, glowOf, SIGN } from "./boards-sky.js";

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
  return { v: 2, sky: "voyage", items: [{ id: uid(), t: "moon", x: -500, y: -232, w: 128, r: 0 }] };
}
/** The first North Star had six labelled wishes and deadlines. Everything put into one is kept, freed. */
export function freeSky(doc) {
  if (doc.v === 2) return doc;
  const out = [], say = (s, x, y, size, w) => out.push({ id: uid(), t: "text", s, voice: "fell", size, w, c: "#eef1ff", x, y, r: 0 });
  for (const i of doc.items || []) {
    if (i.t === "wish") { if (i.a != null) out.push({ id: i.id, t: "pic", a: i.a, look: "lens", hold: "none", x: i.x, y: i.y, w: i.w, h: i.w, r: 0, gold: !!i.done }); if (i.s) say(i.s, i.x, i.y + (i.a != null ? i.w / 2 + 44 : 0), 25, i.w * 1.35); }
    else if (i.t === "north") { if (i.s) say(i.s, i.x, i.y, i.size || 46, i.w || 460); } else out.push(i);
  }
  return { ...doc, v: 2, sky: doc.sky || "voyage", items: [...template("star").items, ...out] };
}

// ------------------------------------------------------------------- sizes
const probe = canvas(1, 1).getContext("2d");
/** The box a piece fills, relative to its (x, y): {x, y, w, h}. */
export function box(it) {
  if (it.t === "pic" && it.look === "lens") { const R = it.w / 2 + 11; return { x: -R, y: -R, w: R * 2, h: R * 2 }; }
  if (it.t === "pic") { const [s, t, b] = it.a == null ? [4, 4, 4] : margins(it); return { x: -it.w / 2 - s, y: -it.h / 2 - t, w: it.w + s * 2, h: it.h + t + b }; }
  if (it.t === "text") { const m = measure(it), p = it.scrap ? it.size * 0.55 : 6; return { x: -m.tw / 2 - p, y: -m.h / 2 - p * 0.7, w: m.tw + p * 2, h: m.h + p * 1.4 }; }
  if (it.t === "moon") return { x: -it.w / 2, y: -it.w / 2, w: it.w, h: it.w };
  if (it.t === "star") return { x: -17, y: -17, w: 34, h: 34 };
  if (it.t === "sign") { const L = signLines(probe, it), w = Math.max(40, ...L.map((l) => probe.measureText(l).width + 10)); return { x: -w / 2, y: -20, w, h: L.length ? 40 + L.length * SIGN * 1.1 : 40 }; }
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
export function fit(items, W, H, pad = 0.08, max = 1.25, top = 0, bottom = 0, least = null) {
  let b = bounds(items); if (least) { const x = Math.min(b.x, -least[0]), y = Math.min(b.y, -least[1]); b = { x, y, w: Math.max(b.x + b.w, least[0]) - x, h: Math.max(b.y + b.h, least[1]) - y }; }
  const h = H - top - bottom, s = clamp(Math.min((W * (1 - pad * 2)) / b.w, (h * (1 - pad * 2)) / b.h), 0.05, max);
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
const sprites = new Map(), SKYINK = "#cdd6ff";
function raw(ctx, it, k, pics, ink) {
  const im = it.a != null ? pics.get(it.a, it.w * k) : null, missing = it.a != null && !pics.meta[it.a];
  if (it.t === "pic") { if (it.a == null || missing) drawSlot(ctx, missing ? { ...it, label: "This picture was deleted" } : it, ink); else { const p = { ...it, color: pics.meta[it.a].color }; if (it.look === "lens") drawLens(ctx, p, im); else if (it.look === "dream") drawDream(ctx, p, im, k); else drawPic(ctx, p, im, k); } }
  else if (it.t === "chip") drawChip(ctx, it, k);
  else if (it.t === "text") drawText(ctx, it, k, ink === SKYINK);
  else if (it.t === "ink") drawInk(ctx, it);
  else if (it.t === "moon") drawMoon(ctx, it);
  else if (it.t === "star") drawStar(ctx, it);
  else if (it.t === "sign") drawSign(ctx, it);
}
export function drawItem(ctx, it, k, pics, ink, cache) {
  ctx.save(); ctx.translate(it.x, it.y); if (it.r) ctx.rotate(it.r);
  if (it._k != null) { ctx.scale(it._k, it._k); ctx.globalAlpha = it._a ?? 1; }          // on its way to being a star, or back
  const g = it.t === "star" || it.t === "moon" ? 0 : Math.max(glowOf(it), it.gold ? 0.5 * (it._t ?? 1) : 0); if (g > 0.02) drawGlow(ctx, box(it), g, it.gold);
  if (!cache || it.t === "ink" || it.t === "star" || (it.t === "text" && !it.scrap && ink !== SKYINK)) { raw(ctx, it, k, pics, ink); ctx.restore(); return; }
  // soft shadows are slow to paint, so each finished piece is kept as a bitmap until it changes
  const b = box(it), pad = it.t === "moon" ? it.w * 0.56 : it.t === "sign" ? 120 : it.look === "lens" ? it.w * 0.2 : 52, w = b.w + pad * 2, h = b.h + pad * 2;
  const q = Math.min(2 ** (Math.ceil(Math.log2(k) * 2) / 2), 2600 / Math.max(w, h));
  const im = it.a != null ? pics.get(it.a, it.w * k) : null, key = JSON.stringify([it.t, it.a, it.w, it.h, it.r, it.look, it.hold, it.tone, it.label, it.c, it.s, it.voice, it.size, it.gold, it.t === "moon" && Math.floor(Date.now() / 36e5), q, im?.src, im?.naturalWidth, ink, it.a != null && !pics.meta[it.a]]);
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
export function paint(ctx, W, H, board, v, pics, { open = 1, cache = true, land = true, skip = null, space = null } = {}) {
  const sky = isSky(board), items = board.doc.items;
  const trails = sky && board.doc.sky === "trails";
  if (trails) drawSky(ctx, W, H, v, items.filter((i) => i.gold), open, land, cache);
  else if (!sky) drawDesk(ctx, W, H, v, board.doc.surface);
  else { // the journey plays behind the canvas; previews and exports get its still
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W * v.dpr, H * v.dpr);
    if (space) { const z = Math.max((W * v.dpr) / space.width, (H * v.dpr) / space.height), w = space.width * z, h = space.height * z; ctx.imageSmoothingQuality = "high"; ctx.drawImage(space, (W * v.dpr - w) / 2, (H * v.dpr - h) / 2, w, h); }
  }
  const ink = sky ? SKYINK : (SURFACES[board.doc.surface] || SURFACES.kozo).ink, k = v.s * v.dpr;
  ctx.setTransform(k, 0, 0, k, v.x * v.dpr, v.y * v.dpr);
  const vis = (it) => { const b = box(it), R = Math.hypot(Math.max(-b.x, b.x + b.w), Math.max(-b.y, b.y + b.h)) + 60, x = v.x + it.x * v.s, y = v.y + it.y * v.s, q = R * v.s; return x > -q && y > -q && x < W + q && y < H + q; };
  if (sky && !trails) for (const it of items) if (it.gold) drawWake(ctx, it, box(it));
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
    // a loose spiral with everything overlapping a little: a wall of dreams, not a grid
    const w = shuffled(items.filter((i) => i.t === "pic")), u = Math.sqrt(w.reduce((a, i) => a + i.w * (i.look === "lens" ? i.w : i.h), 0) / Math.max(1, w.length)) || 200, off = r() * 6.28;
    w.forEach((it, i) => { const a = off + i * 2.39996, R = u * 0.62 * Math.sqrt(i + (w.length > 1 ? 0.35 : 0)); out[it.id] = { x: Math.cos(a) * R * 1.45, y: Math.sin(a) * R * 0.92, r: it.look === "lens" ? 0 : (r() - 0.5) * 0.16 }; });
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
