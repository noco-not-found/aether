// Who was where: one row per person/thing, one column per period (a day to a decade, picked so the
// whole span fits in about 50 columns). A cell's shade is how many of that row's events overlap the period.
"use strict";

(() => {
  const UNITS = [
    ["day", (y, m, d, k) => Date.UTC(y, m, d + k)], ["week", (y, m, d, k) => Date.UTC(y, m, d + 7 * k)],
    ["month", (y, m, d, k) => Date.UTC(y, m + k, 1)], ["quarter", (y, m, d, k) => Date.UTC(y, m + 3 * k, 1)],
    ["year", (y, m, d, k) => Date.UTC(y + k, 0, 1)], ["5 years", (y, m, d, k) => Date.UTC(y + 5 * k, 0, 1)],
    ["decade", (y, m, d, k) => Date.UTC(y + 10 * k, 0, 1)], ["century", (y, m, d, k) => Date.UTC(y + 100 * k, 0, 1)],
  ];

  function buckets(a, b) {
    for (const [unit, step] of UNITS) {
      const d = new Date(Math.floor(a) * DAY_MS);
      let y = d.getUTCFullYear(), m = d.getUTCMonth(), dd = d.getUTCDate();
      if (unit === "month") dd = 1;
      if (unit === "quarter") { m = Math.floor(m / 3) * 3; dd = 1; }
      if (unit === "year") { m = 0; dd = 1; }
      if (unit === "5 years") { y = Math.floor(y / 5) * 5; m = 0; dd = 1; }
      if (unit === "decade") { y = Math.floor(y / 10) * 10; m = 0; dd = 1; }
      if (unit === "century") { y = Math.floor(y / 100) * 100; m = 0; dd = 1; }
      const out = [];
      for (let k = 0; k < 61; k++) {
        const t0 = step(y, m, dd, k) / DAY_MS, t1 = step(y, m, dd, k + 1) / DAY_MS;
        if (t0 >= b) break;
        out.push({ t0, t1, label: label(unit, t0) });
      }
      if (out.length <= 60 && out.length && out[out.length - 1].t1 >= b) return { unit, list: out };
    }
    return { unit: "century", list: [] };
  }
  function label(unit, t) {
    const d = new Date(t * DAY_MS), y = d.getUTCFullYear();
    if (unit === "day" || unit === "week") return fmtDay(t, "day");
    if (unit === "month") return fmtDay(t, "month");
    if (unit === "quarter") return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${y}`;
    if (unit === "5 years") return `${y}–${String(y + 4).slice(-2)}`;
    if (unit === "decade") return `${y}s`;
    if (unit === "century") return `${y}s`;
    return String(y);
  }

  function render() {
    const box = $("gridWrap");
    if (!CB.data || $("v-grid").hidden) return;
    const ev = shownEvents();
    if (!ev.length) { box.innerHTML = `<p class="empty">No events to place.</p>`; return; }
    const a = Math.min(...ev.map((e) => e.t0)), b = Math.max(...ev.map((e) => e.t1));
    const { unit, list } = buckets(a, b);
    const rows = new Map();
    for (const e of ev) for (const x of (e.entities.length ? e.entities : ["none"])) {
      if (!rows.has(x)) rows.set(x, []);
      rows.get(x).push(e);
    }
    const order = [...rows.keys()].sort((p, q) => (p === "none") - (q === "none") || rows.get(p)[0].t0 - rows.get(q)[0].t0);
    let max = 1;
    const cells = order.map((x) => list.map((bk) => {
      const ids = rows.get(x).filter((e) => e.t0 < bk.t1 && e.t1 > bk.t0).map((e) => e.id);
      max = Math.max(max, ids.length);
      return ids;
    }));
    box.innerHTML = `<table><thead><tr><th class="rowh">one column = ${esc(unit)}</th>${list.map((bk) => `<th title="${esc(bk.label)}">${esc(bk.label)}</th>`).join("")}</tr></thead><tbody>` +
      order.map((x, r) => {
        const ent = CB.ent.get(x);
        const name = ent ? `${esc(ent.name)}<span class="kindtag">${esc(ent.kind)}</span>` : "<i>(no one named)</i>";
        return `<tr><td class="rowh" ${ent ? `data-ent="${x}" style="cursor:pointer"` : ""}>${name}</td>` + cells[r].map((ids, c) => {
          if (!ids.length) return `<td class="c"></td>`;
          const a2 = 0.18 + 0.82 * ids.length / max, faint = ids.every((id) => dimmed(id)) ? 0.25 : 1;
          return `<td class="c" data-r="${r}" data-c="${c}" style="background:color-mix(in srgb, var(--red) ${Math.round(a2 * 100)}%, transparent);opacity:${faint};color:${a2 > .55 ? "var(--red-ink)" : "var(--text)"}" title="${ids.length} event${ids.length > 1 ? "s" : ""}">${ids.length}</td>`;
        }).join("") + "</tr>";
      }).join("") + "</tbody></table>";
    box.onclick = (e) => {
      const td = e.target.closest("td.c[data-r]"), rh = e.target.closest("[data-ent]");
      if (rh) return openEntity(Number(rh.dataset.ent));
      if (!td) return;
      const r = Number(td.dataset.r), c = Number(td.dataset.c), x = order[r];
      const who = CB.ent.get(x)?.name || "No one named";
      openList(`${who} · ${list[c].label}`, cells[r][c]);
    };
  }

  CB.views.grid = { render };
})();
