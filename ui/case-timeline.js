// Timeline: time runs left to right, one lane per person/thing, per case, or a single lane.
// An uncertain date is a bar as long as the uncertainty ("circa" fades at both ends); threads are red
// arcs between the events they join, thicker as the confidence grows.
"use strict";

(() => {
  const LABEL_W = 170, AXIS_H = 36, ROW_H = 32, LANE_GAP = 10;
  const ARROWED = new Set(["preceded", "caused", "funded", "covered up"]);
  const WIDTH = { hunch: 1.5, plausible: 2.2, supported: 3.2, confirmed: 4.5 };
  const cv = $("tl"), wrap = $("tlWrap"), tip = $("tlTip"), ctx = cv.getContext("2d");
  const T = {
    v0: 0, v1: 3650, scrollY: 0, lanes: localStorage.getItem("aether.case.lanes") || "entity", fitted: false,
    occ: [], hits: [], lines: [], contentH: 0, hover: null,
  };
  let W = 0, H = 0, col = {}, colKey = "", laneRects = [], layoutKey = [];
  const widths = new Map(), clips = new Map();   // label widths and clipped labels: the font never changes
  const textW = (s) => { let w = widths.get(s); if (w === undefined) { w = ctx.measureText(s).width; if (widths.size > 20000) widths.clear(); widths.set(s, w); } return w; };

  const X = (t) => LABEL_W + (t - T.v0) / (T.v1 - T.v0) * (W - LABEL_W);
  const tAt = (x) => T.v0 + (x - LABEL_W) / (W - LABEL_W) * (T.v1 - T.v0);

  function colors() {
    const key = (document.documentElement.dataset.theme || "") + matchMedia("(prefers-color-scheme: dark)").matches;
    if (key === colKey) return;
    colKey = key;
    const s = getComputedStyle(document.documentElement), v = (n) => s.getPropertyValue(n).trim();
    col = { ink: v("--ink"), text: v("--text"), muted: v("--muted"), red: v("--red"), paper: v("--paper"), manila: v("--manila"), line: v("--line"), well: v("--well") };
  }

  function size() {
    const r = wrap.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    if (r.width === W && r.height === H && cv.width === Math.round(W * dpr)) return;
    W = r.width; H = r.height;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function fit() {
    const ev = shownEvents();
    if (!ev.length) { const now = Date.now() / DAY_MS; T.v0 = now - 3650; T.v1 = now + 365; return; }
    let a = Infinity, b = -Infinity;
    for (const e of ev) { if (e.t0 < a) a = e.t0; if (e.t1 > b) b = e.t1; }
    const pad = Math.max(15, (b - a) * 0.06);
    T.v0 = a - pad; T.v1 = b + pad; T.scrollY = 0;
  }

  // ------------------------------------------------------------------- lanes
  function lanes(ev) {
    if (T.lanes === "single") return [{ key: "all", label: "All events", items: ev }];
    const map = new Map(), none = [];
    const add = (k, label, e) => { if (!map.has(k)) map.set(k, { key: k, label, items: [] }); map.get(k).items.push(e); };
    for (const e of ev) {
      const keys = T.lanes === "entity" ? e.entities : e.cases;
      if (!keys.length) { none.push(e); continue; }
      for (const k of keys) {
        const label = T.lanes === "entity" ? (CB.ent.get(k)?.name || "?") : (CB.cas.get(k)?.name || "?");
        add(k, label, e);
      }
    }
    const out = [...map.values()].sort((p, q) => p.items[0].t0 - q.items[0].t0);
    if (none.length) out.push({ key: "none", label: T.lanes === "entity" ? "(no one named)" : "(in no case)", items: none });
    return out;
  }

  function layout() {
    ctx.font = "700 12.5px 'Courier Prime', monospace";
    T.occ = [];
    let y = AXIS_H + 8;
    const laneRects = [];
    for (const lane of lanes(shownEvents())) {
      const rows = [];                                    // end x of the last box in each row
      for (const e of lane.items) {
        const x0 = X(e.t0), x1 = X(e.t1), lx = Math.max(x0, LABEL_W + 4);
        const tw = Math.min(260, textW(e.title)) + 16;
        const right = Math.max(x1, lx + tw);
        let r = rows.findIndex((end) => end < Math.min(x0, lx) - 6);
        if (r < 0) { r = rows.length; rows.push(0); }
        rows[r] = right;
        T.occ.push({ e, lane: lane.key, x0, x1, lx, y: y + r * ROW_H, tw });
      }
      const h = Math.max(1, rows.length) * ROW_H;
      laneRects.push({ label: lane.label, n: lane.items.length, y, h });
      y += h + LANE_GAP;
    }
    T.contentH = y;
    T.scrollY = Math.max(0, Math.min(T.scrollY, Math.max(0, y - H + 20)));
    return laneRects;
  }

  // -------------------------------------------------------------------- draw
  function draw() {
    if (!CB.data || $("v-timeline").hidden) return;
    colors(); size();
    if (!T.fitted) { fit(); T.fitted = true; }
    // the layout only changes with the data, the zoom/pan and the size: hover and vertical scroll reuse it
    const key = [CB.data, CB.filter, CB.caseId, T.lanes, T.v0, T.v1, W, H];
    if (key.some((v, i) => v !== layoutKey[i])) { laneRects = layout(); layoutKey = key; }
    else T.scrollY = Math.max(0, Math.min(T.scrollY, Math.max(0, T.contentH - H + 20)));
    const top = T.scrollY - ROW_H, bottom = T.scrollY + H;
    ctx.clearRect(0, 0, W, H);
    ctx.save(); ctx.translate(0, -T.scrollY);

    laneRects.forEach((l, k) => {                        // lane bands
      if (l.y + l.h < top || l.y - 4 > bottom) return;
      ctx.fillStyle = k % 2 ? "rgba(0,0,0,0)" : col.well;
      ctx.globalAlpha = 0.55; ctx.fillRect(LABEL_W, l.y - 4, W - LABEL_W, l.h + 4); ctx.globalAlpha = 1;
      ctx.strokeStyle = col.line; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, l.y + l.h + LANE_GAP / 2); ctx.lineTo(W, l.y + l.h + LANE_GAP / 2); ctx.stroke();
    });

    // threads under the events
    T.lines = [];
    const byId = new Map();
    for (const o of T.occ) { if (!byId.has(o.e.id)) byId.set(o.e.id, []); byId.get(o.e.id).push(o); }
    for (const t of shownThreads(shownEvents())) {
      if (!byId.has(t.events[0])) continue;
      for (let k = 0; k + 1 < t.events.length; k++) {
        const A = byId.get(t.events[k]) || [], B = byId.get(t.events[k + 1]) || [];
        let best = null;
        for (const a of A) for (const b of B) { const d = Math.abs(a.y - b.y); if (!best || d < best.d) best = { a, b, d }; }
        if (!best) continue;
        const lo = Math.min(best.a.y, best.b.y) - 70, hi = Math.max(best.a.y, best.b.y) + ROW_H;
        const xl = Math.min(best.a.x0, best.b.x0), xr = Math.max(best.a.x1, best.b.x1);
        if (hi < top || lo > bottom || xr < LABEL_W - 20 || xl > W + 20) continue;   // the whole arc is off screen
        drawThread(t, best.a, best.b, k === t.events.length - 2);
      }
    }

    // events
    T.hits = [];
    for (const o of T.occ) if (o.y >= top && o.y <= bottom) drawEvent(o);
    ctx.restore();

    // lane labels column (fixed) and the axis (fixed)
    ctx.fillStyle = col.paper; ctx.fillRect(0, 0, LABEL_W, H);
    ctx.save(); ctx.translate(0, -T.scrollY);
    ctx.textBaseline = "middle";
    for (const l of laneRects) {
      if (l.y + l.h < top || l.y > bottom) continue;
      ctx.fillStyle = col.text; ctx.font = "700 13px 'Courier Prime', monospace";
      ctx.fillText(clip(l.label, LABEL_W - 40), 10, l.y + 11);
      ctx.fillStyle = col.muted; ctx.font = "400 11.5px 'Courier Prime', monospace";
      ctx.fillText(`${l.n} event${l.n === 1 ? "" : "s"}`, 10, l.y + 25);
    }
    ctx.restore();
    ctx.strokeStyle = col.ink; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(LABEL_W, 0); ctx.lineTo(LABEL_W, H); ctx.stroke();
    drawAxis();
    if (!T.occ.length) {
      ctx.fillStyle = col.muted; ctx.font = "400 15px 'Atkinson Hyperlegible', sans-serif"; ctx.textAlign = "center";
      ctx.fillText(CB.data.events.length ? "No events match." : "No events yet. Double-click here, or use + Event.", (W + LABEL_W) / 2, H / 2);
      ctx.textAlign = "left";
    }
  }

  function clip(s, w) {                                 // callers keep the font fixed per call site
    const key = ctx.font + "|" + Math.round(w) + "|" + s;
    let out = clips.get(key);
    if (out !== undefined) return out;
    if (ctx.measureText(s).width <= w) out = s;
    else {
      let lo = 0, hi = s.length;                         // longest prefix that fits with the ellipsis
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ctx.measureText(s.slice(0, m) + "…").width <= w) lo = m; else hi = m - 1; }
      out = s.slice(0, Math.max(1, lo)) + "…";
    }
    if (clips.size > 20000) clips.clear();
    clips.set(key, out);
    return out;
  }

  function drawEvent(o) {
    const e = o.e, sel = CB.sel.has(e.id), hot = T.hover?.type === "e" && T.hover.id === e.id;
    if (o.x1 < LABEL_W - 300 || o.x0 > W + 10) return;
    ctx.globalAlpha = dimmed(e.id) ? 0.18 : 1;
    const by = o.y + 17, bh = 9, w = o.x1 - o.x0;
    if (w < 9) {                                          // a point in time: a small inked square
      const cx = (o.x0 + o.x1) / 2;
      ctx.fillStyle = col.red; ctx.fillRect(cx - 5, by - 1, 10, 10);
      ctx.strokeStyle = col.ink; ctx.lineWidth = 2; ctx.strokeRect(cx - 5, by - 1, 10, 10);
      T.hits.push({ id: e.id, x0: cx - 7, x1: Math.max(cx + 7, o.lx + o.tw), y0: o.y, y1: o.y + ROW_H - 2 });
    } else {                                              // a span: as long as the date is uncertain
      if (e.precision === "circa") {
        const g = ctx.createLinearGradient(o.x0, 0, o.x1, 0);
        g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(0.3, col.red); g.addColorStop(0.7, col.red); g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g; ctx.fillRect(o.x0, by, w, bh);
      } else {
        ctx.fillStyle = col.red; ctx.globalAlpha *= 0.75; ctx.fillRect(o.x0, by, w, bh); ctx.globalAlpha = dimmed(e.id) ? 0.18 : 1;
        ctx.strokeStyle = col.ink; ctx.lineWidth = 1.5; ctx.strokeRect(o.x0, by, w, bh);
      }
      T.hits.push({ id: e.id, x0: Math.min(o.x0, o.lx), x1: Math.max(o.x1, o.lx + o.tw), y0: o.y, y1: o.y + ROW_H - 2 });
    }
    ctx.font = "700 12.5px 'Courier Prime', monospace"; ctx.textBaseline = "middle"; ctx.fillStyle = col.text;
    const lx = w < 9 ? (o.x0 + o.x1) / 2 + 9 : o.lx;
    const label = clip(e.title, o.tw - 14);
    if (sel || hot) {
      ctx.fillStyle = sel ? col.red : col.manila;
      ctx.fillRect(lx - 3, o.y + 3, ctx.measureText(label).width + 8, 15);
      ctx.fillStyle = sel ? col.paper : col.text;
    }
    ctx.fillText(label, lx + 1, o.y + 11);
    ctx.globalAlpha = 1;
  }

  function drawThread(t, a, b, last) {
    const ax = (a.x0 + a.x1) / 2, ay = a.y + 21, bx = (b.x0 + b.x1) / 2, by = b.y + 21;
    const lift = Math.min(60, 18 + Math.abs(bx - ax) * 0.12);
    const c1 = [ax + (bx - ax) * 0.25, Math.min(ay, by) - lift], c2 = [ax + (bx - ax) * 0.75, Math.min(ay, by) - lift];
    const hot = T.hover?.type === "t" && T.hover.id === t.id;
    ctx.globalAlpha = dimmed(a.e.id) || dimmed(b.e.id) ? 0.15 : 0.9;
    ctx.strokeStyle = hot ? col.text : col.red; ctx.lineWidth = (WIDTH[t.confidence] || 2) + (hot ? 1 : 0);
    ctx.setLineDash(t.confidence === "hunch" ? [6, 5] : []);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], bx, by); ctx.stroke(); ctx.setLineDash([]);
    if (last && ARROWED.has(t.kind)) {                    // the arrow at the end of a directed thread
      const ang = Math.atan2(by - c2[1], bx - c2[0]), s = 9;
      ctx.fillStyle = ctx.strokeStyle; ctx.beginPath(); ctx.moveTo(bx, by);
      ctx.lineTo(bx - s * Math.cos(ang - 0.45), by - s * Math.sin(ang - 0.45));
      ctx.lineTo(bx - s * Math.cos(ang + 0.45), by - s * Math.sin(ang + 0.45)); ctx.closePath(); ctx.fill();
    }
    const pts = [];
    for (let i = 0; i <= 16; i++) {
      const u = i / 16, v = 1 - u;
      pts.push([v ** 3 * ax + 3 * v * v * u * c1[0] + 3 * v * u * u * c2[0] + u ** 3 * bx, v ** 3 * ay + 3 * v * v * u * c1[1] + 3 * v * u * u * c2[1] + u ** 3 * by]);
    }
    T.lines.push({ id: t.id, pts });
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------------- axis
  const UNITS = [
    ["hour", 1 / 24], ["day", 1], ["week", 7], ["month", 30.44], ["quarter", 91.3], ["year", 365.25],
    ["2 years", 730.5], ["5 years", 1826], ["decade", 3652], ["25 years", 9131], ["50 years", 18262], ["century", 36525],
  ];
  function drawAxis() {
    ctx.fillStyle = col.manila; ctx.fillRect(LABEL_W, 0, W - LABEL_W, AXIS_H);
    ctx.strokeStyle = col.ink; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(0, AXIS_H); ctx.lineTo(W, AXIS_H); ctx.stroke();
    ctx.fillStyle = col.paper; ctx.fillRect(0, 0, LABEL_W, AXIS_H);
    ctx.fillStyle = col.text; ctx.font = "700 12px 'Courier Prime', monospace"; ctx.textBaseline = "middle";
    const perPx = (T.v1 - T.v0) / (W - LABEL_W);
    const [unit, step] = UNITS.find(([, d]) => d / perPx >= 80) || UNITS[UNITS.length - 1];
    ctx.fillText(`one tick = ${unit}`, 10, AXIS_H / 2);
    for (const t of ticks(unit, T.v0, T.v1)) {
      const x = X(t);
      if (x < LABEL_W) continue;
      ctx.strokeStyle = col.ink; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x, AXIS_H - 8); ctx.lineTo(x, AXIS_H); ctx.stroke();
      ctx.strokeStyle = col.line; ctx.lineWidth = 1; ctx.globalAlpha = 0.5;
      ctx.beginPath(); ctx.moveTo(x, AXIS_H); ctx.lineTo(x, H); ctx.stroke(); ctx.globalAlpha = 1;
      ctx.fillStyle = col.text; ctx.fillText(tickLabel(unit, t), x + 4, AXIS_H / 2 - 2);
    }
    void step;
  }
  function ticks(unit, a, b) {
    const out = [], d0 = new Date(Math.floor(a) * DAY_MS);
    const yrs = { year: 1, "2 years": 2, "5 years": 5, decade: 10, "25 years": 25, "50 years": 50, century: 100 }[unit];
    if (yrs) {
      for (let y = Math.floor(d0.getUTCFullYear() / yrs) * yrs; ; y += yrs) {
        const t = Date.UTC(y, 0, 1) / DAY_MS; if (t > b) break; if (t >= a) out.push(t); if (out.length > 400) break;
      }
    } else if (unit === "month" || unit === "quarter") {
      const k = unit === "month" ? 1 : 3;
      for (let y = d0.getUTCFullYear(), m = Math.floor(d0.getUTCMonth() / k) * k; ; m += k) {
        const t = Date.UTC(y, m, 1) / DAY_MS; if (t > b) break; if (t >= a) out.push(t); if (out.length > 400) break;
      }
    } else {
      const s = unit === "week" ? 7 : unit === "day" ? 1 : 1 / 24;
      for (let t = Math.ceil(a / s) * s; t <= b && out.length < 400; t += s) out.push(t);
    }
    return out;
  }
  function tickLabel(unit, t) {
    const d = new Date(Math.round(t * DAY_MS));
    if (unit === "hour") return d.toISOString().slice(11, 16);
    if (unit === "day" || unit === "week") return fmtDay(t, "day");
    if (unit === "month" || unit === "quarter") return fmtDay(t, "month");
    return String(d.getUTCFullYear());
  }

  // ---------------------------------------------------------------- interaction
  let raf = 0;
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); };
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function hit(mx, my) {
    const y = my + T.scrollY;
    if (mx <= LABEL_W || my <= AXIS_H) return null;
    for (let k = T.hits.length - 1; k >= 0; k--) {
      const h = T.hits[k];
      if (mx >= h.x0 && mx <= h.x1 && y >= h.y0 && y <= h.y1) return { type: "e", id: h.id };
    }
    let best = null, bd = 49;
    for (const l of T.lines) for (const [px, py] of l.pts) {
      const d = (px - mx) ** 2 + (py - y) ** 2;
      if (d < bd) { bd = d; best = { type: "t", id: l.id }; }
    }
    return best;
  }

  let drag = null;
  cv.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const [mx, my] = pos(e);
    drag = { mx, my, v0: T.v0, v1: T.v1, sy: T.scrollY, moved: false, add: e.shiftKey || e.ctrlKey || e.metaKey };
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener("pointermove", (e) => {
    const [mx, my] = pos(e);
    if (drag) {
      if (Math.hypot(mx - drag.mx, my - drag.my) > 4) drag.moved = true;
      if (drag.moved) {
        const dt = (mx - drag.mx) / (W - LABEL_W) * (drag.v1 - drag.v0);
        T.v0 = drag.v0 - dt; T.v1 = drag.v1 - dt;
        T.scrollY = Math.max(0, drag.sy - (my - drag.my));
        cv.style.cursor = "grabbing"; tip.hidden = true; schedule();
      }
      return;
    }
    const h = hit(mx, my);
    if (h?.type !== T.hover?.type || h?.id !== T.hover?.id) { T.hover = h; schedule(); }
    cv.style.cursor = h ? "pointer" : "grab";
    if (!h) { tip.hidden = true; return; }
    if (h.type === "e") {
      const ev = CB.ev.get(h.id);
      tip.innerHTML = `<b>${esc(ev.title)}</b>${esc(ev.when_text)} <span class="muted">(${esc(ev.precision)})</span>` +
        (names(ev).length ? `<div class="muted">${esc(names(ev).join(", "))}</div>` : "");
    } else {
      const t = CB.thr.get(h.id);
      tip.innerHTML = `<b>${esc(t.kind)} · ${esc(t.confidence)}</b>${esc(t.claim || "(no claim written)")}`;
    }
    tip.hidden = false;
    tip.style.left = Math.min(mx + 14, W - 310) + "px"; tip.style.top = Math.min(my + 14, H - 80) + "px";
  });
  cv.addEventListener("pointerup", (e) => {
    const d = drag; drag = null; cv.style.cursor = "grab";
    if (!d || d.moved) return;
    const h = hit(...pos(e));
    if (h?.type === "e") d.add ? toggleSel(h.id, true) : openEvent(h.id);
    else if (h?.type === "t") openThread(h.id);
    else if (!d.add && CB.sel.size) { CB.sel.clear(); renderSel(); draw(); }
  });
  cv.addEventListener("pointerleave", () => { tip.hidden = true; if (T.hover) { T.hover = null; draw(); } });
  cv.addEventListener("dblclick", (e) => {
    const [mx, my] = pos(e);
    if (mx <= LABEL_W || my <= AXIS_H || hit(mx, my)) return;
    const t = tAt(mx), perPx = (T.v1 - T.v0) / (W - LABEL_W);
    openEvent(null, { when: fmtDay(t, perPx < 2 ? "day" : perPx < 60 ? "month" : "year") });
  });
  cv.addEventListener("wheel", (e) => {
    e.preventDefault();
    const [mx] = pos(e);
    if (e.shiftKey) { T.scrollY = Math.max(0, T.scrollY + e.deltaY); schedule(); return; }
    const t = tAt(Math.max(mx, LABEL_W)), f = Math.exp(e.deltaY * 0.0015);
    const span = Math.min(365.25 * 3000, Math.max(1 / 24, (T.v1 - T.v0) * f));
    const k = (t - T.v0) / (T.v1 - T.v0);
    T.v0 = t - k * span; T.v1 = T.v0 + span;
    schedule();
  }, { passive: false });

  document.querySelectorAll("[data-lanes]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.lanes === T.lanes));
    b.onclick = () => {
      T.lanes = b.dataset.lanes;
      try { localStorage.setItem("aether.case.lanes", T.lanes); } catch { /* fine */ }
      document.querySelectorAll("[data-lanes]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      draw();
    };
  });
  $("tlFit").onclick = () => { fit(); draw(); };
  new ResizeObserver(() => schedule()).observe(wrap);

  CB.views.timeline = { render: draw, refit: () => { T.fitted = false; }, state: T };
})();
