// Boards: the page with all of them, and the room where one is made.
import { canvas, rng, SURFACES, drawDesk, LOOKS, HOLDS, VOICES, fontOf, measure, colourName } from "./boards-paper.js";
import { drawSky, hush, SKYLOOKS, glowOf, moonNow, saidDate } from "./boards-sky.js";
import { uid, isSky, template, freeSky, box, corners, bounds, fit, hit, Pictures, paint, autoChips, arrange, forget } from "./boards-core.js";

const $ = (id) => document.getElementById(id);
const TOKEN = document.querySelector('meta[name="aether-token"]').content;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
async function api(path, { method = "GET", body, keepalive } = {}) {
  const headers = { "X-Aether-Token": TOKEN, "X-Aether-Client": "ui" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch("/api" + path, { method, headers, keepalive, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw Object.assign(new Error(`${method} ${path} -> ${r.status}`), { status: r.status });
  return r.json();
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
let toastT; const toast = (s) => { $("toast").textContent = s; $("toast").hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { $("toast").hidden = true; }, 4200); };
const fonts = Promise.all(['40px "Nanum Pen Script"', '40px "Dela Gothic One"', '40px "IM Fell DW Pica"', 'italic 40px "IM Fell DW Pica"', '600 40px "Pixelify Sans"', '14px "Atkinson Hyperlegible"'].map((f) => document.fonts.load(f))).catch(() => {});
setInterval(() => { if (document.visibilityState === "visible") api("/presence", { method: "POST" }).catch(() => {}); }, 30000);
const PAPERS = { print: "Print", polaroid: "Polaroid", torn: "Torn", bare: "No border" }, GRIP = { tape: "Tape", pin: "Pin", none: "Loose" };
const still = () => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = $("space").dataset.still; });
const firstName = (k) => ({ canvas: "Untitled board", mood: "New moodboard", star: "My North Star" })[k];

const m = location.pathname.match(/^\/boards\/(\d+)/);
if (m) openRoom(Number(m[1])); else openShelf();

// ================================================================ all boards
async function openShelf() {
  $("shelf").hidden = false;
  let boards = [], assets = {}, saves = [];
  try {
    const [b, s] = await Promise.all([api("/boards"), api("/items?limit=24")]); boards = b.boards.map((q) => (isSky(q) ? { ...q, doc: freeSky(q.doc) } : q)); assets = b.assets; saves = s.items.filter((i) => i.thumb);
  } catch { toast("Couldn't load your boards. Is Aether running?"); }
  await fonts;
  const pics = new Pictures(() => again()); pics.add(assets);
  // the example moodboard and sky are made from your own latest saves
  saves.forEach((s) => { pics.meta["s" + s.id] = { thumb: s.thumb, url: s.thumb, w: s.w, h: s.h, color: s.color }; });
  const demo = (kind) => {
    const doc = template(kind); let n = 0; for (const it of doc.items) if (it.t === "pic" && saves[n]) it.a = "s" + saves[n++].id;
    if (kind === "star") doc.items = [{ id: "m", t: "moon", x: -190, y: -200, w: 120, r: 0 }, ...[[-90, 60, 300, 0.05, "dream"], [170, -70, 230, -0.04, "dream"], [130, 190, 170, 0, "lens"]].flatMap(([x, y, w, t, look], k) => (saves[k] ? [{ id: "d" + k, t: "pic", a: "s" + saves[k].id, look, hold: "none", x, y, w, h: look === "lens" ? w : (w * saves[k].h) / saves[k].w, r: t }] : []))];
    return { kind, name: "", doc };
  };
  let space = null;
  const jobs = [];
  const card = (row, b, isNew, tilt) => {
    const el = document.createElement("div"), sky = isSky(b), W = sky ? 236 : isNew ? 316 : 300, H = sky ? 236 : isNew ? 226 : 214;
    el.className = "board"; el.style.setProperty("--tilt", tilt + "deg");
    const c = canvas(W * 2, H * 2); c.style.width = W + "px"; c.style.height = H + "px"; c.setAttribute("aria-hidden", "true");
    const go = document.createElement(isNew ? "button" : "a");
    const nm = document.createElement("span"); nm.className = "nm"; nm.textContent = isNew ? { canvas: "Blank canvas", mood: "Moodboard", star: "Open a new sky" }[b.kind] : b.name || firstName(b.kind);
    const wh = document.createElement("span"); wh.className = "what"; wh.textContent = isNew ? { canvas: "Empty paper. Anything goes anywhere.", mood: "Spots to fill in, and colors that mix themselves.", star: "Nothing in it but tonight's moon." }[b.kind] : told(b);
    go.append(c, nm, wh); el.append(go);
    if (isNew) go.onclick = async () => { go.disabled = true; try { const n = await api("/boards", { method: "POST", body: { kind: b.kind, name: firstName(b.kind), doc: template(b.kind) } }); location.href = "/boards/" + n.id; } catch { go.disabled = false; toast("Couldn't make the board. Try again."); } };
    else {
      go.href = "/boards/" + b.id;
      const d = document.createElement("button"); d.className = "del"; d.textContent = "Delete"; d.setAttribute("aria-label", "Delete " + nm.textContent);
      d.onclick = async () => { if (!confirm(`Delete “${nm.textContent}”? Your saves stay in the library. This can't be undone.`)) return; try { await api("/boards/" + b.id, { method: "DELETE" }); el.remove(); } catch { toast("Couldn't delete it. Try again."); } };
      el.append(d);
    }
    row.append(el); jobs.push(() => (sky ? lens(c, b, pics, space) : print(c, b, pics)));
  };
  const day = boards.filter((b) => !isSky(b)), night = boards.filter(isSky), tilt = (i) => [-1.6, 1.2, -0.7, 1.8, -1.2][i % 5];
  card($("paperRow"), { kind: "canvas", doc: template("canvas") }, true, -1.4); card($("paperRow"), demo("mood"), true, 1.1);
  day.forEach((b, i) => card($("paperRow"), b, false, tilt(i)));
  night.forEach((b) => card($("nightRow"), b, false, 0)); card($("nightRow"), demo("star"), true, 0);
  let q = 0; const again = () => { cancelAnimationFrame(q); q = requestAnimationFrame(() => jobs.forEach((j) => j())); };
  const ground = () => { groundPaper(document.querySelector(".paper .ground")); groundNight(document.querySelector(".night .ground"), space); };
  again(); ground(); still().then((i) => { space = i; again(); ground(); }); let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(ground, 120); });
}
function told(b) {
  const it = b.doc.items || [];
  const n = it.filter((i) => i.t === "pic" && i.a != null).length; if (n) return `${n} ${n === 1 ? "picture" : "pictures"}`;
  return isSky(b) ? "A quiet sky" : "Empty";
}
function inside(b, W, H, pics, pad, space = null, dpr = 2) { const c = canvas(W * dpr, H * dpr), x = c.getContext("2d"); autoChips(b.doc.items, pics); paint(x, W, H, b, { ...fit(b.doc.items, W, H, pad, 1), dpr }, pics, { cache: false, land: false, space }); return c; }
function print(c, b, pics) { // a board as a print pinned to the paper
  const W = c.width / 2, H = c.height / 2, x = c.getContext("2d"), w = W - 34, h = H - 34; x.setTransform(2, 0, 0, 2, 0, 0); x.clearRect(0, 0, W, H);
  for (const [bl, o, a] of [[18, 9, 0.28], [3, 1.5, 0.36]]) { x.save(); x.shadowColor = `rgba(28,34,52,${a})`; x.shadowBlur = bl * 2; x.shadowOffsetX = -o; x.shadowOffsetY = o * 1.6; x.fillStyle = "#fbfcfa"; x.fillRect(16, 12, w, h); x.restore(); }
  x.drawImage(inside(b, w - 16, h - 16, pics, 0.05), 24, 20, w - 16, h - 16);
}
function lens(c, b, pics, space) { // a sky through an eyepiece
  const W = c.width / 2, x = c.getContext("2d"), R = W / 2 - 16; x.setTransform(2, 0, 0, 2, 0, 0); x.clearRect(0, 0, W, W); x.save(); x.beginPath(); x.arc(W / 2, W / 2, R, 0, 7); x.clip(); x.drawImage(inside(b, W, W, pics, 0.12, space), 0, 0, W, W); x.restore();
  const gold = b.doc.items.some((i) => i.gold), col = gold ? "#ffd27a" : "#cdd6ff"; x.strokeStyle = col; x.lineWidth = 1.6; x.beginPath(); x.arc(W / 2, W / 2, R, 0, 7); x.stroke();
  for (let i = 0; i < 120; i++) { const t = (i / 120) * 6.2832, l = i % 10 ? 3 : 8; x.lineWidth = i % 10 ? 0.6 : 1.1; x.beginPath(); x.moveTo(W / 2 + Math.cos(t) * R, W / 2 + Math.sin(t) * R); x.lineTo(W / 2 + Math.cos(t) * (R + l), W / 2 + Math.sin(t) * (R + l)); x.stroke(); }
}
function sized(c) { const d = Math.min(devicePixelRatio || 1, 2), W = c.clientWidth, H = c.clientHeight; c.width = W * d; c.height = H * d; const x = c.getContext("2d"); return { x, W, H, d }; }
function groundPaper(c) { // the desk ends in a torn edge, and the night begins behind it
  const { x, W, H, d } = sized(c); drawDesk(x, W, H, { x: 0, y: 0, s: 1, dpr: d }, "rain");
  const r = rng("tear"), P = []; let n = 0; for (let px = -10; px <= W + 10; px += 5) { n = n * 0.93 + (r() - 0.5) * 6; P.push([px, H - 26 + Math.sin(px / 170) * 6 + n + (r() - 0.5) * 2.4]); }
  const cut = (dy, jit) => { const q = rng("j" + jit); x.beginPath(); x.moveTo(-10, H + 80); P.forEach(([a, b]) => x.lineTo(a, b + dy + (q() - 0.5) * jit)); x.lineTo(W + 10, H + 80); x.closePath(); };
  x.setTransform(d, 0, 0, d, 0, 0); cut(-13, 7); x.fillStyle = "#f7faf9"; x.fill(); cut(0, 0); x.globalCompositeOperation = "destination-out"; x.fill(); x.globalCompositeOperation = "destination-over"; x.shadowColor = "#050a2caa"; x.shadowBlur = 22 * d; x.shadowOffsetY = 8 * d; x.fillStyle = "#f7faf9"; x.beginPath(); x.moveTo(-40, H - 60); P.forEach(([a, b]) => x.lineTo(a, b - 1)); x.lineTo(W + 40, H - 60); x.closePath(); x.fill(); x.globalCompositeOperation = "source-over"; x.shadowColor = "transparent";
}
function groundNight(c, im) { const { x, W, H, d } = sized(c); x.setTransform(d, 0, 0, d, 0, 0); x.fillStyle = "#0b1140"; x.fillRect(0, 0, W, H); if (im) { const s = Math.max(W / im.width, H / im.height), w = im.width * s, h = im.height * s; x.imageSmoothingQuality = "high"; x.drawImage(im, (W - w) / 2, (H - h) / 2, w, h); } hush(x, W * 0.17, 290, Math.max(420, W * 0.44), 300, 0.92); }

