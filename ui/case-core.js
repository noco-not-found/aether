// Case Board, shared core: talking to the engine, the lock, the data and what is shown/selected.
// Every view is a plain object in CB.views with render(); after any change the whole board reloads
// (a case library is small) and the current view re-renders.
"use strict";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const DAY_MS = 86400000;

const CB = {
  session: null,
  data: null,                 // /api/case/all
  ev: new Map(), ent: new Map(), cas: new Map(), thr: new Map(),
  threadsOf: new Map(),       // event id -> [thread]
  caseId: null,               // null = all events
  filter: "",
  sel: new Set(),             // selected event ids
  hl: null,                   // { ids:Set, label } from a tool: everything else is dimmed
  view: "timeline",
  views: {},
};

// ------------------------------------------------------------------------- engine
async function api(path, opts = {}) {
  const headers = { "X-Aether-Token": window.AETHER_TOKEN, "X-Aether-Client": "ui" };
  if (CB.session) headers["X-Case-Session"] = CB.session;
  let body = opts.body;
  if (body !== undefined && !(body instanceof FormData)) { headers["Content-Type"] = "application/json"; body = JSON.stringify(body); }
  const r = await fetch("/api/case" + path, { method: opts.method || "GET", headers, body });
  if (r.status === 423 || (r.status === 403 && path !== "/unlock" && path !== "/pin")) {
    CB.session = null; showLock(); throw Object.assign(new Error("locked"), { status: r.status });
  }
  if (!r.ok) {
    let msg = `${r.status}`;
    try { const j = await r.json(); msg = typeof j.detail === "string" ? j.detail : (j.detail?.[0]?.msg || msg); } catch { /* not JSON */ }
    throw Object.assign(new Error(msg), { status: r.status });
  }
  const type = r.headers.get("content-type") || "";
  return type.includes("json") ? r.json() : r.text();
}

function toast(msg, { action, onAction, ms = 3000 } = {}) {
  const t = $("toast");
  clearTimeout(toast.t);
  t.innerHTML = `<span>${esc(msg)}</span>` + (action ? `<button class="mini">${esc(action)}</button>` : "");
  t.hidden = false;
  if (action) t.querySelector("button").onclick = () => { t.hidden = true; onAction?.(); };
  toast.t = setTimeout(() => (t.hidden = true), ms);
}
const fail = (e) => { if (e?.message !== "locked") toast(e?.message || "Something went wrong."); };

// --------------------------------------------------------------------------- lock
let pinSet = false;
async function showLock() {
  $("app").hidden = true; $("lock").hidden = false; $("drawer").hidden = true;
  CB.session = null;
  try { pinSet = (await api("/status")).pin_set; } catch { pinSet = true; }
  $("lockTitle").textContent = pinSet ? "Enter your PIN" : "Choose a PIN";
  $("lockHelp").textContent = pinSet ? "The Case Board is locked." :
    "4 to 12 digits. It keeps the Case Board closed inside Aether. Your library is not affected.";
  $("pin2Row").hidden = pinSet;
  $("lockGo").textContent = pinSet ? "Open the case files" : "Set PIN and open";
  $("lockMsg").textContent = ""; $("pin").value = ""; $("pin2").value = "";
  $("pin").focus();
}

$("lockForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pin = $("pin").value.trim(), msg = $("lockMsg");
  msg.className = "msg bad";
  if (!/^\d{4,12}$/.test(pin)) { msg.textContent = "Use 4 to 12 digits."; return; }
  if (!pinSet && pin !== $("pin2").value.trim()) { msg.textContent = "The two PINs don't match."; return; }
  try {
    CB.session = (await api(pinSet ? "/unlock" : "/pin", { method: "POST", body: { pin } })).session;
    $("lock").hidden = true; $("app").hidden = false;
    await reload();
  } catch (err) {
    msg.textContent = err.status === 403 ? "Wrong PIN." : err.message;
    $("pin").select();
  }
});

async function lockNow() {
  try { await api("/lock", { method: "POST" }); } catch { /* locked anyway */ }
  showLock();
}

// lock after 10 minutes without touching anything (the engine also forgets a session after 15)
let idleT = 0;
function poke() { clearTimeout(idleT); if (CB.session) idleT = setTimeout(lockNow, 10 * 60 * 1000); }
["pointerdown", "keydown", "wheel"].forEach((ev) => document.addEventListener(ev, poke, { passive: true }));

// --------------------------------------------------------------------------- data
async function reload() {
  const d = await api("/all");
  CB.data = d;
  CB.ev = new Map(d.events.map((e) => [e.id, e]));
  CB.ent = new Map(d.entities.map((e) => [e.id, e]));
  CB.cas = new Map(d.cases.map((c) => [c.id, c]));
  CB.thr = new Map(d.threads.map((t) => [t.id, t]));
  CB.threadsOf = new Map();
  for (const t of d.threads) for (const id of t.events) {
    if (!CB.threadsOf.has(id)) CB.threadsOf.set(id, []);
    CB.threadsOf.get(id).push(t);
  }
  if (CB.caseId !== null && !CB.cas.has(CB.caseId)) CB.caseId = null;
  for (const id of [...CB.sel]) if (!CB.ev.has(id)) CB.sel.delete(id);
  renderChrome();
  renderView();
  poke();
}

/** Events in the current case that match the filter, oldest first. Every view asks for this, several
 *  times per paint, so the answer is kept until the data, the case or the filter changes. */
