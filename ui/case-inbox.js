// Inbox: pages sent from the browser extension (even while the board was locked). Open one, and on
// request turn the dates it mentions into draft events: every field prefilled and editable, the page
// linked as the source. Nothing is created until you press Add, and nothing is ever linked for you.
"use strict";

(() => {
  let current = null;

  async function render() {
    if (!CB.data || $("v-inbox").hidden) return;
    let items;
    try { items = await api(`/inbox?done=${$("inDone").checked}`); } catch (e) { return fail(e); }
    $("inList").innerHTML = items.map((x) => {
      let host = x.url; try { host = new URL(x.url).hostname.replace(/^www\./, ""); } catch { /* keep */ }
      return `<button data-in="${x.id}" class="${current?.id === x.id ? "on" : ""}"><b>${esc(x.title || x.url)}</b>
        <small>${esc(host)} · saved ${esc(new Date(x.created_at * 1000).toLocaleDateString("en-GB"))}${x.files.length ? ` · ${x.files.length} picture${x.files.length > 1 ? "s" : ""}` : ""}</small></button>`;
    }).join("") || `<p class="small muted" style="margin:8px">${$("inDone").checked ? "Nothing marked done yet." : "The inbox is empty."}</p>`;
    if (current && !items.some((x) => x.id === current.id)) { current = null; $("inItem").innerHTML = `<p class="empty">Pick a saved page on the left.</p>`; }
  }

  async function open(id) {
    try { current = await api(`/inbox/${id}`); } catch (e) { return fail(e); }
    const x = current;
    document.querySelectorAll("#inList [data-in]").forEach((b) => b.classList.toggle("on", Number(b.dataset.in) === id));
    $("inItem").innerHTML = `
      <h2>${esc(x.title || "(untitled page)")}</h2>
      <div class="src">Source: <a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.url)}</a></div>
      <div class="small muted">Saved ${esc(new Date(x.created_at * 1000).toLocaleString("en-GB"))}</div>
      ${x.note ? `<p>${esc(x.note)}</p>` : ""}
      ${x.files.length ? `<div class="pics">${x.files.map((f) => `<a href="${fileUrl(f)}" target="_blank" rel="noopener"><img src="${fileUrl(f)}" alt="Saved picture"></a>`).join("")}</div>` : ""}
      ${x.text ? `<div class="text">${esc(x.text.slice(0, 20000))}${x.text.length > 20000 ? "\n…" : ""}</div>` : `<p class="muted">No text was saved with this page.</p>`}
      <div class="acts">
        <button id="inFind" ${x.text || x.title ? "" : "disabled"}>Find dates in this page</button>
        <button id="inBlank" class="ghost">+ Event from this page</button>
        <button id="inDoneBtn" class="ghost">${x.done ? "Move back to inbox" : "Mark done"}</button>
        <button id="inDel" class="danger">Delete</button>
      </div>
      <div id="inProps"></div>`;
    $("inFind").onclick = findDates;
    $("inBlank").onclick = () => addProposal({ when: "", title: "", context: "" }, true);
    $("inDoneBtn").onclick = async () => { await api(`/inbox/${x.id}`, { method: "PATCH", body: { done: !x.done } }).catch(fail); current = null; $("inItem").innerHTML = ""; reload(); };
    $("inDel").onclick = async () => {
      if (!confirm("Delete this saved page from the inbox? Events you already made from it stay.")) return;
      await api(`/inbox/${x.id}`, { method: "DELETE" }).catch(fail); current = null; $("inItem").innerHTML = ""; reload();
    };
  }

  async function findDates() {
    let props;
    try { props = await api(`/inbox/${current.id}/dates`, { method: "POST" }); } catch (e) { return fail(e); }
    $("inProps").innerHTML = props.length ? `<p class="small muted">${props.length} date${props.length > 1 ? "s" : ""} found. Edit anything, then add the ones that matter. Nothing is linked to anything.</p>`
      : `<p class="muted">No dates found in this page. You can still add an event by hand.</p>`;
    for (const p of props) addProposal(p, false);
  }

  function addProposal(p, top) {
    const x = current, f = document.createElement("form");
    f.className = "proposal";
    f.innerHTML = `
      ${p.context ? `<div class="ctx">“${esc(p.context)}”</div>` : ""}
      <label>What happened<input name="title" value="${esc(p.title)}" maxlength="300" required></label>
      <div class="grid2">
        <label>When<input name="when" value="${esc(p.when)}" maxlength="120" required placeholder="e.g. early March 2003"><div class="parsed"></div></label>
        <label>Where<input name="place" maxlength="200"></label>
      </div>
      <label>People &amp; things</label><div class="entbox"></div>
      ${CB.data.cases.length ? `<label>Cases</label><div class="caseboxes">${CB.data.cases.map((c) =>
        `<label><input type="checkbox" name="case" value="${c.id}" ${c.id === CB.caseId ? "checked" : ""}> ${esc(c.name)}</label>`).join("")}</div>` : ""}
      <label>Note<textarea name="note">${esc(p.context || "")}</textarea></label>
      <label>Source</label>
      <div class="small"><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title || x.url)}</a></div>
      <div class="grid2">
        <label>Quote from the page<textarea name="quote">${esc(p.context || "")}</textarea></label>
        <label>How reliable is this source?<select name="rel">${CB.data.reliability.map((r) => `<option>${r}</option>`).join("")}</select>
          ${x.files.length ? `<label class="check" style="margin-top:8px"><input type="checkbox" name="pic"> Attach the saved picture</label>` : ""}</label>
      </div>
      <div class="acts"><button type="submit">Add event</button><button type="button" class="ghost" data-drop>Discard</button></div>`;
    const ents = entityPicker(f.querySelector(".entbox"), []);
    liveDate(f.elements.when, f.querySelector(".parsed"));
    f.querySelector("[data-drop]").onclick = () => f.remove();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const body = {
        title: f.elements.title.value.trim(), when: f.elements.when.value.trim(), place: f.elements.place.value.trim(),
        note: f.elements.note.value, entities: ents(),
        case_ids: [...f.querySelectorAll("input[name=case]:checked")].map((c) => Number(c.value)),
        source: { url: x.url, title: x.title || "", quote: f.elements.quote.value.trim(), reliability: f.elements.rel.value,
                  file: f.elements.pic?.checked ? x.files[0] : null },
      };
      try { await api("/events", { method: "POST", body }); } catch (err) { return toast(err.message); }
      f.remove(); toast("Event added."); CB.views.timeline.refit(); reload();
    };
    const box = $("inProps");
    top ? box.prepend(f) : box.append(f);
    if (top) f.elements.title.focus();
  }

  $("inList").addEventListener("click", (e) => { const b = e.target.closest("[data-in]"); if (b) open(Number(b.dataset.in)); });
  $("inDone").onchange = render;

  CB.views.inbox = { render };
})();

const fileUrl = (f) => `/api/case/files/${encodeURIComponent(f)}?s=${encodeURIComponent(CB.session || "")}`;
