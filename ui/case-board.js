// Board: index cards pinned to cork, red string for threads. Cards stay where you drag them (saved per
// case). The time scrubber shows the story up to a date: later cards fade out, and so does their string.
//
// Fast with thousands of cards: only the cards on screen exist as elements; the string is drawn on one
// canvas in screen space; zoomed far out (or with very many cards in view) the cards themselves are drawn
// on that canvas as plain rectangles. Pan, zoom and drag repaint at most once per frame.
"use strict";

(() => {
  const CARD_W = 190, CARD_H = 80, DOM_MAX = 140, DOM_MIN_K = 0.5;
  const wrap = $("bdWrap"), cards = $("bdCards"), cv = $("bdStrings"), ctx = cv.getContext("2d");
  const B = { k: 1, ox: 40, oy: 50, pos: new Map(), h: new Map(), key: null, fitted: false, scrub: 1000, playing: 0,
              ev: [], span: [0, 1], until: Infinity, segs: [], hitSegs: [], overview: false, hover: null };
  const STROKE = { hunch: 1.8, plausible: 2.4, supported: 3.4, confirmed: 4.6 };
  const els = new Map();              // id -> mounted card element
  let W = 0, H = 0, col = {}, colKey = "";

  const boardKey = () => CB.caseId ?? 0;
  function loadPositions() {
    B.key = boardKey();
    B.pos = new Map(Object.entries(CB.data.board[String(B.key)] || {}).map(([id, p]) => [Number(id), p]));
  }

  /** New cards, by date so the first view reads in order. A small board: left to right, one row per first
   *  person/thing named. A big one: rows that wrap like text, so it stays roughly as wide as it is tall. */
  function arrange(ev, all) {
    const sorted = [...ev].sort((a, b) => a.t0 - b.t0 || a.id - b.id);
    if (sorted.length <= 30) {
      const rowOf = new Map();
      sorted.forEach((e, i) => {
        if (!all && B.pos.has(e.id)) return;
        const k = e.entities[0] ?? "none";
        if (!rowOf.has(k)) rowOf.set(k, rowOf.size);
        B.pos.set(e.id, [i * (CARD_W + 30), rowOf.get(k) * 170 + (i % 2) * 30]);
      });
      return;
    }
    const cols = Math.ceil(Math.sqrt(sorted.length * 1.4));
    sorted.forEach((e, i) => {
      if (!all && B.pos.has(e.id)) return;
      B.pos.set(e.id, [(i % cols) * (CARD_W + 30), Math.floor(i / cols) * 150 + (i % 2) * 14]);
    });
  }

  let saveT = 0;
  const dirty = new Set();
  function savePositions(ids) {
    ids.forEach((id) => dirty.add(id));
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      const positions = {};
      for (const id of dirty) if (B.pos.has(id)) positions[id] = B.pos.get(id);
      dirty.clear();
      api(`/board/${B.key}`, { method: "PUT", body: { positions } })
        .then(() => { CB.data.board[String(B.key)] = Object.fromEntries(B.pos); }).catch(fail);
    }, 400);
  }

  function colors() {
    const key = (document.documentElement.dataset.theme || "") + matchMedia("(prefers-color-scheme: dark)").matches;
    if (key === colKey) return;
    colKey = key;
    const s = getComputedStyle(document.documentElement), v = (n) => s.getPropertyValue(n).trim();
    col = { ink: v("--ink"), text: v("--text"), red: v("--red"), paper: v("--paper"), muted: v("--muted") };
  }
  function size() {
    const r = wrap.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    if (r.width === W && r.height === H && cv.width === Math.round(W * dpr)) return;
    W = r.width; H = r.height;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // ------------------------------------------------------------------- data in
  /** The data changed (reload, case, filter, highlight, selection): rebuild what is shown, then paint. */
  function render() {
    if (!CB.data || $("v-board").hidden) return;
    if (B.key !== boardKey()) { loadPositions(); B.fitted = false; }
    const ev = shownEvents();
    const fresh = ev.filter((e) => !B.pos.has(e.id));
    if (fresh.length) { arrange(ev, false); savePositions(fresh.map((e) => e.id)); }
    B.ev = ev;
    let a = Infinity, b = -Infinity;
    for (const e of ev) { if (e.t0 < a) a = e.t0; if (e.t1 > b) b = e.t1; }
    B.span = ev.length ? [a, b] : [0, 1];
    B.segs = [];
    const shown = new Set(ev.map((e) => e.id));
    for (const t of shownThreads(ev)) {
      for (let k = 0; k + 1 < t.events.length; k++) {
        const x = t.events[k], y = t.events[k + 1];
        if (shown.has(x) && shown.has(y)) B.segs.push({ t, a: x, b: y });
      }
    }
    for (const el of els.values()) el.remove();       // contents may have changed: remount what is in view
    els.clear();
    if (!ev.length) cards.innerHTML = `<div class="empty" style="position:absolute;left:40px;top:40px;width:360px;background:var(--paper);border:var(--b)">No events to pin. Add one with + Event.</div>`;
    else cards.querySelector(".empty")?.remove();
    setUntil();
    if (!B.fitted && ev.length) { B.fitted = true; fit(); }
    paint();
  }

  function setUntil() {
    const [a, b] = B.span;
    B.until = B.scrub >= 1000 ? Infinity : a + (b - a) * B.scrub / 1000;
    $("bdTimeLbl").textContent = B.until === Infinity ? "all" : `up to ${fmtDay(B.until, "day")}`;
  }

  // --------------------------------------------------------------------- paint
  let raf = 0;
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(); }); };
  const cardH = (id) => B.h.get(id) || CARD_H;
  const classOf = (e) => "card" + (CB.sel.has(e.id) ? " sel" : "") + (e.t0 > B.until ? " future" : "") + (dimmed(e.id) ? " dim" : "");

  function paint() {
    if (!CB.data || $("v-board").hidden) return;
    colors(); size();
    const tr = `translate(${B.ox}px, ${B.oy}px) scale(${B.k})`;
    cards.style.transform = tr;
    // what is in view (in board coordinates, with a margin)
    const x0 = (-B.ox) / B.k - CARD_W - 40, x1 = (W - B.ox) / B.k + 40;
    const y0 = (-B.oy) / B.k - 260, y1 = (H - B.oy) / B.k + 40;
    const vis = [];
    for (const e of B.ev) {
      const p = B.pos.get(e.id);
      if (p && p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1) vis.push(e);
    }
    B.overview = B.k < DOM_MIN_K || vis.length > DOM_MAX;
    wrap.classList.toggle("overview", B.overview);

    // cards as elements: mount the ones in view, drop the rest, keep classes current
    const want = B.overview ? new Set() : new Set(vis.map((e) => e.id));
    for (const [id, el] of els) if (!want.has(id)) { el.remove(); els.delete(id); }
    const added = [];
    if (!B.overview) {
      const frag = document.createDocumentFragment();
      for (const e of vis) {
        let el = els.get(e.id);
        if (!el) {
          el = document.createElement("div");
          el.dataset.id = e.id; el.tabIndex = 0;
          const who = names(e);
          el.innerHTML = `<div class="when">${esc(e.when_text)}</div><div class="t">${esc(e.title)}</div>${who.length ? `<div class="who">${esc(who.join(" · "))}</div>` : ""}`;
          els.set(e.id, el); frag.append(el); added.push(el);
        }
        const p = B.pos.get(e.id);
        if (el._x !== p[0] || el._y !== p[1]) { el.style.left = p[0] + "px"; el.style.top = p[1] + "px"; el._x = p[0]; el._y = p[1]; }
        const c = classOf(e);
        if (el.className !== c) el.className = c;
      }
      if (added.length) {
        cards.append(frag);
        for (const el of added) { const id = Number(el.dataset.id); if (!B.h.has(id)) B.h.set(id, el.offsetHeight); }
      }
    }
    draw(vis);
  }

  const SX = (x) => B.ox + x * B.k, SY = (y) => B.oy + y * B.k;

  function draw(vis) {
    ctx.clearRect(0, 0, W, H);
    const k = B.k;
    // string (under the cards)
    B.hitSegs = [];
    ctx.lineCap = "round"; ctx.strokeStyle = col.red;
    for (const s of B.segs) {
      const A = CB.ev.get(s.a), Bv = CB.ev.get(s.b);
      if (A.t0 > B.until || Bv.t0 > B.until) continue;
      const pa = B.pos.get(s.a), pb = B.pos.get(s.b);
      if (!pa || !pb) continue;
      const x1 = SX(pa[0] + CARD_W / 2), y1 = SY(pa[1]), x2 = SX(pb[0] + CARD_W / 2), y2 = SY(pb[1]);
      const sag = Math.min(90, 14 + Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) * 0.12) * k;
      const cx = (x1 + x2) / 2, cy = Math.max(y1, y2) + sag;
      // skip string entirely off screen
      if (Math.max(x1, x2) < -20 || Math.min(x1, x2) > W + 20 || Math.min(y1, y2) > H + 20 || cy < -20) continue;
      const hot = B.hover === s.t.id;
      ctx.globalAlpha = dimmed(s.a) || dimmed(s.b) ? 0.2 : 1;
      ctx.strokeStyle = hot ? col.text : col.red;
      ctx.lineWidth = Math.max(1, (STROKE[s.t.confidence] || 2) * Math.max(k, 0.5)) + (hot ? 1 : 0);
      ctx.setLineDash(s.t.confidence === "hunch" ? [6 * Math.max(k, 0.5), 6 * Math.max(k, 0.5)] : []);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.quadraticCurveTo(cx, cy, x2, y2); ctx.stroke();
      B.hitSegs.push({ id: s.t.id, x1, y1, cx, cy, x2, y2 });
    }
    ctx.setLineDash([]); ctx.globalAlpha = 1;

    if (!B.overview) return;
    // zoomed out: the cards themselves, as rectangles with a pin (and the date when it is still readable).
    // Batched: one path per look (faded/dimmed/selected), so thousands of cards cost a handful of draw calls.
    const groups = new Map();
    for (const e of vis) {
      const a = e.t0 > B.until ? 0.1 : dimmed(e.id) ? 0.3 : 1, sel = CB.sel.has(e.id), g = a + (sel ? "s" : "");
      if (!groups.has(g)) groups.set(g, { a, sel, list: [] });
      groups.get(g).list.push(e);
    }
    const pin = 6 * Math.max(k, 0.4), lw = Math.max(1, 2 * k), off = 3 * k;
    for (const { a, sel, list } of groups.values()) {
      ctx.globalAlpha = a;
      const rects = list.map((e) => { const p = B.pos.get(e.id); return [SX(p[0]), SY(p[1]), CARD_W * k, cardH(e.id) * k]; });
      ctx.fillStyle = col.ink; ctx.beginPath(); for (const [x, y, w, h] of rects) ctx.rect(x + off, y + off, w, h); ctx.fill();
      ctx.fillStyle = col.paper; ctx.beginPath(); for (const [x, y, w, h] of rects) ctx.rect(x, y, w, h); ctx.fill();
      ctx.lineWidth = lw; ctx.strokeStyle = sel ? col.red : col.ink; ctx.beginPath(); for (const [x, y, w, h] of rects) ctx.rect(x, y, w, h); ctx.stroke();
      ctx.fillStyle = col.red; ctx.beginPath(); for (const [x, y, w] of rects) ctx.rect(x + w / 2 - pin / 2, y - pin / 2, pin, pin); ctx.fill();
    }
    if (k >= 0.24 && vis.length < 900) {
      ctx.font = `700 ${12.5 * k}px 'Courier Prime', monospace`; ctx.textBaseline = "top";
      for (const e of vis) {
        const p = B.pos.get(e.id), x = SX(p[0]), y = SY(p[1]);
        ctx.globalAlpha = e.t0 > B.until ? 0.1 : dimmed(e.id) ? 0.3 : 1;
        ctx.fillStyle = col.red; ctx.fillText(e.when_text.slice(0, 22), x + 10 * k, y + 14 * k);
        ctx.fillStyle = col.text; ctx.fillText(e.title.slice(0, 24), x + 10 * k, y + 32 * k);
      }
    }
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------ hit tests
  function hitThread(mx, my) {
    let best = null, bd = 64;
    for (const s of B.hitSegs) {
      for (let i = 0; i <= 16; i++) {
        const u = i / 16, v = 1 - u;
        const px = v * v * s.x1 + 2 * v * u * s.cx + u * u * s.x2, py = v * v * s.y1 + 2 * v * u * s.cy + u * u * s.y2;
        const d = (px - mx) ** 2 + (py - my) ** 2;
        if (d < bd) { bd = d; best = s.id; }
      }
    }
    return best;
  }
  function hitCard(mx, my) {                         // overview only: the topmost drawn card under the pointer
    const x = (mx - B.ox) / B.k, y = (my - B.oy) / B.k;
    for (let i = B.ev.length - 1; i >= 0; i--) {
      const e = B.ev[i], p = B.pos.get(e.id);
      if (p && e.t0 <= B.until && x >= p[0] && x <= p[0] + CARD_W && y >= p[1] - 6 && y <= p[1] + cardH(e.id)) return e.id;
    }
    return null;
  }

  function fit() {
    const ev = B.ev;
    if (!ev.length) return;
    size();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const e of ev) {
      const [x, y] = B.pos.get(e.id) || [0, 0];
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + CARD_W); y1 = Math.max(y1, y + cardH(e.id));
    }
    B.k = Math.max(0.05, Math.min(1.4, Math.min((W - 60) / (x1 - x0 || 1), (H - 80) / (y1 - y0 || 1))));
    B.ox = (W - (x1 - x0) * B.k) / 2 - x0 * B.k;
    B.oy = 40 - y0 * B.k + Math.max(0, (H - 80 - (y1 - y0) * B.k) / 2);
    schedule();
  }

  // ---------------------------------------------------------------- dragging
  const local = (e) => { const r = wrap.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  let drag = null;
  wrap.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const [mx, my] = local(e), add = e.shiftKey || e.ctrlKey || e.metaKey;
    const card = e.target.closest(".card");
    const id = card ? Number(card.dataset.id) : B.overview ? hitCard(mx, my) : null;
    if (id == null) {
      const th = hitThread(mx, my);
      if (th != null) { openThread(th); return; }
    }
    wrap.setPointerCapture(e.pointerId);
    drag = id != null
      ? { id, el: card, sx: e.clientX, sy: e.clientY, p: [...B.pos.get(id)], moved: false, add }
      : { pan: true, sx: e.clientX, sy: e.clientY, ox: B.ox, oy: B.oy, moved: false, add };
  });
  wrap.addEventListener("pointermove", (e) => {
    if (!drag) {                                     // hover: string under the pointer?
      if (e.target.closest(".card")) { if (B.hover != null) { B.hover = null; schedule(); } return; }
      const [mx, my] = local(e), th = hitThread(mx, my);
      const over = th ?? (B.overview ? hitCard(mx, my) : null);
      wrap.style.cursor = over != null ? "pointer" : "";
      if (th !== B.hover) {
        B.hover = th; schedule();
        const t = th != null ? CB.thr.get(th) : null;
        wrap.title = t ? `${t.kind}: ${t.claim || "(no claim)"}` : "";
      }
      return;
    }
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    if (drag.pan) { B.ox = drag.ox + dx; B.oy = drag.oy + dy; wrap.classList.add("dragging"); schedule(); return; }
    B.pos.set(drag.id, [drag.p[0] + dx / B.k, drag.p[1] + dy / B.k]);
    schedule();
  });
  wrap.addEventListener("pointerup", () => {
    const d = drag; drag = null; wrap.classList.remove("dragging");
    if (!d) return;
    if (d.pan) { if (!d.moved && !d.add && CB.sel.size) { CB.sel.clear(); renderSel(); render(); } return; }
    if (d.moved) savePositions([d.id]);
    else if (d.add) toggleSel(d.id, true);
    else openEvent(d.id);
  });
  wrap.addEventListener("pointerleave", () => { if (B.hover != null && !drag) { B.hover = null; wrap.title = ""; schedule(); } });
  wrap.addEventListener("keydown", (e) => {
    const card = e.target.closest?.(".card");
    if (card && e.key === "Enter") openEvent(Number(card.dataset.id));
  });
  wrap.addEventListener("wheel", (e) => {
    e.preventDefault();
    const [mx, my] = local(e);
    const k = Math.max(0.05, Math.min(2.5, B.k * Math.exp(-e.deltaY * 0.0015)));
    B.ox = mx - (mx - B.ox) * k / B.k; B.oy = my - (my - B.oy) * k / B.k; B.k = k;
    schedule();
  }, { passive: false });
  new ResizeObserver(() => { if (!$("v-board").hidden) schedule(); }).observe(wrap);

  // ------------------------------------------------------------------ scrubber
  $("bdTime").addEventListener("input", (e) => { B.scrub = Number(e.target.value); setUntil(); schedule(); });
  $("bdPlay").onclick = () => {
    if (B.playing) { cancelAnimationFrame(B.playing); B.playing = 0; $("bdPlay").innerHTML = "&#9654;"; return; }
    if (B.scrub >= 1000) B.scrub = 0;
    $("bdPlay").innerHTML = "&#10074;&#10074;";
    let last = performance.now();
    const step = (now) => {
      B.scrub = Math.min(1000, B.scrub + (now - last) / 8);          // ~8 s from first to last event
      last = now; $("bdTime").value = String(B.scrub); setUntil(); paint();
      if (B.scrub < 1000) B.playing = requestAnimationFrame(step);
      else { B.playing = 0; $("bdPlay").innerHTML = "&#9654;"; }
    };
    B.playing = requestAnimationFrame(step);
  };
  $("bdFit").onclick = fit;
  $("bdArrange").onclick = () => {
    arrange(B.ev, true); savePositions(B.ev.map((e) => e.id)); B.fitted = false; render();
  };

  CB.views.board = { render, paint, refit: () => { B.fitted = false; }, state: B };
})();
