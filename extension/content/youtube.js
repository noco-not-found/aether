// On YouTube: "Save this moment to Aether" in the player's own right-click menu (next to "Copy video URL at
// current time"), and a small card to add a note and tags. The browser's menu never opens over the player,
// so chrome.contextMenus can't be used there. Also answers {type: "grab"} (the shortcut and the popup).
(() => {
  if (window.__aetherMoments) return;
  window.__aetherMoments = true;

  const clock = (s) => { const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, p = (n) => String(n).padStart(2, "0"); return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`; };
  const videoId = () => new URL(location.href).searchParams.get("v") || (location.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{6,})/) || [])[1] || null;
  const area = (v) => { const r = v.getBoundingClientRect(); return Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)); };
  // the one being watched: the biggest video on screen (Shorts keep several in the page)
  const current = () => [...document.querySelectorAll("video")].filter((v) => v.readyState >= 2 && area(v) > 0).sort((a, b) => area(b) - area(a))[0] || null;

  /** What is on screen now: { id, at, frame } or { error }. */
  function grab() {
    const id = videoId(), v = current();
    if (!id || !v) return { error: "Open a YouTube video first." };
    if (v.closest(".ad-showing")) return { error: "An ad is playing. Try again when the video is back." };
    let frame = null;
    try {
      const k = Math.min(1, 1280 / v.videoWidth), c = document.createElement("canvas");
      c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
      c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
      frame = c.toDataURL("image/jpeg", 0.9);
    } catch { /* protected video: saved without its frame */ }
    return { id, at: Math.floor(v.currentTime), frame };
  }

  const send = async (msg) => {
    try { return await chrome.runtime.sendMessage(msg); }
    catch { return { ok: false, error: "The extension was updated. Reload this page, then try again." }; }
  };

  // ------------------------------------------------------------- the card
  let host = null, timer = 0, onKey = null;
  const close = () => { clearTimeout(timer); host?.remove(); host = null; onKey = null; };
  function el(tag, props = {}, ...kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; }
  function card(g) {
    close(); host = el("div", { id: "__aether_moment" });
    const root = host.attachShadow({ mode: "open" });
    const css = el("style"); css.textContent = `:host{all:initial;position:fixed;z-index:2147483647;right:18px;bottom:18px}
      .c{width:320px;padding:12px;border-radius:12px;background:#14205c;color:#eef1ff;font:13px/1.4 system-ui,sans-serif;box-shadow:0 10px 34px rgba(0,0,0,.45)}
      .h{display:flex;gap:10px;align-items:center;font-weight:600}img{width:84px;border-radius:6px;display:block}
      input{all:unset;box-sizing:border-box;display:block;width:100%;margin-top:8px;padding:8px 10px;border-radius:7px;background:#0c1545;color:#fff}
      input:focus{outline:2px solid #ffd27a}input::placeholder{color:#a9b4ea}
      .r{display:flex;gap:8px;margin-top:10px;justify-content:flex-end}button{all:unset;cursor:pointer;padding:7px 14px;border-radius:7px;font-weight:600}
      button:focus-visible{outline:2px solid #fff}.ok{background:#ffd27a;color:#14205c}.no{color:#c5cef8}.bad{color:#ffb3a1}`;
    const say = el("span", { textContent: g.error || "Saving" }); say.setAttribute("role", "status"); if (g.error) say.className = "bad";
    const box = el("div", { className: "c" }, el("div", { className: "h" }, ...(g.frame ? [el("img", { src: g.frame, alt: "" })] : []), say));
    root.append(css, box); (document.fullscreenElement || document.documentElement).append(host);
    return { root, box, say, fail: (t) => { say.textContent = t; say.className = "bad"; clearTimeout(timer); timer = setTimeout(close, 6000); } };
  }

  async function save(g) {
    const ui = card(g); if (g.error) { ui.fail(g.error); return; }
    const mine = host, r = await send({ type: "moment", ...g });
    if (host !== mine) return;
    if (!r?.ok && !r?.queued) { ui.fail(r?.error || "Couldn't save it."); return; }
    ui.say.textContent = r.queued ? `${clock(g.at)} is waiting: Aether isn't running` : r.duplicate ? `${clock(g.at)} was already saved` : `Saved ${clock(g.at)}`;
    const note = el("input", { placeholder: "What is this moment? (optional)" }), tags = el("input", { placeholder: "Tags, separated by commas" });
    note.setAttribute("aria-label", "Note"); tags.setAttribute("aria-label", "Tags");
    const done = async () => {
      const n = note.value.trim(), t = tags.value.split(",").map((x) => x.trim()).filter(Boolean);
      if (!n && !t.length) return close();
      const q = await send({ type: "moment", id: g.id, at: g.at, note: n, tags: t, again: true });
      if (q?.ok || q?.queued) close(); else ui.fail(q?.error || "Couldn't save the note.");
    };
    const ok = el("button", { className: "ok", textContent: "Add", onclick: done }), no = el("button", { className: "no", textContent: "Close", onclick: close });
    ui.box.append(note, tags, el("div", { className: "r" }, no, ok));
    onKey = (e) => { if (e.key === "Enter" && ui.root.activeElement?.tagName === "INPUT") { e.preventDefault(); done(); } else if (e.key === "Escape") { e.preventDefault(); close(); } };
    // left alone, it goes away by itself; once you type, it stays
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { if (!note.value && !tags.value) close(); }, 12000); };
    ui.box.oninput = ui.box.onpointermove = arm; arm(); note.focus();
  }
  // Letters typed in the card must not reach YouTube, where k pauses and f goes full screen.
  for (const type of ["keydown", "keyup", "keypress"]) window.addEventListener(type, (e) => {
    if (!host || document.activeElement !== host) return;
    e.stopImmediatePropagation(); if (type === "keydown") onKey?.(e);
  }, true);

  // ------------------------------------------------- YouTube's right-click menu
  function addToMenu(g) {
    const menu = [...document.querySelectorAll(".ytp-contextmenu")].find((m) => m.style.display !== "none" && m.offsetHeight > 0);
    const list = menu?.querySelector(".ytp-panel-menu"); if (!list) return false;
    list.querySelector(".aether-moment")?.remove();
    const icon = el("div", { className: "ytp-menuitem-icon" }), ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
    svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "24"); svg.setAttribute("height", "24");
    path.setAttribute("d", "M12 2.5 14 10l7.5 2-7.5 2-2 7.5-2-7.5-7.5-2 7.5-2z"); path.setAttribute("fill", "#ffd27a"); svg.append(path); icon.append(svg);
    const item = el("div", { className: "ytp-menuitem aether-moment", tabIndex: 0 }, icon,
      el("div", { className: "ytp-menuitem-label", textContent: g.error ? "Save this moment to Aether" : `Save ${clock(g.at)} to Aether` }), el("div", { className: "ytp-menuitem-content" }));
    item.setAttribute("role", "menuitem");
    const go = (e) => { e.preventDefault(); e.stopPropagation(); menu.style.display = "none"; save(g); };
    item.addEventListener("click", go); item.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") go(e); });
    list.prepend(item);
    // the player sets the menu's size in pixels: grow it if the new row doesn't fit
    const panel = menu.querySelector(".ytp-panel") || list, more = Math.max(list.scrollHeight - list.clientHeight, panel.scrollHeight - panel.clientHeight);
    if (more > 0) for (const n of [menu, panel, list]) if (n?.style.height) n.style.height = parseFloat(n.style.height) + more + "px";
    const over = menu.getBoundingClientRect().bottom - innerHeight; if (over > 0 && menu.style.top) menu.style.top = parseFloat(menu.style.top) - over - 4 + "px";
    return true;
  }
  window.addEventListener("contextmenu", (e) => {
    if (!e.target.closest?.(".html5-video-player")) return;
    const g = grab(); let n = 0;                              // the second you right-clicked on, not when you picked the row
    const wait = () => { if (!addToMenu(g) && ++n < 20) setTimeout(wait, 25); }; setTimeout(wait, 0);
  }, true);

  chrome.runtime.onMessage.addListener((msg, _s, reply) => { if (msg?.type === "grab") { save(grab()); reply({ ok: true }); } });
})();