const memo = { ev: null, evKey: [], th: null, thOf: null, hay: new Map(), hayOf: null };
function shownEvents() {
  const key = [CB.data, CB.caseId, CB.filter];
  if (memo.ev && key.every((v, i) => v === memo.evKey[i])) return memo.ev;
  const q = CB.filter.trim().toLowerCase();
  if (q && memo.hayOf !== CB.data) {                // lowercase search text, built once per load
    memo.hay = new Map(CB.data.events.map((e) => [e.id,
      `${e.title} ${e.when_text} ${e.place} ${e.note} ${e.entities.map((x) => CB.ent.get(x)?.name || "").join(" ")}`.toLowerCase()]));
    memo.hayOf = CB.data;
  }
  memo.ev = CB.data.events.filter((e) => (CB.caseId === null || e.cases.includes(CB.caseId)) && (!q || memo.hay.get(e.id).includes(q)));
  memo.evKey = key;
  return memo.ev;
}
/** Threads whose events are all shown (and, inside a case, that belong to it or are loose). */
function shownThreads(shown) {
  if (memo.thOf === shown && memo.th) return memo.th;
  const ids = new Set(shown.map((e) => e.id));
  memo.th = CB.data.threads.filter((t) => t.events.every((x) => ids.has(x)) && (CB.caseId === null || t.case_id === CB.caseId || t.case_id === null));
  memo.thOf = shown;
  return memo.th;
}
const dimmed = (id) => CB.hl && !CB.hl.ids.has(id);
const names = (e) => e.entities.map((x) => CB.ent.get(x)?.name).filter(Boolean);

// days since 1970 -> "12 Mar 2003" (dates are UTC days; no time zones on the board)
function fmtDay(t, unit = "day") {
  const d = new Date(Math.floor(t) * DAY_MS);
  const opt = { timeZone: "UTC", year: "numeric" };
  if (unit !== "year") opt.month = "short";
  if (unit === "day") opt.day = "numeric";
  return d.toLocaleDateString("en-GB", opt);
}

// ------------------------------------------------------------------ chrome (header, side)
function renderChrome() {
  const d = CB.data;
  $("caseSel").innerHTML = `<option value="">All events (${d.events.length})</option>` + d.cases.map((c) =>
    `<option value="${c.id}" ${c.id === CB.caseId ? "selected" : ""}>${esc(c.name)} (${d.events.filter((e) => e.cases.includes(c.id)).length})</option>`).join("");
  $("report").hidden = CB.caseId === null;
  $("inboxN").textContent = d.inbox || "";
  $("caseList").innerHTML = `<button data-case="" class="${CB.caseId === null ? "on" : ""}"><span>All events</span><span class="n">${d.events.length}</span></button>` +
    d.cases.map((c) => `<button data-case="${c.id}" class="${c.id === CB.caseId ? "on" : ""}"><span>${esc(c.name)}</span><span class="n">${d.events.filter((e) => e.cases.includes(c.id)).length}</span></button>`).join("");
  renderEntities();
  $("kindList").innerHTML = d.kinds.map((k) => `<span class="kchip">${esc(k.name)}${k.builtin ? "" : `<button data-delkind="${esc(k.name)}" aria-label="Remove kind ${esc(k.name)}">×</button>`}</span>`).join("");
  $("selCase").innerHTML = `<option value="">Add to case…</option>` + d.cases.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
  renderSel();
  renderHl();
}

function renderEntities() {
  const q = $("entFilter").value.trim().toLowerCase(), count = new Map();
  for (const e of CB.data.events) for (const x of e.entities) count.set(x, (count.get(x) || 0) + 1);
  const byKind = new Map();
  for (const e of CB.data.entities) {
    if (q && !e.name.toLowerCase().includes(q)) continue;
    if (!byKind.has(e.kind)) byKind.set(e.kind, []);
    byKind.get(e.kind).push(e);
  }
  $("entList").innerHTML = [...byKind].map(([k, list]) => `<div class="kindhead">${esc(k)}</div>` + list.map((e) =>
    `<button data-ent="${e.id}"><span>${esc(e.name)}</span><span class="n">${count.get(e.id) || 0}</span></button>`).join("")).join("")
    || `<p class="small muted" style="margin:6px">People, places and things appear here as you add them to events.</p>`;
}

function renderSel() {
  const n = CB.sel.size;
  $("selBar").hidden = n === 0;
  $("selN").textContent = `${n} selected`;
  $("selThread").disabled = n < 2;
}
function toggleSel(id, add) {
  if (!add) { const only = CB.sel.size === 1 && CB.sel.has(id); CB.sel.clear(); if (!only) CB.sel.add(id); }
  else if (CB.sel.has(id)) CB.sel.delete(id); else CB.sel.add(id);
  renderSel(); renderView();
}

function setHl(ids, label) { CB.hl = ids ? { ids: new Set(ids), label } : null; renderHl(); renderView(); }
function renderHl() {
  const b = $("hlBar");
  b.hidden = !CB.hl;
  if (CB.hl) { b.innerHTML = `<span>${esc(CB.hl.label)}</span><button class="mini ghost" id="hlClear">Show all</button>`; $("hlClear").onclick = () => setHl(null); }
}

function renderView() { CB.views[CB.view]?.render(); }
function setView(v) {
  CB.view = v;
  document.querySelectorAll(".tabs [data-view]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === v)));
  document.querySelectorAll(".view").forEach((s) => (s.hidden = s.id !== "v-" + v));
  try { localStorage.setItem("aether.case.view", v); } catch { /* fine */ }
  renderView();
}
