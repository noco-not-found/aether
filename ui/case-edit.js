// The side drawer: editing an event, a thread, a person/thing or a case, and plain lists of events.
// Shared helpers: liveDate (reads a fuzzy date back to you as you type) and entityPicker (chips + add box).
"use strict";

// ---------------------------------------------------------------------------- helpers
/** Show what a "when" box means while typing ("early March 2003" -> 1 Mar 2003 - 10 Mar 2003). */
function liveDate(input, out) {
  let t = 0, seq = 0;
  const check = async () => {
    const v = input.value.trim(), my = ++seq;
    if (!v) { out.textContent = ""; out.classList.remove("bad"); return; }
    let r;
    try { r = await api("/parse-date", { method: "POST", body: { when: v } }); } catch { return; }
    if (my !== seq) return;
    out.classList.toggle("bad", !r.ok);
    out.textContent = r.ok ? (r.from === r.to ? `= ${r.from}` : `= ${r.from} → ${r.to}`) + ` (${r.precision})` : r.error;
  };
  input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(check, 250); });
  check();
}

/** Chips for people & things, with a name box + kind select to add more. Returns a getter. */
function entityPicker(box, initial) {
  let list = initial.map((x) => ({ ...x }));
  const kinds = CB.data.kinds.map((k) => k.name);
  box.innerHTML = `<div class="chips"></div>
    <div class="entadd"><input placeholder="Name, then Enter" maxlength="120" list="entNames">
      <select aria-label="Kind">${kinds.map((k) => `<option ${k === "person" ? "selected" : ""}>${esc(k)}</option>`).join("")}</select>
      <button type="button" class="mini">Add</button></div>`;
  if (!$("entNames")) document.body.insertAdjacentHTML("beforeend", `<datalist id="entNames"></datalist>`);
  $("entNames").innerHTML = CB.data.entities.map((e) => `<option value="${esc(e.name)}">${esc(e.kind)}</option>`).join("");
  const chips = box.querySelector(".chips"), inp = box.querySelector("input"), kind = box.querySelector("select");
  const draw = () => {
    chips.innerHTML = list.map((x, i) => `<span class="chip">${esc(x.name)} <em>${esc(x.kind)}</em><button type="button" data-i="${i}" aria-label="Remove ${esc(x.name)}">×</button></span>`).join("")
      || `<span class="small muted">Nobody yet.</span>`;
  };
  const add = () => {
    const name = inp.value.trim().replace(/\s+/g, " ");
    if (!name) return;
    if (!list.some((x) => x.name.toLowerCase() === name.toLowerCase() && x.kind === kind.value)) list.push({ name, kind: kind.value });
    inp.value = ""; draw(); inp.focus();
  };
  // picking a known name sets its kind
  inp.addEventListener("input", () => {
    const hit = CB.data.entities.find((e) => e.name.toLowerCase() === inp.value.trim().toLowerCase());
    if (hit) kind.value = hit.kind;
  });
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  box.querySelector(".entadd button").onclick = add;
  chips.addEventListener("click", (e) => { const b = e.target.closest("[data-i]"); if (b) { list.splice(Number(b.dataset.i), 1); draw(); } });
  draw();
  return () => { if (inp.value.trim()) add(); return list; };
}

const relOptions = (cur) => CB.data.reliability.map((r) => `<option ${r === cur ? "selected" : ""}>${r}</option>`).join("");

