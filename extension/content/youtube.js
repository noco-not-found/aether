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
  function card(g, title) {
    close(); host = el("div", { id: "__aether_moment" });
    const root = host.attachShadow({ mode: "open" });
    const css = el("style"); css.textContent = `:host{all:initial;position:fixed;z-index:2147483647;right:18px;bottom:18px}
      .c{width:320px;padding:12px;border-radius:12px;background:#14205c;color:#eef1ff;font:13px/1.4 system-ui,sans-serif;box-shadow:0 10px 34px rgba(0,0,0,.45)}
      .h{display:flex;gap:10px;align-items:center;font-weight:600}img{width:84px;border-radius:6px;display:block}
      input{all:unset;box-sizing:border-box}.f{display:flex;flex-wrap:wrap;gap:5px;box-sizing:border-box;width:100%;margin-top:8px;padding:6px 8px;border-radius:7px;background:#0c1545;color:#fff;cursor:text}
      .f input{flex:1 1 90px;min-width:0;padding:2px}.f:focus-within{outline:2px solid #ffd27a}input::placeholder{color:#a9b4ea}
      .t{display:inline-flex;align-items:center;gap:2px;max-width:100%;padding:1px 3px 1px 9px;border-radius:99px;background:#33429a;overflow-wrap:anywhere}.t button{padding:0 6px;font-weight:400}
      .r{display:flex;gap:8px;margin-top:10px;justify-content:flex-end}button{all:unset;cursor:pointer;padding:7px 14px;border-radius:7px;font-weight:600}
      button:focus-visible{outline:2px solid #fff}.ok{background:#ffd27a;color:#14205c}.ok:disabled{opacity:.55;cursor:default}.no{color:#c5cef8}.bad{color:#ffb3a1}`;
    const say = el("span", { textContent: title }); say.setAttribute("role", "status");
    const box = el("div", { className: "c" }, el("div", { className: "h" }, ...(g.frame ? [el("img", { src: g.frame, alt: "" })] : []), say));
    root.append(css, box); (document.fullscreenElement || document.documentElement).append(host);
    return { root, box, say, fail: (t) => { say.textContent = t; say.className = "bad"; } };
  }

  // Nothing is saved until Save is pressed, and the card waits for that.
  function save(g) {
    const ui = card(g, g.error || `Moment at ${clock(g.at)}`);
    if (g.error) { ui.say.className = "bad"; timer = setTimeout(close, 6000); return; }
    const mine = host, info = send({ type: "moment-info" }), tags = [];
    const note = el("input", { placeholder: "What is this moment? (optional)" }), tag = el("input", { placeholder: "Add a tag, press Enter" });
    note.setAttribute("aria-label", "Note"); tag.setAttribute("aria-label", "Add a tag");
    const field = el("div", { className: "f", onclick: (e) => { if (e.target === field) tag.focus(); } }, tag);
    const draw = () => {
      field.querySelectorAll(".t").forEach((t) => t.remove());
      for (const t of tags) {
        const x = el("button", { textContent: "\u00d7", onclick: () => { tags.splice(tags.indexOf(t), 1); draw(); tag.focus(); } }); x.setAttribute("aria-label", `Remove tag ${t}`);
        tag.before(el("span", { className: "t" }, t, x));
      }
      tag.placeholder = tags.length ? "Another tag" : "Add a tag, press Enter";
    };
    const add = () => { for (const p of tag.value.split(",")) { const t = p.trim().replace(/^#/, "").toLowerCase(); if (t && !tags.includes(t)) tags.push(t); } tag.value = ""; draw(); };
    const ok = el("button", { className: "ok", textContent: "Save" }), no = el("button", { className: "no", textContent: "Cancel", onclick: close });
    ok.onclick = async () => {
      if (ok.disabled) return;
      add();                                   // a tag typed but not entered yet still counts
      ok.disabled = true; ui.say.className = ""; ui.say.textContent = "Saving";
      const r = await send({ type: "moment", ...g, note: note.value.trim(), tags, info: await info });
      if (host !== mine) return;
      if (!r?.ok && !r?.queued) { ui.fail(r?.error || "Couldn't save it."); ok.disabled = false; return; }
      ui.say.textContent = r.queued ? `${clock(g.at)} is waiting: Aether isn't running` : r.duplicate ? `Added to ${clock(g.at)}` : `Saved ${clock(g.at)}`;
      for (const n of ui.box.querySelectorAll(".f, .r")) n.remove();
      timer = setTimeout(close, r.queued ? 4000 : 1600);
    };
    ui.box.append(el("div", { className: "f" }, note), field, el("div", { className: "r" }, no, ok));
    onKey = (e) => {
      const at = ui.root.activeElement;
      if (e.isComposing) return;               // choosing a word in a Japanese or other input method
      if (e.key === "Enter" && at === tag) { e.preventDefault(); add(); }
      else if (e.key === "Enter" && at === note) { e.preventDefault(); tag.focus(); }
      else if (e.key === "Backspace" && at === tag && !tag.value && tags.length) { e.preventDefault(); tags.pop(); draw(); }
      else if (e.key === "Escape") { e.preventDefault(); close(); }
    };
    note.focus();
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
