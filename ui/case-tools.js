// Tools: four measurements, each run only on the events you pick. Results are numbers, a picture and a
// plain sentence. None of them creates a thread: drawing one stays your call.
"use strict";

(() => {
  const ev = (id) => CB.ev.get(id);
  const days = (d) => {
    const a = Math.abs(d);
    if (a < 1) return `${Math.round(a * 24)} h`;
    if (a < 60) return `${+a.toFixed(1)} days`;
    if (a < 730) return `${+(a / 30.44).toFixed(1)} months`;
    return `${+(a / 365.25).toFixed(1)} years`;
  };

  // group choices: the selection, every case, every person/thing
  function groupOptions() {
    const n = CB.sel.size;
    return (n ? `<option value="sel">Selected events (${n})</option>` : "") +
      (CB.data.cases.length ? `<optgroup label="Cases">${CB.data.cases.map((c) => `<option value="c${c.id}">${esc(c.name)}</option>`).join("")}</optgroup>` : "") +
      [...new Set(CB.data.entities.map((e) => e.kind))].map((k) => `<optgroup label="${esc(k)}">${CB.data.entities.filter((e) => e.kind === k)
        .map((e) => `<option value="e${e.id}">${esc(e.name)}</option>`).join("")}</optgroup>`).join("");
  }
  function spec(v) {
    if (v === "sel") return { event_ids: [...CB.sel] };
    if (v?.[0] === "c") return { case_id: Number(v.slice(1)) };
    if (v?.[0] === "e") return { entity_id: Number(v.slice(1)) };
    return null;
  }
  const label = (sel) => sel.selectedOptions[0]?.textContent || "";

  // the lists only change with the data, the case, the filter or the selection: skip rebuilding them otherwise
  function fill(sel, html) {
    if (sel._html === html) return;
    const keep = sel.value; sel.innerHTML = html; sel._html = html;
    if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
  }
  let last = [];

  function render() {
    if (!CB.data) return;
    const evs = shownEvents(), key = [CB.data, evs, CB.sel.size];
    if (key.every((v, i) => v === last[i])) return;
    last = key;
    fill($("tWindow").querySelector("[data-ev]"), evs.map((e) => `<option value="${e.id}">${esc(fmtDay(e.t0))} — ${esc(e.title.slice(0, 60))}</option>`).join(""));
    const g = groupOptions();
    document.querySelectorAll("#v-tools [data-ga], #v-tools [data-gb]").forEach((s) => fill(s, g));
    // a sensible default for B: the second option, so A and B start different
    document.querySelectorAll("#v-tools [data-gb]").forEach((s) => { if (s.selectedIndex === 0 && s.options.length > 1 && !s.dataset.touched) s.selectedIndex = 1; });
  }

  // ------------------------------------------------------------------ pictures
  function bars(counts, edges, mark) {
    const W = 320, H = 100, n = counts.length, max = Math.max(1, ...counts), bw = W / n;
    let s = `<svg viewBox="0 0 ${W} ${H + 14}" preserveAspectRatio="none" role="img" aria-label="Histogram">`;
    counts.forEach((c, i) => {
      const h = (c / max) * H, obs = mark?.bin === i;
      s += `<rect x="${i * bw + 1}" y="${H - h}" width="${Math.max(1, bw - 2)}" height="${h}" class="${obs ? "obs" : ""}"><title>${c}</title></rect>`;
    });
    if (mark?.x != null) s += `<line x1="${mark.x * W}" x2="${mark.x * W}" y1="0" y2="${H}" class="obs" stroke-width="2"/>`;
    s += `<text x="0" y="${H + 12}">${esc(edges[0])}</text><text x="${W}" y="${H + 12}" text-anchor="end">${esc(edges[1])}</text></svg>`;
    return s;
  }
  const evList = (ids) => `<div class="evlist">${ids.slice(0, 200).map((id) => ev(id) ? `<button data-open="${id}">${esc(fmtDay(ev(id).t0))} — ${esc(ev(id).title)}</button>` : "").join("")}</div>`;

  // -------------------------------------------------------------------- runs
  async function runWindow(w, out) {
    const id = Number(w.querySelector("[data-ev]").value), d = Number(w.querySelector("[data-days]").value);
    if (!id) return (out.innerHTML = `<p class="muted">Add some events first.</p>`);
    const r = await api("/tools/window", { method: "POST", body: { event_id: id, days: d } });
    const center = ev(id);
    out.innerHTML = `<div class="big">${r.ids.length} event${r.ids.length === 1 ? "" : "s"}</div>
      <p class="small">within ${d} days of “${esc(center.title)}”.</p>
      ${r.ids.length ? `<button class="mini" data-show>Show only these on the timeline</button>${evList(r.ids)}` : ""}`;
    const b = out.querySelector("[data-show]");
    if (b) b.onclick = () => { setHl([id, ...r.ids], `Within ±${d} days of “${center.title}”`); setView("timeline"); };
  }

  async function runLag(w, out) {
    const a = spec(w.querySelector("[data-ga]").value), b = spec(w.querySelector("[data-gb]").value);
    if (!a || !b) return (out.innerHTML = `<p class="muted">Pick two groups.</p>`);
    const dir = w.querySelector("[data-dir]").value;
    const r = await api("/tools/lag", { method: "POST", body: { a, b, direction: dir } });
    if (!r.count) return (out.innerHTML = `<p>No event in B happens ${dir === "either" ? "near" : dir} any event in A.</p>`);
    const word = dir === "before" ? "before" : dir === "after" ? "after" : "from";
    out.innerHTML = `<div class="big">median ${days(r.median)}</div>
      <p class="small">Half of the gaps fall between ${days(r.q1)} and ${days(r.q3)}. ${r.count} of ${r.count + r.unmatched} A events have a B ${word === "from" ? "nearby" : word + " them"}.</p>
      ${bars(r.histogram.counts, [`0`, days(r.histogram.edges.at(-1))])}
      <p class="small muted">A tight cluster means B tends to follow A by about the same time. It is not proof that A causes B: try the coincidence meter.</p>
      <table><tr><th>A event</th><th>gap</th></tr>${r.pairs.slice(0, 60).map((p) =>
        `<tr><td><button class="lnk" data-open="${p.a}">${esc(ev(p.a)?.title || "?")}</button></td><td>${days(p.gap_days)}</td></tr>`).join("")}</table>`;
  }

  async function runCoin(w, out) {
    const a = spec(w.querySelector("[data-ga]").value), b = spec(w.querySelector("[data-gb]").value);
    if (!a || !b) return (out.innerHTML = `<p class="muted">Pick two groups.</p>`);
    const body = { a, b, direction: w.querySelector("[data-dir]").value, within_days: Number(w.querySelector("[data-days]").value),
                   shuffles: Number(w.querySelector("[data-n]").value) };
    out.innerHTML = `<p class="muted">Shuffling ${body.shuffles} times…</p>`;
    const r = await api("/tools/coincidence", { method: "POST", body });
    const dist = r.distribution, n = dist.length;
    out.innerHTML = `<div class="big">${r.observed} of ${r.of}</div>
      <p class="small">events in “${esc(label(w.querySelector("[data-ga]")))}” have one from “${esc(label(w.querySelector("[data-gb]")))}” within ${r.within_days} days.
        Random dates manage ${r.chance_mean} on average (95% of shuffles: ${r.chance_p95} or fewer).</p>
      ${bars(dist, ["0", String(n - 1)], { bin: Math.min(r.observed, n - 1) })}
      <p class="small muted">Bars: how often each count came up when B's dates were shuffled. Red: what you have.</p>
      <div class="verdict"><b>p = ${r.p < 0.0001 ? "< 0.0001" : r.p}</b> — ${esc(r.verdict)}</div>
      <p class="small muted">Timing alone can't show why two things line up. A low p only says it is unlikely to be luck.</p>`;
  }

  async function runCycles(w, out) {
    const g = spec(w.querySelector("[data-ga]").value);
    if (!g) return (out.innerHTML = `<p class="muted">Pick a group.</p>`);
    const custom = Number(w.querySelector("[data-days]").value) || null;
    const r = await api("/tools/cycles", { method: "POST", body: { group: g, custom_days: custom } });
    const top = r.periods[0];
    out.innerHTML = `<div class="big">${top.p_corrected < 0.05 ? `every ${esc(top.period)}, ${esc(top.peak)}` : "no clear cycle"}</div>
      <div class="verdict">${esc(top.verdict)}</div>
      <table><tr><th>cycle</th><th>strength</th><th>peak</th><th>p (corrected)</th></tr>${r.periods.map((x) =>
        `<tr><td>${esc(x.period)}</td><td>${x.strength}</td><td>${esc(x.peak)}</td><td>${x.p_corrected}</td></tr>`).join("")}</table>
      <p class="small muted">${r.n} events. Strength 0 = spread evenly, 1 = all on the same point of the cycle. Testing several cycles makes a lucky hit likelier, so each p is corrected for that.</p>`;
  }

  const runs = { tWindow: runWindow, tLag: runLag, tCoin: runCoin, tCycle: runCycles };
  $("v-tools").addEventListener("click", async (e) => {
    const open = e.target.closest("[data-open]");
    if (open) return openEvent(Number(open.dataset.open));
    const run = e.target.closest("[data-run]");
    if (!run) return;
    const w = run.closest(".win"), out = w.querySelector(".out");
    run.disabled = true;
    try { await runs[w.id](w, out); } catch (err) { if (err.message !== "locked") out.innerHTML = `<p class="bad">${esc(err.message)}</p>`; }
    finally { run.disabled = false; }
  });
  $("v-tools").addEventListener("change", (e) => { if (e.target.matches("[data-gb]")) e.target.dataset.touched = "1"; });

  CB.views.tools = { render };
})();