function sourcesBlock(list, owner) {
  const items = list.map((s) => `<div class="s"><button type="button" class="mini ghost" data-delsrc="${s.id}" aria-label="Remove source">×</button>
      <div class="rel">${esc(s.reliability)}</div>
      ${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.url)}</a>` : `<b>${esc(s.title || "(no title)")}</b>`}
      ${s.quote ? `<blockquote>${esc(s.quote)}</blockquote>` : ""}
      ${s.file ? `<a href="${fileUrl(s.file)}" target="_blank" rel="noopener"><img src="${fileUrl(s.file)}" alt="Attached picture"></a>` : ""}</div>`).join("");
  return `<h4>Sources</h4><div class="srcs">${items || `<p class="small muted">No sources yet.</p>`}</div>
    <details class="srcadd"><summary class="small">+ Add a source</summary>
      <label>Link<input data-s="url" type="url" placeholder="https://"></label>
      <label>Title<input data-s="title" maxlength="500"></label>
      <label>Quote<textarea data-s="quote" maxlength="5000"></textarea></label>
      <label>Reliability<select data-s="reliability">${relOptions("unknown")}</select></label>
      <div class="acts"><button type="button" data-addsrc>Add source</button></div>
    </details>`;
}
function wireSources(d, owner, reopen) {
  d.querySelectorAll("[data-delsrc]").forEach((b) => b.onclick = async () => {
    await api(`/sources/${b.dataset.delsrc}`, { method: "DELETE" }).catch(fail); await reload(); reopen();
  });
  const add = d.querySelector("[data-addsrc]");
  if (add) add.onclick = async () => {
    const v = (k) => d.querySelector(`[data-s=${k}]`).value.trim();
    if (!v("url") && !v("title") && !v("quote")) return toast("Give the source a link, a title or a quote.");
    try { await api("/sources", { method: "POST", body: { ...owner, url: v("url"), title: v("title"), quote: v("quote"), reliability: v("reliability") } }); }
    catch (e) { return fail(e); }
    await reload(); reopen();
  };
}

// ----------------------------------------------------------------------------- drawer
const drawer = $("drawer");
function openDrawer(title, html) {
  drawer.innerHTML = `<h2><span>${esc(title)}</span><button type="button" class="mini ghost" data-close aria-label="Close">×</button></h2>${html}`;
  drawer.hidden = false;
  drawer.querySelector("[data-close]").onclick = closeDrawer;
  drawer.scrollTop = 0;
  return drawer;
}
function closeDrawer() { drawer.hidden = true; drawer.innerHTML = ""; }
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !drawer.hidden && !e.target.closest?.("select")) { e.preventDefault(); e.stopImmediatePropagation(); closeDrawer(); }
});
const evLine = (e) => `${fmtDay(e.t0)} — ${e.title}`;

// ------------------------------------------------------------------------------ event
async function openEvent(id, prefill = {}) {
  let e = { title: "", when_text: "", place: "", note: "", sources: [], ...prefill, when_text: prefill.when || "" }, ents = [], cases = CB.caseId !== null ? [CB.caseId] : [];
  if (id) {
    try { e = await api(`/events/${id}`); } catch (err) { return fail(err); }
    const base = CB.ev.get(id);
    ents = (base?.entities || []).map((x) => CB.ent.get(x)).filter(Boolean).map((x) => ({ name: x.name, kind: x.kind }));
    cases = base?.cases || [];
  }
  const threads = id ? (CB.threadsOf.get(id) || []) : [];
  const d = openDrawer(id ? "Event" : "New event", `
    <form id="evForm">
      <label>What happened<input name="title" value="${esc(e.title)}" maxlength="300" required></label>
      <label>When<input name="when" value="${esc(e.when_text)}" maxlength="120" required placeholder="12 March 2003, spring 1998, c. 1990, 1-5 May 2011…"><div class="parsed"></div></label>
      <label>Where<input name="place" value="${esc(e.place)}" maxlength="200"></label>
      <label>People &amp; things</label><div class="entbox"></div>
      ${CB.data.cases.length ? `<label>Cases</label><div class="caseboxes">${CB.data.cases.map((c) =>
        `<label><input type="checkbox" name="case" value="${c.id}" ${cases.includes(c.id) ? "checked" : ""}> ${esc(c.name)}</label>`).join("")}</div>` : ""}
      <label>Note<textarea name="note" rows="5">${esc(e.note)}</textarea></label>
      <div class="acts">
        <button type="submit">${id ? "Save" : "Add event"}</button>
        ${id ? `<button type="button" class="ghost" data-sel>${CB.sel.has(id) ? "Unselect" : "Select"}</button>` : ""}
        ${id && CB.sel.size && !(CB.sel.size === 1 && CB.sel.has(id)) ? `<button type="button" class="ghost" data-thread>Thread with selection</button>` : ""}
        ${id ? `<button type="button" class="danger" data-del>Delete</button>` : ""}
      </div>
    </form>
    ${id ? sourcesBlock(e.sources, { event_id: id }) : ""}
    ${id ? `<h4>Threads</h4><div class="linklist">${threads.map((t) => `<button type="button" data-th="${t.id}">${esc(t.kind)}: ${esc(t.claim || t.events.map((x) => CB.ev.get(x)?.title).join(" → "))}</button>`).join("")
      || `<p class="small muted">Not connected to anything yet. Select it with others (Shift+click) to draw a thread.</p>`}</div>` : ""}`);
  const f = d.querySelector("#evForm");
  liveDate(f.elements.when, f.querySelector(".parsed"));
  const getEnts = entityPicker(f.querySelector(".entbox"), ents);
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const body = { title: f.elements.title.value.trim(), when: f.elements.when.value.trim(), place: f.elements.place.value.trim(),
                   note: f.elements.note.value, entities: getEnts(),
                   case_ids: [...f.querySelectorAll("input[name=case]:checked")].map((c) => Number(c.value)) };
    try {
      if (id) await api(`/events/${id}`, { method: "PATCH", body });
      else { const r = await api("/events", { method: "POST", body }); id = r.id; }
    } catch (err) { return toast(err.message); }
    closeDrawer(); toast("Saved."); await reload(); CB.views.timeline.refit?.(); renderView();
  };
  if (!id) f.elements.title.focus();
  if (id) {
    d.querySelector("[data-sel]").onclick = () => { toggleSel(id, true); openEvent(id); };
    const th = d.querySelector("[data-thread]");
    if (th) th.onclick = () => openThread(null, [...CB.sel, id]);
    d.querySelector("[data-del]").onclick = async () => {
      const lost = threads.filter((t) => t.events.length <= 2).length;
      if (!confirm(`Delete “${e.title}”?${lost ? ` ${lost} thread${lost > 1 ? "s" : ""} joining only two events will go too.` : ""}`)) return;
      await api(`/events/${id}`, { method: "DELETE" }).catch(fail);
      CB.sel.delete(id); closeDrawer(); await reload();
    };
    d.querySelectorAll("[data-th]").forEach((b) => b.onclick = () => openThread(Number(b.dataset.th)));
    wireSources(d, { event_id: id }, () => openEvent(id));
  }
}

// ----------------------------------------------------------------------------- thread
async function openThread(id, eventIds = []) {
  let t = { kind: "preceded", claim: "", confidence: "hunch", evidence_for: "", evidence_against: "", case_id: CB.caseId, sources: [],
            events: [...new Set(eventIds)].filter((x) => CB.ev.has(x)) };
  if (id) { try { t = await api(`/threads/${id}`); } catch (err) { return fail(err); } }
  if (!id) t.events.sort((a, b) => CB.ev.get(a).t0 - CB.ev.get(b).t0);
  let order = [...t.events], conf = t.confidence;
  const d = openDrawer(id ? "Thread" : "New thread", `
    <form id="thForm">
      <label>Events, in order</label><div class="tevents"></div>
      <label>Kind<select name="kind">${CB.data.thread_kinds.map((k) => `<option ${k === t.kind ? "selected" : ""}>${esc(k)}</option>`).join("")}</select></label>
      <label>The claim<textarea name="claim" rows="3" maxlength="2000" placeholder="What do you think connects these?">${esc(t.claim)}</textarea></label>
      <label>How sure are you?</label>
      <div class="conf" role="group" aria-label="Confidence">${CB.data.confidence.map((c) => `<button type="button" data-conf="${c}" aria-pressed="${c === conf}">${c}</button>`).join("")}</div>
      <label>Evidence for<textarea name="ef" rows="4">${esc(t.evidence_for)}</textarea></label>
      <div class="against"><label>Evidence against<textarea name="ea" rows="4" placeholder="What would make this wrong? What else could explain it?">${esc(t.evidence_against)}</textarea></label></div>
      <label>Case<select name="case"><option value="">No case</option>${CB.data.cases.map((c) => `<option value="${c.id}" ${c.id === t.case_id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>
      <div class="acts">
        <button type="submit">${id ? "Save" : "Draw thread"}</button>
        ${id ? `<button type="button" class="ghost" data-show>Show on timeline</button><button type="button" class="danger" data-del>Delete</button>` : ""}
      </div>
    </form>
    ${id ? sourcesBlock(t.sources, { thread_id: id }) : ""}`);
  const f = d.querySelector("#thForm"), list = f.querySelector(".tevents");
  const draw = () => {
    list.innerHTML = order.map((x, i) => `<div class="te"><span title="${esc(evLine(CB.ev.get(x)))}">${esc(evLine(CB.ev.get(x)))}</span>
      <button type="button" data-up="${i}" ${i ? "" : "disabled"} aria-label="Move up">↑</button>
      <button type="button" data-down="${i}" ${i < order.length - 1 ? "" : "disabled"} aria-label="Move down">↓</button>
      <button type="button" data-rm="${i}" ${order.length > 2 ? "" : "disabled"} aria-label="Remove">×</button></div>`).join("");
  };
  list.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const swap = (i, j) => { [order[i], order[j]] = [order[j], order[i]]; };
    if (b.dataset.up) swap(+b.dataset.up, +b.dataset.up - 1);
    else if (b.dataset.down) swap(+b.dataset.down, +b.dataset.down + 1);
    else if (b.dataset.rm) order.splice(+b.dataset.rm, 1);
    draw();
  });
  draw();
  f.querySelector(".conf").addEventListener("click", (e) => {
    const b = e.target.closest("[data-conf]"); if (!b) return;
    conf = b.dataset.conf;
    f.querySelectorAll("[data-conf]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  });
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (order.length < 2) return toast("A thread joins at least two events.");
    const body = { event_ids: order, kind: f.elements.kind.value, claim: f.elements.claim.value.trim(), confidence: conf,
                   evidence_for: f.elements.ef.value, evidence_against: f.elements.ea.value,
                   case_id: f.elements.case.value ? Number(f.elements.case.value) : null };
    try {
      if (id) await api(`/threads/${id}`, { method: "PATCH", body });
      else { await api("/threads", { method: "POST", body }); CB.sel.clear(); }
    } catch (err) { return toast(err.message); }
    closeDrawer(); toast("Thread saved."); await reload();
  };
  if (id) {
    d.querySelector("[data-show]").onclick = () => { setHl(order, `Thread: ${t.claim || t.kind}`); setView("timeline"); };
    d.querySelector("[data-del]").onclick = async () => {
      if (!confirm("Delete this thread? The events stay.")) return;
      await api(`/threads/${id}`, { method: "DELETE" }).catch(fail); closeDrawer(); await reload();
    };
    wireSources(d, { thread_id: id }, () => openThread(id));
  }
}

// ----------------------------------------------------------------------------- entity
function openEntity(id) {
  const x = CB.ent.get(id);
  if (!x) return;
  const evs = CB.data.events.filter((e) => e.entities.includes(id));
  const d = openDrawer(x.kind[0].toUpperCase() + x.kind.slice(1), `
    <form id="entForm">
      <label>Name<input name="name" value="${esc(x.name)}" maxlength="120" required></label>
      <label>Kind<select name="kind">${CB.data.kinds.map((k) => `<option ${k.name === x.kind ? "selected" : ""}>${esc(k.name)}</option>`).join("")}</select></label>
      <label>Note<textarea name="note" rows="4" maxlength="5000">${esc(x.note || "")}</textarea></label>
      <div class="acts"><button type="submit">Save</button>
        <button type="button" class="ghost" data-only>Show only their events</button>
        <button type="button" class="danger" data-del>Delete</button></div>
    </form>
    <h4>${evs.length} event${evs.length === 1 ? "" : "s"}</h4>
    <div class="linklist">${evs.map((e) => `<button type="button" data-ev="${e.id}">${esc(evLine(e))}</button>`).join("")}</div>`);
  const f = d.querySelector("#entForm");
  f.onsubmit = async (e) => {
    e.preventDefault();
    try { await api(`/entities/${id}`, { method: "PATCH", body: { name: f.elements.name.value.trim(), kind: f.elements.kind.value, note: f.elements.note.value } }); }
    catch (err) { return toast(err.message); }
    toast("Saved."); await reload(); openEntity(id);
  };
  d.querySelector("[data-only]").onclick = () => setHl(evs.map((e) => e.id), `Events with ${x.name}`);
  d.querySelector("[data-del]").onclick = async () => {
    if (!confirm(`Delete “${x.name}”? It is removed from ${evs.length} event${evs.length === 1 ? "" : "s"}; the events stay.`)) return;
    await api(`/entities/${id}`, { method: "DELETE" }).catch(fail); closeDrawer(); await reload();
  };
  d.querySelectorAll("[data-ev]").forEach((b) => b.onclick = () => openEvent(Number(b.dataset.ev)));
}

// ------------------------------------------------------------------------------- list
function openList(title, ids) {
  const evs = ids.map((i) => CB.ev.get(i)).filter(Boolean).sort((a, b) => a.t0 - b.t0);
  const d = openDrawer(title, `<div class="acts" style="margin:0 0 8px">
      <button type="button" class="mini" data-selall>Select all ${evs.length}</button>
      <button type="button" class="mini ghost" data-only>Show only these</button></div>
    <div class="linklist">${evs.map((e) => `<button type="button" data-ev="${e.id}">${esc(evLine(e))}</button>`).join("")}</div>`);
  d.querySelector("[data-selall]").onclick = () => { evs.forEach((e) => CB.sel.add(e.id)); renderSel(); renderView(); toast(`${CB.sel.size} selected.`); };
  d.querySelector("[data-only]").onclick = () => setHl(evs.map((e) => e.id), title);
  d.querySelectorAll("[data-ev]").forEach((b) => b.onclick = () => openEvent(Number(b.dataset.ev)));
}

// ------------------------------------------------------------------------------- case
function openCase(id) {
  const c = id ? CB.cas.get(id) : { name: "", note: "" };
  const d = openDrawer(id ? "Case" : "New case", `
    <form id="caseForm">
      <label>Name<input name="name" value="${esc(c.name)}" maxlength="120" required placeholder="e.g. The 1998 harbour fires"></label>
      <label>Notes<textarea name="note" rows="6">${esc(c.note || "")}</textarea></label>
      <div class="acts"><button type="submit">${id ? "Save" : "Open case"}</button>
        ${id ? `<button type="button" class="danger" data-del>Delete case</button>` : ""}</div>
    </form>
    ${id ? "" : `<p class="small muted">A case is a folder of events. An event can sit in several cases.${CB.sel.size ? ` The ${CB.sel.size} selected event${CB.sel.size > 1 ? "s go" : " goes"} in too.` : ""}</p>`}`);
  const f = d.querySelector("#caseForm");
  f.elements.name.focus();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const body = { name: f.elements.name.value.trim(), note: f.elements.note.value };
    try {
      if (id) await api(`/cases/${id}`, { method: "PATCH", body });
      else {
        const r = await api("/cases", { method: "POST", body });
        for (const eid of CB.sel) {
          const ev = CB.ev.get(eid);
          if (ev) await api(`/events/${eid}`, { method: "PATCH", body: { case_ids: [...ev.cases, r.id] } });
        }
        CB.caseId = r.id;
      }
    } catch (err) { return toast(err.message); }
    closeDrawer(); await reload(); CB.views.timeline.refit?.(); renderView();
  };
  if (id) d.querySelector("[data-del]").onclick = async () => {
    if (!confirm(`Delete the case “${c.name}”? Its events stay (under All events); its threads become loose.`)) return;
    await api(`/cases/${id}`, { method: "DELETE" }).catch(fail); CB.caseId = null; closeDrawer(); await reload();
  };
}
