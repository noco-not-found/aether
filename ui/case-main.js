// Case Board, wiring: header, side lists, keys, the selection bar. Starts at the lock screen.
"use strict";

(() => {
  function pickCase(v) {
    CB.caseId = v === "" || v == null ? null : Number(v);
    CB.hl = null;
    renderChrome();
    CB.views.timeline.refit?.();
    CB.views.board.refit?.();
    renderView();
  }

  document.querySelectorAll(".tabs [data-view]").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));
  $("caseSel").addEventListener("change", (e) => pickCase(e.target.value));
  $("caseList").addEventListener("click", (e) => {
    const b = e.target.closest("[data-case]"); if (!b) return;
    if (b.dataset.case !== "" && Number(b.dataset.case) === CB.caseId) return openCase(CB.caseId);   // second click: edit it
    pickCase(b.dataset.case);
  });
  $("caseList").addEventListener("dblclick", (e) => { const b = e.target.closest("[data-case]"); if (b?.dataset.case) openCase(Number(b.dataset.case)); });
  $("newCase").addEventListener("click", () => openCase(null));

  let ft = 0;
  $("filter").addEventListener("input", (e) => {
    clearTimeout(ft);
    ft = setTimeout(() => { CB.filter = e.target.value; renderView(); }, 120);
  });

  $("newEvent").addEventListener("click", () => openEvent(null));
  $("lockBtn").addEventListener("click", lockNow);

  $("report").addEventListener("click", async () => {
    if (CB.caseId === null) return;
    try {
      const r = await fetch(`/api/case/cases/${CB.caseId}/report.md`, { headers: { "X-Aether-Token": window.AETHER_TOKEN, "X-Aether-Client": "ui", "X-Case-Session": CB.session } });
      if (!r.ok) throw new Error(`Report failed (${r.status})`);
      const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") || "")?.[1] || "case.md";
      const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await r.blob()), download: name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast(`Saved ${name}.`);
    } catch (e) { fail(e); }
  });

  // side: people & things, kinds
  $("entFilter").addEventListener("input", renderEntities);
  $("entList").addEventListener("click", (e) => { const b = e.target.closest("[data-ent]"); if (b) openEntity(Number(b.dataset.ent)); });
  $("kindForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("kindIn").value.trim().toLowerCase();
    if (!name) return;
    try { await api("/kinds", { method: "POST", body: { name } }); } catch (err) { return toast(err.message); }
    $("kindIn").value = ""; reload();
  });
  $("kindList").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-delkind]"); if (!b) return;
    try { await api(`/kinds/${encodeURIComponent(b.dataset.delkind)}`, { method: "DELETE" }); }
    catch (err) { return toast(err.status === 409 ? "Some people or things still use that kind." : err.message); }
    reload();
  });

  // selection bar
  $("selThread").addEventListener("click", () => openThread(null, [...CB.sel]));
  $("selClear").addEventListener("click", () => { CB.sel.clear(); renderSel(); renderView(); });
  $("selCase").addEventListener("change", async (e) => {
    const cid = Number(e.target.value); e.target.value = "";
    if (!cid) return;
    try {
      for (const id of CB.sel) {
        const ev = CB.ev.get(id);
        if (ev && !ev.cases.includes(cid)) await api(`/events/${id}`, { method: "PATCH", body: { case_ids: [...ev.cases, cid] } });
      }
    } catch (err) { return fail(err); }
    toast(`Added to “${CB.cas.get(cid)?.name}”.`); reload();
  });

  // keys: / filter, N new event, L lock, 1-5 views, Esc clears highlight / selection
  document.addEventListener("keydown", (e) => {
    if ($("app").hidden || e.ctrlKey || e.metaKey || e.altKey) return;
    const typing = e.target.closest?.("input, textarea, select, [contenteditable]");
    if (e.key === "Escape" && !typing && $("drawer").hidden) {
      if (CB.hl) setHl(null); else if (CB.sel.size) { CB.sel.clear(); renderSel(); renderView(); }
      return;
    }
    if (typing) return;
    if (e.key === "/") { e.preventDefault(); $("filter").focus(); }
    else if (e.key === "n" || e.key === "N") { e.preventDefault(); openEvent(null); }
    else if (e.key === "l" || e.key === "L") lockNow();
    else if (/^[1-5]$/.test(e.key)) setView(["timeline", "board", "grid", "inbox", "tools"][Number(e.key) - 1]);
  });

  // views follow window size
  let rt = 0;
  addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(renderView, 80); });

  // start: last view, then the lock
  let v = "timeline";
  try { v = localStorage.getItem("aether.case.view") || v; } catch { /* fine */ }
  if (!CB.views[v]) v = "timeline";
  CB.view = v;
  document.querySelectorAll(".tabs [data-view]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === v)));
  document.querySelectorAll(".view").forEach((s) => (s.hidden = s.id !== "v-" + v));
  showLock();
})();