// ================================================================= one board
async function openRoom(id) {
  $("room").hidden = false;
  let board, pics;
  try { board = await api("/boards/" + id); } catch (e) { toast(e.status === 404 ? "This board was deleted." : "Couldn't open the board. Is Aether running?"); setTimeout(() => { location.href = "/boards"; }, 1800); return; }
  const sky = isSky(board), stage = $("stage"), ctx = stage.getContext("2d");
  if (sky) board.doc = freeSky(board.doc);
  document.body.dataset.world = sky ? "sky" : "paper"; document.title = `${board.name || firstName(board.kind)} · Aether`;
  board.doc.items ||= []; pics = new Pictures(() => { chipsDirty = true; draw(); }); pics.add(board.assets); await fonts;
  const doc = board.doc, V = { x: 0, y: 0, s: 1, dpr: 1 }; let W = 0, H = 0, sel = new Set(), open = 1, chipsDirty = true, editing = null, pen = null, target = null, box2 = null;
  const items = () => doc.items, get = (i) => items().find((x) => x.id === i), only = () => (sel.size === 1 ? get([...sel][0]) : null);
  const ink = () => (sky ? "#eef1ff" : SURFACES[doc.surface]?.ink || "#27332f");

  // ------------------------------------------------------------- drawing
  let frame = 0;
  function draw() { if (!frame) frame = requestAnimationFrame(() => { frame = 0; now(); }); }
  function now() {
    if (chipsDirty) { chipsDirty = false; autoChips(items(), pics); }
    paint(ctx, W, H, board, V, pics, { open, skip: editing });
    ctx.save(); const on = sky ? "#ffd27a" : "#2d57c4"; ctx.strokeStyle = on; ctx.lineWidth = 1.5;
    for (const i of sel) { const it = get(i); if (!it || editing === i) continue; const P = corners(it).map(([x, y]) => [V.x + x * V.s, V.y + y * V.s]); ctx.beginPath(); P.forEach(([x, y], n) => (n ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke(); }
    const it = only(); if (it && !editing) for (const [x, y, k] of knobs(it)) { ctx.fillStyle = k === "turn" ? on : "#fff"; ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill(); ctx.stroke(); }
    if (box2) { ctx.fillStyle = on + "22"; ctx.fillRect(box2.x, box2.y, box2.w, box2.h); ctx.strokeRect(box2.x, box2.y, box2.w, box2.h); }
    ctx.restore(); placeTools(); sparks(); $("hint").hidden = sky || items().length > 0 || !!pen || !$("drawer").hidden;
  }
  function knobs(it) { // four corners to resize, one above to turn
    const P = corners(it).map(([x, y]) => [V.x + x * V.s, V.y + y * V.s]), out = ["ink", "star", "sign"].includes(it.t) ? [] : P.map(([x, y]) => [x, y, "size"]);
    if (it.t !== "star" && it.t !== "moon") { const mx = (P[2][0] + P[3][0]) / 2, my = (P[2][1] + P[3][1]) / 2, a = (it.r || 0) + Math.PI / 2; out.push([mx + Math.cos(a) * 24, my + Math.sin(a) * 24, "turn"]); }
    return out;
  }
  function resize() { const ow = W, oh = H; W = innerWidth; H = innerHeight; V.dpr = Math.min(devicePixelRatio || 1, 2); stage.width = W * V.dpr; stage.height = H * V.dpr; if (ow) { V.x += (W - ow) / 2; V.y += (H - oh) / 2; } draw(); }
  const fitted = () => fit(items(), W, H, 0.04, 1.2, 64, sky ? 96 : 74, sky ? [600, 330] : null);
  const world = (x, y) => [(x - V.x) / V.s, (y - V.y) / V.s];
  function zoom(f, x = W / 2, y = H / 2) { const s = clamp(V.s * f, 0.08, 5), k = s / V.s; V.x = x - (x - V.x) * k; V.y = y - (y - V.y) * k; V.s = s; draw(); }
  function glide(to) { const a = { ...V }; tween(420, (t) => { V.s = a.s * (to.s / a.s) ** t; V.x = a.x + (to.x - a.x) * t; V.y = a.y + (to.y - a.y) * t; }); }
  function tween(ms, f, done, ease = (t) => 1 - (1 - t) ** 3) {
    if (calm) { f(1); draw(); done?.(); return; }
    const t0 = performance.now(); const go = (n) => { const t = clamp((n - t0) / ms, 0, 1); f(ease(t)); draw(); if (t < 1) requestAnimationFrame(go); else done?.(); }; requestAnimationFrame(go);
  }

  // ----------------------------------------------------- saving and undoing
  const snap = () => JSON.stringify({ ...doc, items: items().map((i) => Object.fromEntries(Object.entries(i).filter(([k]) => k[0] !== "_"))) });
  let past = [snap()], at = 0, timer = 0, dirty = false, busy = false, stale = false;
  function commit(quiet) { const s = snap(); if (s === past[at]) return; past = past.slice(Math.max(0, at - 80), at + 1); past.push(s); at = past.length - 1; if (!quiet) chipsDirty = true; touch(); draw(); syncUndo(); }
  function syncUndo() { $("undo").disabled = at === 0; $("redo").disabled = at === past.length - 1; }
  function travel(d) { if (at + d < 0 || at + d >= past.length) return; endWords(); at += d; const s = JSON.parse(past[at]); doc.items = s.items; doc.surface = s.surface; doc.sky = s.sky; sel = new Set([...sel].filter(get)); chipsDirty = true; touch(); syncUndo(); syncPapers(); syncSpace(); showTools(); draw(); }
  function touch() { dirty = true; $("saved").textContent = "Saving"; clearTimeout(timer); timer = setTimeout(save, 700); }
  async function save(leaving) {
    if (!dirty || stale || (busy && !leaving)) return; clearTimeout(timer); busy = true; dirty = false;
    const body = { name: $("name").value.trim(), doc: { ...JSON.parse(snap()) }, rev: board.rev };
    try { board.rev = (await api("/boards/" + id, { method: "PATCH", body, keepalive: !!leaving && JSON.stringify(body).length < 60000 })).rev; $("saved").textContent = dirty ? "Saving" : "Saved"; }
    catch (e) { dirty = true; if (e.status === 409) { stale = true; $("saved").textContent = "Not saved"; toast("This board was changed in another window. Reload to get that version."); } else { $("saved").textContent = "Not saved, trying again"; timer = setTimeout(save, 4000); } }
    busy = false; if (dirty && !stale) { clearTimeout(timer); timer = setTimeout(save, 700); }
  }
  addEventListener("pagehide", () => { endWords(); save(true); }); document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });

  // ------------------------------------------------------------- selecting
  function select(ids) { sel = new Set(ids); showTools(); draw(); const it = only(); if (it) $("live").textContent = `Selected ${{ pic: "picture", text: "words", chip: "color", ink: "drawing", moon: "moon", star: "star", sign: "sign" }[it.t]}`; }
  const at2 = (x, y) => { const [a, b] = world(x, y); for (let i = items().length - 1; i >= 0; i--) if (hit(items()[i], a, b)) return items()[i]; return null; };
  const remove = () => { const gone = [...sel].filter(get); if (!gone.length) return; doc.items = items().filter((i) => !gone.includes(i.id)); gone.forEach(forget); select([]); commit(); };
  const copy = () => { const add = [...sel].map(get).filter(Boolean).map((i) => ({ ...structuredClone(i), id: uid(), x: i.x + 28, y: i.y + 28 })); if (!add.length) return; doc.items.push(...add); select(add.map((i) => i.id)); commit(); };
  function layer(front) { const S = items().filter((i) => sel.has(i.id)), R = items().filter((i) => !sel.has(i.id)); doc.items = front ? [...R, ...S] : [...S, ...R]; commit(true); }

  // ---------------------------------------------- the strip above a selection
  const DOTS = (paper) => sky && !paper ? ["#eef1ff", "#ffd27a", "#ffb3a1", "#a9c4ff", "#c9b8ff"] : ["#22262f", "#fbfcfa", "#d8412f", "#2d57c4", "#e9b01f", "#2f8f6a", "#dd6f8e"];
  const dots = (cur, act, paper) => `<span class="dots">${DOTS(paper).map((c) => `<button class="dot" data-${act}="${c}" style="--c:${c}" aria-pressed="${c === cur}" aria-label="${colourName(c)}"></button>`).join("")}<label class="dot any" title="Any color"><input type="color" data-any="${act}" value="${cur && /^#/.test(cur) ? cur : "#888888"}" aria-label="Any color"></label></span>`;
  function showTools() {
    const T = $("tools"), it = only(); if (!sel.size || pen) { T.hidden = true; return; }
    let h = ""; const away = sky ? `<button data-do="gold" aria-pressed="${!!it?.gold}">Gold</button><button data-do="letgo" title="It becomes a star. Click the star to open it again">Let go</button>` : "", opts = (o, v) => Object.entries(o).map(([k, n]) => `<option value="${k}"${k === v ? " selected" : ""}>${n}</option>`).join("");
    if (!it) h = `<button data-do="copy">Duplicate</button><button data-do="front">To front</button><button data-do="back">To back</button><button data-do="del">Delete</button>`;
    else if (it.t === "pic") h = `<button data-do="pick">${it.a == null ? "Choose picture" : "Change"}</button>${it.a == null ? "" : `${sky ? `<select data-set="look" aria-label="Look">${opts(SKYLOOKS, it.look)}</select>` : `<button data-do="look" title="Change the paper">${PAPERS[it.look]}</button>`}${sky && !PAPERS[it.look] ? "" : `<button data-do="hold" title="Change what holds it">${GRIP[it.hold]}</button>${sky && it.hold === "none" ? "" : `<button data-do="tone" title="Next tape or pin">Next style</button>`}`}<button data-do="similar">More like this</button><button data-do="colours">Pull colors</button>${away}`}<button data-do="front">To front</button><button data-do="back">To back</button><button data-do="del">Delete</button>`;
    else if (it.t === "text") h = `<button data-do="words">Edit</button><button data-do="voice">${VOICES[it.voice].name}</button><button data-do="less" aria-label="Smaller">A−</button><button data-do="more" aria-label="Bigger">A+</button>${dots(it.c, "ink", it.scrap)}<button data-do="scrap" aria-pressed="${!!it.scrap}">${it.scrap ? "No paper" : "On paper"}</button>${away}<button data-do="del">Delete</button>`;
    else if (it.t === "chip") h = `${dots(it.c, "ink")}${it.auto == null ? `<button data-do="auto">Follow pictures</button>` : ""}<button data-do="hex">Copy ${esc(it.c || "color")}</button>${away}<button data-do="del">Delete</button>`;
    else if (it.t === "ink") h = `${dots(it.c, "ink")}${away}<button data-do="back">To back</button><button data-do="del">Delete</button>`;
    else if (it.t === "sign") h = `<span class="say">${it.at ? "Seen " + saidDate(it.at) : "A sign"}</span><button data-do="words">${it.s ? "Edit" : "Write"}</button>${away}<button data-do="del">Delete</button>`;
    else if (it.t === "star") h = `<span class="say">Let go ${it.at ? saidDate(it.at) : ""}</span><button data-do="open">Open</button><button data-do="del">Delete</button>`;
    else if (it.t === "moon") { const n = moonNow(); h = `<span class="say">${n.name}, ${Math.round(n.lit * 100)}% lit</span><button data-do="del">Delete</button>`; }
    T.innerHTML = h; T.hidden = false; placeTools();
  }
  function placeTools() {
    const T = $("tools"); if (T.hidden) return; T.style.visibility = editing || drag?.moved ? "hidden" : "";
    const P = [...sel].map(get).filter(Boolean).flatMap(corners).map(([x, y]) => [V.x + x * V.s, V.y + y * V.s]); if (!P.length) return;
    const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]), w = T.offsetWidth, h = T.offsetHeight, l = $("drawer").hidden ? 8 : 344; let y = Math.min(...ys) - h - 14; if (y < 60) y = Math.min(Math.max(...ys) + 44, H - h - 70);
    T.style.left = clamp((Math.min(...xs) + Math.max(...xs)) / 2 - w / 2, l, Math.max(l, W - w - 8)) + "px"; T.style.top = clamp(y, 60, H - h - 66) + "px";
  }
  const next = (list, v) => list[(list.indexOf(v) + 1) % list.length];
  const ACT = {
    del: remove, copy, front: () => layer(true), back: () => layer(false),
    pick: (it) => { target = it.id; openDrawer(); }, words: (it) => startWords(it),
    look: (it) => { it.look = next(LOOKS, it.look); }, hold: (it) => { it.hold = next(HOLDS, it.hold); }, tone: (it) => { it.tone = ((it.tone ?? 0) + 1) % 6; if (it.hold === "none") it.hold = "tape"; },
    similar: (it) => { target = null; openDrawer(pics.meta[it.a]); },
    colours: (it) => pull(it), voice: (it) => { it.voice = next(Object.keys(VOICES), it.voice); }, scrap: (it) => { it.scrap = !it.scrap; if (it.scrap && /^#(fb|ee)/.test(it.c)) it.c = "#22262f"; else if (!it.scrap && it.c === "#22262f") it.c = ink(); },
    less: (it) => { it.size = clamp(it.size / 1.18, 10, 400); it.w = it.w / 1.18; }, more: (it) => { it.size = clamp(it.size * 1.18, 10, 400); it.w = it.w * 1.18; },
    auto: (it) => { it.auto = items().filter((i) => i.t === "chip" && i.auto != null).length; }, hex: async (it) => { try { await navigator.clipboard.writeText(it.c); toast(`Copied ${it.c}`); } catch { toast(`${it.c}`); } },
    gold: (it) => { it.gold = !it.gold; delete it._t; if (it.gold) { it._t = 0; tween(2600, (t) => { it._t = t; }, () => { delete it._t; draw(); }, (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)); } },
    letgo: (it) => letGo(it), open: (it) => comeBack(it),
  };
  $("tools").onclick = (e) => { const b = e.target.closest("button"), it = only(); if (!b) return; if (b.dataset.ink) paintInk(b.dataset.ink); else { ACT[b.dataset.do]?.(it); } commit(); showTools(); draw(); };
  $("tools").oninput = (e) => { if (e.target.dataset.any) { paintInk(e.target.value, true); draw(); } };
  $("tools").onchange = (e) => { const it = only(); if (e.target.dataset.set === "look" && it) { const m = pics.meta[it.a]; it.look = e.target.value; if (it.look === "lens") it.h = it.w; else if (m) it.h = (it.w * m.h) / m.w; showTools(); stage.focus(); } commit(); draw(); };
  function paintInk(c) { const it = only(); if (!it) return; it.c = c; if (it.t === "chip") delete it.auto; }
  async function pull(it) { // five chips fanned out under the picture they came from
    const { palette } = await import("./boards-paper.js"), im = pics.thumb(it.a); if (!im) return; const P = palette([im], 5), b = box(it), w = clamp(b.w / 5.4, 54, 120);
    const add = P.map((c, i) => ({ id: uid(), t: "chip", c, x: it.x + (i - 2) * w * 1.06, y: it.y + b.y + b.h + w * 0.86, w, h: w * 1.23, r: (rng(it.id + c)() - 0.5) * 0.09 })); doc.items.push(...add); select(add.map((i) => i.id)); commit();
  }
  // --------------------------------------------- the sky: hold, let go, signs
  const place = (it) => [V.x + it.x * V.s, V.y + it.y * V.s];
  /** It shrinks to a point of light and climbs. What it was stays inside the star. */
  function letGo(it) {
    if (it._k != null) return; const x0 = it.x, y0 = it.y, r = Math.random, [sx, sy] = place(it), [x1, y1] = world(clamp(sx + (r() - 0.5) * 380, 70, W - 70), Math.max(84, Math.min(sy - 60, H * (0.12 + r() * 0.24))));
    const was = { ...it, x: x0, y: y0 }; select([]); $("live").textContent = "Let go";
    tween(2400, (t) => { it._k = Math.max(0.012, (1 - t) ** 2.2); it._a = Math.min(1, (1 - t) * 2.4 + 0.25); it.x = x0 + (x1 - x0) * t * t; it.y = y0 + (y1 - y0) * t ** 1.5; }, () => {
      if (!items().includes(it)) return; doc.items = items().map((i) => (i === it ? { id: uid(), t: "star", x: x1, y: y1, r: 0, at: Date.now(), ...(was.a != null ? { a: was.a } : {}), was } : i)); forget(it.id); commit(true); draw(); }, (t) => t);
  }
  function comeBack(st) {
    const it = { ...st.was }, x1 = it.x, y1 = it.y; for (const k in it) if (k[0] === "_") delete it[k]; it._k = 0.012; doc.items = items().map((i) => (i === st ? it : i)); select([]);
    tween(1100, (t) => { it._k = Math.max(0.012, t); it._a = Math.min(1, t * 2); it.x = st.x + (x1 - st.x) * t; it.y = st.y + (y1 - st.y) * t; }, () => { delete it._k; delete it._a; it.x = x1; it.y = y1; commit(true); draw(); });
  }
  let warm = null, motes = [];
  function hold(it, key) { // press and hold: light gathers, and the piece keeps it for a while
    if (it.t === "star" || it.t === "moon") return; const g0 = glowOf(it), t0 = performance.now(); warm = it; $("tools").hidden = true; $("live").textContent = "Glowing";
    const go = (n) => { if (warm !== it) return; const t = clamp((n - t0) / 2400, 0, 1); it._g = Math.max(g0, 1 - (1 - t) ** 2); if (!calm && t < 1) for (let i = 0; i < 2; i++) motes.push({ it, a: Math.random() * 7, d: 0.6 + Math.random() * 0.9, t: n, k: 900 + Math.random() * 700, z: 0.8 + Math.random() ** 3 * 2.4 }); draw(); if (key && t >= 1) cool(); else requestAnimationFrame(go); };
    requestAnimationFrame(go);
  }
  function cool() { const it = warm; if (!it) return; warm = null; it.glow = +(it._g ?? glowOf(it)).toFixed(3); it.glowAt = Date.now(); delete it._g; commit(true); showTools(); draw(); }
  function sparks() { // motes drifting in toward whatever is being held
    if (!motes.length) return; const n = performance.now(); motes = motes.filter((m) => n - m.t < m.k); ctx.save(); ctx.globalCompositeOperation = "lighter";
    for (const m of motes) { const t = (n - m.t) / m.k, b = box(m.it), [x, y] = place(m.it), rx = (b.w * V.s) / 2, ry = (b.h * V.s) / 2, q = 0.35 + (0.75 + m.d) * (1 - t) ** 1.6, a = m.a + t * 0.7; ctx.fillStyle = `rgba(255,214,150,${Math.sin(t * Math.PI) * 0.9})`; ctx.beginPath(); ctx.arc(x + Math.cos(a) * rx * q * 1.25, y + Math.sin(a) * ry * q * 1.25, m.z, 0, 7); ctx.fill(); }
    ctx.restore(); draw();
  }

  // the moving sky is a video the graphics chip plays; it steps aside if it ever costs smoothness
  const space = $("space"); let tired = false, watch = null;
  function syncSpace() {
    if (!sky) return; const how = doc.sky || "voyage", run = how === "voyage" && !calm && !tired; $("room").dataset.sky = how;
    for (const b of $("skies").querySelectorAll("[data-sky]")) b.setAttribute("aria-pressed", String(b.dataset.sky === how)); $("moonBack").hidden = items().some((i) => i.t === "moon");
    if (!run) { space.pause(); return; }
    if (!space.src) space.src = space.dataset.src; if (!document.hidden) space.play().catch(() => {});
  }
  function rested() { // every few seconds: did the video keep up?
    if (space.paused || document.hidden) { watch = null; return; } const q = space.getVideoPlaybackQuality?.(); if (!q) return;
    if (watch) { const all = q.totalVideoFrames - watch.all, lost = q.droppedVideoFrames - watch.lost; if (all > 40 && lost / all > 0.25) { if (++watch.bad >= 3) { tired = true; syncSpace(); toast("Holding the sky still so everything stays smooth."); return; } } else watch.bad = 0; }
    watch = { bad: watch?.bad || 0, all: q.totalVideoFrames, lost: q.droppedVideoFrames };
  }
  if (sky) {
    space.poster = space.dataset.still; setInterval(rested, 4000); document.addEventListener("visibilitychange", () => { watch = null; if (document.hidden) space.pause(); else syncSpace(); });
    // controls leave when the hand does
    let quietT; const quiet = () => { if (sel.size || editing || area || pen || drag || $("export").open || $("skies").open || !$("drawer").hidden || document.querySelector(".btn:hover, .btn:focus-visible, #name:focus")) wake(); else $("room").classList.add("quiet"); };
    const wake = () => { $("room").classList.remove("quiet"); clearTimeout(quietT); quietT = setTimeout(quiet, 4000); };
    for (const e of ["pointermove", "pointerdown", "keydown", "focusin"]) addEventListener(e, wake, { passive: true }); wake();
  }

  // ------------------------------------------------------------- pointer
  let drag = null; const touches = new Map();
  stage.onpointerdown = (e) => {
    stage.focus({ preventScroll: true }); endWords(); $("export").open = false; stage.setPointerCapture(e.pointerId); touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size === 2) { const [a, b] = [...touches.values()]; drag = { how: "pinch", d: Math.hypot(a[0] - b[0], a[1] - b[1]) }; return; }
    const x = e.clientX, y = e.clientY, it = only();
    if (pen && e.button === 0) { const [a, b] = world(x, y); const p = { id: uid(), t: "ink", x: a, y: b, r: 0, c: pen.c, size: pen.size / V.s, pts: [[0, 0]] }; doc.items.push(p); drag = { how: "ink", it: p }; draw(); return; }
    if (it && e.button === 0) { const k = knobs(it).find(([a, b]) => Math.hypot(a - x, b - y) < 13); if (k) { const [a, b] = world(x, y); drag = { how: k[2], it, d0: Math.hypot(a - it.x, b - it.y), a0: Math.atan2(b - it.y, b === null ? 0 : a - it.x), was: { ...it } }; return; } }
    const h = e.button === 0 ? at2(x, y) : null;
    if (h) { if (e.shiftKey) { const s = new Set(sel); s.has(h.id) ? s.delete(h.id) : s.add(h.id); select(s); } else if (!sel.has(h.id)) select([h.id]); drag = { how: "move", x, y, hit: h, from: [...sel].map((i) => [get(i), get(i).x, get(i).y]) }; if (sky) { const d = drag; setTimeout(() => { if (drag === d && !d.moved && touches.size === 1) { d.held = true; hold(h); } }, 450); } }
    else if (e.shiftKey && e.button === 0) { drag = { how: "box", x, y }; }
    else { drag = { how: "pan", x, y, vx: V.x, vy: V.y, clear: e.button === 0 }; stage.classList.add("pan"); }
  };
  stage.onpointermove = (e) => {
    const x = e.clientX, y = e.clientY; if (touches.has(e.pointerId)) touches.set(e.pointerId, [x, y]);
    if (!drag) { stage.classList.toggle("move", !pen && !!at2(x, y)); return; }
    const [a, b] = world(x, y), it = drag.it;
    if (drag.how === "pinch") { const [p, q] = [...touches.values()]; if (!q) return; const d = Math.hypot(p[0] - q[0], p[1] - q[1]); zoom(d / drag.d, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2); drag.d = d; return; }
    if (drag.how === "ink") { for (const c of e.getCoalescedEvents?.() || [e]) { const [i, j] = world(c.clientX, c.clientY), P = it.pts, l = P[P.length - 1], n = [+(i - it.x).toFixed(1), +(j - it.y).toFixed(1)]; if (Math.hypot(n[0] - l[0], n[1] - l[1]) > 2 / V.s) P.push(n); } }
    else if (drag.how === "pan") { V.x = drag.vx + x - drag.x; V.y = drag.vy + y - drag.y; if (Math.hypot(x - drag.x, y - drag.y) > 4) drag.panned = true; }
    else if (drag.how === "box") { box2 = { x: Math.min(x, drag.x), y: Math.min(y, drag.y), w: Math.abs(x - drag.x), h: Math.abs(y - drag.y) }; }
    else if (drag.how === "turn") { const r = Math.atan2(b - it.y, a - it.x) - drag.a0 + (drag.was.r || 0); it.r = Math.abs(r) < 0.02 ? 0 : e.shiftKey ? Math.round(r / (Math.PI / 12)) * (Math.PI / 12) : Math.atan2(Math.sin(r), Math.cos(r)); }
    else if (drag.how === "size") { const f = clamp(Math.hypot(a - it.x, b - it.y) / Math.max(1, drag.d0), 0.1, 20), w = drag.was; it.w = Math.max(36, w.w * f); const g = it.w / w.w; if (w.h) it.h = w.h * g; if (w.size) it.size = w.size * g; }
    else if (drag.how === "move" && !drag.held && (drag.moved || Math.hypot(x - drag.x, y - drag.y) > 4)) { drag.moved = true; for (const [i, ox, oy] of drag.from) { i.x = ox + (x - drag.x) / V.s; i.y = oy + (y - drag.y) / V.s; } }
    draw();
  };
  stage.onpointerup = stage.onpointercancel = (e) => {
    touches.delete(e.pointerId); const d = drag; drag = null; stage.classList.remove("pan"); if (!d) return; if (d.held) { cool(); return; }
    if (d.how === "box") { const b = box2; box2 = null; if (b) { const [x0, y0] = world(b.x, b.y), [x1, y1] = world(b.x + b.w, b.y + b.h); select(items().filter((i) => i.x > x0 && i.x < x1 && i.y > y0 && i.y < y1).map((i) => i.id)); } }
    else if (d.how === "pan") { if (d.clear && !d.panned) select([]); }
    else if (d.how === "move" && !d.moved && !e.shiftKey) { select([d.hit.id]); if (d.hit.t === "pic" && d.hit.a == null) { target = d.hit.id; openDrawer(); } }
    if (["move", "size", "turn", "ink"].includes(d.how)) commit(true); draw(); placeTools();
  };
  stage.ondblclick = (e) => { const it = at2(e.clientX, e.clientY); if (pen) return; if (!it) { addWords(e.clientX, e.clientY); return; } if (it.t === "text" || it.t === "sign") startWords(it); else if (it.t === "star") comeBack(it); };
  stage.addEventListener("wheel", (e) => { e.preventDefault(); if (e.ctrlKey || !e.shiftKey) zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0014)), e.clientX, e.clientY); else { V.x -= e.deltaY; draw(); } }, { passive: false });
  addEventListener("keydown", (e) => {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) { if (e.key === "Escape") document.activeElement.blur(); return; }
    const c = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(), step = e.shiftKey ? 20 : 2, mv = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[k];
    if (c && k === "z") { e.preventDefault(); travel(e.shiftKey ? 1 : -1); } else if (c && k === "y") { e.preventDefault(); travel(1); } else if (c && k === "d") { e.preventDefault(); copy(); } else if (c && k === "a") { e.preventDefault(); select(items().map((i) => i.id)); }
    else if (c) return; else if (k === "delete" || k === "backspace") { e.preventDefault(); remove(); }
    else if (k === "escape") { if (pen) setPen(false); else if (sel.size) select([]); else closeDrawer(); }
    else if (mv && sel.size) { e.preventDefault(); for (const i of sel) { const it = get(i); it.x += mv[0] * step; it.y += mv[1] * step; } commit(true); }
    else if (k === "0") glide(fitted()); else if (k === "t") { e.preventDefault(); addWords(); } else if (k === "p") setPen(!pen); else if (k === "g" && sky && only()) hold(only(), true);
    else if (k === "n" || k === "b") { const L = items(); if (L.length) { const i = L.findIndex((q) => sel.has(q.id)); select([L[(i + (k === "n" ? 1 : -1) + L.length) % L.length].id]); } }
    else if (k === "enter" && only()) { const it = only(); if (it.t === "pic") ACT.pick(it); else if (it.t === "star") comeBack(it); else if (it.t === "text" || it.t === "sign") { e.preventDefault(); startWords(it); } }
  });

  // --------------------------------------------------------------- words
  let area = null;
  function startWords(it) {
    endWords(); if (!sel.has(it.id)) select([it.id]); const t = document.createElement("textarea"); t.className = "words"; t.value = it.s || ""; if (it.t === "sign") t.placeholder = "What did you notice?"; t.setAttribute("aria-label", "Words"); area = t; t._it = it; t.maxLength = 2000;
    editing = it.id;
    const lay = () => {
      const s = V.s, text = it.t === "text", fs = text ? it.size : 19, w = (text ? it.w : 216) + 6, lh = text ? VOICES[it.voice].lh : 1.1;
      Object.assign(t.style, { font: text ? fontOf(it, fs * s) : `italic ${fs * s}px "IM Fell DW Pica"`, lineHeight: lh, width: w * s + "px", color: text ? it.c : "#f6e9ff" }); t.style.height = "0"; t.style.height = t.scrollHeight + 2 + "px";
      const h = t.offsetHeight, cy = text ? 0 : 18 * s + h / 2; t.style.left = V.x + it.x * s - (w * s) / 2 + "px"; t.style.top = V.y + it.y * s + cy - h / 2 + "px"; t.style.transform = `rotate(${it.r || 0}rad)`;
      if (text && it.scrap) t.style.background = "#fbfaf5";
    };
    t.oninput = lay; t.onblur = endWords; t.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || it.t !== "text" && !e.shiftKey))) { e.preventDefault(); endWords(); stage.focus(); } };
    $("room").append(t); lay(); t.focus(); t.select(); draw();
  }
  function endWords() { if (!area) return; const t = area, it = t._it; area = null; editing = null; it.s = t.value.trim(); t.remove(); if (it.t === "text" && !it.s) { doc.items = items().filter((i) => i !== it); sel.delete(it.id); } commit(true); showTools(); draw(); }
  const middle = () => world(W / 2 + ($("drawer").hidden ? 0 : 165), H / 2);
  function addWords(x, y) { const [a, b] = x == null ? middle() : world(x, y), it = { id: uid(), t: "text", s: "", voice: sky ? "fell" : "pen", size: Math.round((sky ? 34 : 46) / clamp(V.s, 0.4, 1.4)), w: Math.round(360 / clamp(V.s, 0.4, 1.4)), c: ink(), x: a, y: b, r: 0 }; setPen(false); doc.items.push(it); select([it.id]); startWords(it); }

  // ---------------------------------------------------------- your saves
  let page = 0, more = true, q = "", like = null, loading = 0;
  function openDrawer(from = null) { like = from; $("drawer").hidden = false; $("aPics").setAttribute("aria-expanded", "true"); $("dSearch").hidden = !!like; reload(); draw(); if (!like && matchMedia("(pointer: fine)").matches) $("dSearch").focus(); }
  function closeDrawer() { $("drawer").hidden = true; $("aPics").setAttribute("aria-expanded", "false"); target = null; draw(); }
  function reload() { page = 0; more = true; $("dList").innerHTML = ""; $("dList").scrollTop = 0; loadMore(++loading); }
  async function loadMore(tok = loading) {
    if (!more) return; more = false; const n = 60;
    $("dTitle").textContent = like ? "More like this" : target ? "Choose a picture" : "Your saves"; $("dNote").textContent = like ? "" : target ? "Click one to put it there." : "Click to add, or drag it into place.";
    let L;
    try {
      if (like) L = (await api(`/items/${like.item}/related?limit=40&visual=1`)).items;
      else { const p = new URLSearchParams({ limit: n, offset: page * n }); if (q) { p.set("q", q); p.set("mode", "meaning"); } try { L = (await api("/items?" + p)).items; } catch (e) { if (e.status !== 409) throw e; p.delete("mode"); L = (await api("/items?" + p)).items; } more = L.length === n; }
    } catch (e) { if (tok === loading) $("dNote").textContent = e.status === 409 ? "Finding similar pictures needs the AI models. Download them from the library page." : "Couldn't load your saves. Close this and try again."; return; }
    if (tok !== loading) return; page++;
    const on = new Set(items().filter((i) => i.a != null).map((i) => pics.meta[i.a]?.item)); const f = document.createDocumentFragment();
    for (const s of L) if (s.thumb) { const b = document.createElement("button"); b.className = "pick" + (on.has(s.id) ? " used" : ""); b.style.setProperty("--c", s.color || "#ccc"); b.title = s.title || ""; b.innerHTML = `<img src="${esc(s.thumb)}" width="${s.w}" height="${s.h}" alt="${esc(s.title || "Saved picture")}" loading="lazy" draggable="false">`; grab(b, s); f.append(b); }
    $("dList").append(f); if (!$("dList").children.length) $("dNote").textContent = q ? `Nothing found for “${q}”.` : like ? "Nothing similar yet. Save a few more pictures first." : "Nothing saved yet. Save pictures with the browser extension and they show up here.";
  }
  $("dList").onscroll = (e) => { const l = e.target; if (l.scrollTop + l.clientHeight > l.scrollHeight - 500) loadMore(); };
  let st; $("dSearch").oninput = () => { clearTimeout(st); st = setTimeout(() => { q = $("dSearch").value.trim(); reload(); }, 280); };
  function grab(b, s) { // click adds it; dragging carries it onto the board
    b.onpointerdown = (e) => {
      if (e.button) return; const x0 = e.clientX, y0 = e.clientY; let g = null; const touch = e.pointerType === "touch";
      const mv = (v) => { if (!g && Math.hypot(v.clientX - x0, v.clientY - y0) > 6 && !(touch && Math.abs(v.clientY - y0) > Math.abs(v.clientX - x0))) { g = document.createElement("img"); g.src = s.thumb; g.className = "ghost"; g.alt = ""; document.body.append(g); } if (g) { g.style.left = v.clientX + "px"; g.style.top = v.clientY + "px"; } };
      const up = (v) => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); removeEventListener("pointercancel", up); if (!g) return; g.remove(); b._dragged = true; setTimeout(() => { b._dragged = false; }); const r = $("drawer").getBoundingClientRect(); if (v.type === "pointerup" && !(v.clientX < r.right && v.clientY > r.top)) put(s, v.clientX, v.clientY); };
      addEventListener("pointermove", mv); addEventListener("pointerup", up); addEventListener("pointercancel", up);
    };
    b.onclick = () => { if (!b._dragged) put(s).then(() => b.classList.add("used")); };
  }
  async function put(s, x, y) {
    let full; try { full = await api("/items/" + s.id); } catch { toast("That save is gone."); return; }
    const A = full.assets.filter((a) => a.kind !== "screenshot"), use = A.length ? A : full.assets; if (!use.length) return;
    pics.add(Object.fromEntries(use.map((a) => [a.id, { item: s.id, url: a.url, thumb: a.thumb, w: a.w, h: a.h, color: a.color, title: full.title }])));
    if (use.length > 1 && !use._asked) { const pickd = await slide(use); if (!pickd) return; use.splice(0, use.length, pickd); }
    const a = use[0]; let it = x != null ? at2(x, y) : target && get(target); if (it && !(it.t === "pic" && (x == null || it.a == null))) it = null;
    if (it) { it.a = a.id; if (it.label) delete it.label; const nextSlot = items().find((i) => i.t === "pic" && i.a == null); target = nextSlot && x == null ? nextSlot.id : null; select([it.id]); if (target) $("dNote").textContent = `Next: ${(nextSlot.label || "the empty spot").toLowerCase()}`; }
    else {
      const [cx, cy] = x != null ? world(x, y) : middle(), r = rng(uid()), j = x != null ? 0 : 60 / V.s, k = 1 / clamp(V.s, 0.35, 1.5);
      const asp0 = a.w / a.h, ws = Math.sqrt(98000 * asp0) * k;
      if (sky) it = { id: uid(), t: "pic", a: a.id, look: "dream", hold: "none", tone: Math.floor(r() * 6), x: cx + (r() - 0.5) * j * 6, y: cy + (r() - 0.5) * j * 4, w: ws, h: ws / asp0, r: (r() - 0.5) * 0.1 };
      else { const asp = a.w / a.h, w = Math.sqrt(72000 * asp) * k; it = { id: uid(), t: "pic", a: a.id, x: cx + (r() - 0.5) * j * 2, y: cy + (r() - 0.5) * j * 2, w, h: w / asp, r: (r() - 0.5) * 0.09, look: ["print", "print", "torn", "polaroid"][Math.floor(r() * 4)], hold: r() < 0.62 ? "tape" : "pin", tone: Math.floor(r() * 6) }; }
      doc.items.push(it); select([it.id]);
    }
    commit(); await pics.ready([a.id]); chipsDirty = true; draw();
  }
  async function bring(files, { x, y, pasted } = {}) { // files from this PC: saved in the library, then placed here
    toast(files.length > 1 ? `Adding ${files.length} files` : "Adding the file"); let n = 0;
    const res = await AetherFiles.add(files, { pasted, each: async (r) => { if (!r.id) return; if (x == null) await put({ id: r.id }); else await put({ id: r.id }, x + (n % 4) * 46, y + Math.floor(n / 4) * 60 + (n % 4) * 26); n++; } });
    toast(AetherFiles.told(res)); if (!$("drawer").hidden && !like) reload();
  }
  AetherFiles.listen({ label: "Drop to add to this board", onFiles: bring });
  $("dAdd").onclick = async () => { const f = await AetherFiles.pick(); if (f.length) bring(f); };
  function slide(list) { // a post with several pictures: which one?
    return new Promise((res) => { const old = [...$("dList").childNodes], note = $("dNote").textContent, tok = loading; const back = (v) => { if (tok === loading) { $("dList").replaceChildren(...old); $("dNote").textContent = note; } res(v); };
      if ($("drawer").hidden) return res(list[0]); $("dNote").innerHTML = 'This save has several pictures. Pick one, or <button class="btn" id="dBack">go back</button>'; $("dBack").onclick = () => back(null);
      $("dList").replaceChildren(...list.map((a) => { const b = document.createElement("button"); b.className = "pick"; b.innerHTML = `<img src="${esc(a.thumb)}" width="${a.w}" height="${a.h}" alt="Picture from this save">`; b.onclick = () => back(a); return b; })); $("dList").scrollTop = 0; });
  }

  // ------------------------------------------------------------- controls
  function setPen(on) { pen = on ? pen || { c: sky ? "#ffd27a" : "#d8412f", size: 5 } : null; stage.classList.toggle("pen", !!pen); $("aPen").setAttribute("aria-pressed", String(!!pen)); $("penBox").hidden = !pen; if (pen) { select([]); closeDrawer(); $("penBox").innerHTML = dots(pen.c, "pen").replace(/^<span class="dots">|<\/span>$/g, "") + [3, 6, 14].map((s) => `<button class="btn" data-w="${s}" aria-pressed="${s === pen.size}">${{ 3: "Fine", 6: "Medium", 14: "Bold" }[s]}</button>`).join(""); } draw(); }
  $("penBox").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; if (b.dataset.pen) pen.c = b.dataset.pen; if (b.dataset.w) pen.size = Number(b.dataset.w); setPen(true); }; $("penBox").onchange = (e) => { if (e.target.dataset.any) { pen.c = e.target.value; setPen(true); } };
  $("aPics").onclick = () => { if ($("drawer").hidden) { target = null; setPen(false); openDrawer(); } else closeDrawer(); }; $("dClose").onclick = closeDrawer; $("aPen").onclick = () => setPen(!pen); $("aWords").onclick = () => addWords();
  $("aColour").onclick = () => { const [x, y] = middle(), it = { id: uid(), t: "chip", auto: items().filter((i) => i.t === "chip" && i.auto != null).length, c: null, x, y, w: 112, h: 138, r: -0.03 }; doc.items.push(it); select([it.id]); commit(); now(); showTools(); };
  $("aSign").onclick = () => { const [x, y] = middle(), it = { id: uid(), t: "sign", s: "", at: Date.now(), x: x + (Math.random() - 0.5) * 420 / V.s, y: y - (40 + Math.random() * 160) / V.s, r: 0 }; setPen(false); doc.items.push(it); select([it.id]); startWords(it); };
  $("aSign").hidden = !sky; $("skies").hidden = !sky;
  $("skies").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; $("skies").open = false; if (b.id === "moonBack") { const [x, y] = world(W * 0.2, H * 0.24); doc.items.push({ id: uid(), t: "moon", x, y, w: 128 / V.s, r: 0 }); } else { doc.sky = b.dataset.sky; tired = false; if (doc.sky === "trails") shutter(); } commit(true); syncSpace(); draw(); };
  const shutter = () => { if (calm) return; open = 0; tween(3200, (t) => { open = t; }, null, (t) => 1 - (1 - t) ** 2.4); }; // the star trails draw themselves
  $("undo").onclick = () => travel(-1); $("redo").onclick = () => travel(1); $("zIn").onclick = () => zoom(1.25); $("zOut").onclick = () => zoom(0.8); $("zFit").onclick = () => glide(fitted());
  $("shuffle").onclick = () => { const to = arrange(board, uid()), from = Object.fromEntries(items().map((i) => [i.id, { ...i }])); if (!Object.keys(to).length) { toast("Add a few pictures first."); return; } select([]); const v0 = { ...V }; const end = items().map((i) => ({ ...i, ...to[i.id] })), v1 = fit(end, W, H, 0.04, 1.2, 64, sky ? 96 : 74, sky ? [600, 330] : null); tween(900, (t) => { for (const i of items()) for (const k in to[i.id] || {}) i[k] = (from[i.id][k] || 0) + (to[i.id][k] - (from[i.id][k] || 0)) * t; V.s = v0.s + (v1.s - v0.s) * t; V.x = v0.x + (v1.x - v0.x) * t; V.y = v0.y + (v1.y - v0.y) * t; }, () => commit(true)); };
  function syncPapers() { $("papers").hidden = sky; if (sky) return; $("papers").innerHTML = Object.entries(SURFACES).map(([k, s]) => `<button class="dot" data-s="${k}" style="--c:${s.base}" title="${s.name} paper" aria-label="${s.name} paper" aria-pressed="${k === doc.surface}"></button>`).join(""); document.body.style.setProperty("--desk", SURFACES[doc.surface]?.ink); $("name").style.color = $("saved").style.color = $("hint").style.color = ink(); }
  $("papers").onclick = (e) => { const k = e.target.dataset.s; if (!k) return; const was = ink(); doc.surface = k; const is = ink(); for (const i of items()) if ((i.t === "text" && !i.scrap || i.t === "ink") && i.c === was) i.c = is; syncPapers(); commit(true); };
  $("name").value = board.name; $("name").placeholder = firstName(board.kind); $("name").oninput = () => { document.title = `${$("name").value || firstName(board.kind)} · Aether`; touch(); }; $("name").onkeydown = (e) => { if (e.key === "Enter") stage.focus(); };

  // --------------------------------------------------------------- export
  async function exportAs(wall) {
    $("export").open = false; endWords(); select([]); if (!items().length) { toast("The board is empty."); return; } toast("Making the picture");
    await pics.full(items().map((i) => i.a).filter((a) => a != null)); autoChips(items(), pics); const space = sky && doc.sky !== "trails" ? await still() : null;
    const b = bounds(items()), d = devicePixelRatio || 1; let w, h, v;
    if (wall) { w = Math.round(screen.width * d); h = Math.round(screen.height * d); v = { ...fit(items(), w, h, 0.05, 6, 0, h * 0.04), dpr: 1 }; }
    else { const p = sky ? 190 : 80, s = Math.min(2, 7000 / Math.max(b.w + p * 2, b.h + p * 2)); w = Math.round((b.w + p * 2) * s); h = Math.round((b.h + p * 2) * s); v = { s, x: (p - b.x) * s, y: (p - b.y) * s, dpr: 1 }; }
    const c = canvas(w, h); paint(c.getContext("2d"), w, h, board, v, pics, { cache: false, space });
    c.toBlob((bl) => { if (!bl) { toast("Couldn't make the picture. Try a smaller board."); return; } const a = document.createElement("a"); a.href = URL.createObjectURL(bl); a.download = `${($("name").value || firstName(board.kind)).replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "Board"}${wall ? " wallpaper" : ""}.png`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); toast(`Exported ${w} by ${h} pixels`); }, "image/png");
  }
  $("xAll").onclick = () => exportAs(false); $("xWall").onclick = () => exportAs(true);

  // ---------------------------------------------------------------- begin
  $("hint").textContent = "Open Pictures and drag something here, or double-click anywhere to write";
  addEventListener("resize", resize); resize(); Object.assign(V, fitted(), { dpr: V.dpr }); if (!items().length) Object.assign(V, { s: 1, x: W / 2, y: H / 2 }); syncPapers(); syncUndo();
  syncSpace(); if (doc.sky === "trails") shutter();
  draw(); const add = new URLSearchParams(location.search).get("add"); if (add) { history.replaceState(null, "", "/boards/" + id); target = items().find((i) => i.t === "pic" && i.a == null)?.id || null; put({ id: Number(add) }).then(() => { target = null; }); }
  if (new URLSearchParams(location.search).has("debug")) window.__room = { V, board, draw, select, pics, get };
}
