// Adding your own files, for the library and for boards: drop, paste or pick. The engine copies files up
// to its limit; bigger ones are linked, which needs their real path. Only the Aether window can tell us
// that (window.pywebview), a normal browser tab can't. Covers for video and sound are made here, because
// the window can already play them.
(() => {
  const TOKEN = document.querySelector('meta[name="aether-token"]').content;
  const LIMIT = 100 * 1024 * 1024;
  const TYPES = {
    image: "png jpg jpeg webp gif bmp tif tiff avif", video: "mp4 m4v mov webm mkv", audio: "mp3 wav m4a aac ogg oga opus flac",
    document: "pdf docx pptx xlsx odt doc ppt xls txt md markdown csv",
  };
  const KIND = Object.fromEntries(Object.entries(TYPES).flatMap(([k, v]) => v.split(" ").map((e) => [e, k])));
  const extOf = (n) => (n.includes(".") ? n.split(".").pop().toLowerCase() : "");
  const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

  async function call(path, body) {
    const form = body instanceof FormData, headers = { "X-Aether-Token": TOKEN, "X-Aether-Client": "ui" };
    if (!form) headers["Content-Type"] = "application/json";
    const r = await fetch("/api" + path, { method: "POST", headers, body: form ? body : JSON.stringify(body) });
    if (!r.ok) throw Object.assign(new Error(path), { status: r.status });
    return r.json();
  }

  /** The real path of a dropped or picked file, or null outside the Aether window. */
  async function pathOf(file) {
    const wv = window.chrome?.webview;
    if (!wv?.postMessageWithAdditionalObjects || !window.pywebview?.api?.file_path) return null;
    try { wv.postMessageWithAdditionalObjects("FilesDropped", [file]); return await window.pywebview.api.file_path(file.name); } catch { return null; }
  }

  // ------------------------------------------------------------- covers
  const wait = (el, ok, ms = 20000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error("timeout")), ms); el.addEventListener(ok, () => { clearTimeout(t); res(); }, { once: true }); el.addEventListener("error", () => { clearTimeout(t); rej(new Error("media")); }, { once: true }); });
  const blobOf = (c) => new Promise((r) => c.toBlob(r, "image/webp", 0.86));

  async function videoCover(url) {
    const v = document.createElement("video"); v.muted = true; v.preload = "auto"; v.playsInline = true;
    try {
      const meta = wait(v, "loadedmetadata"); v.src = url; await meta;
      const dur = isFinite(v.duration) ? v.duration : 0, c = document.createElement("canvas"), k = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight, 1));
      c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k); if (!c.width) return { duration: dur };
      const x = c.getContext("2d", { willReadFrequently: true });
      for (const at of [0.1, 0.35, 0.6]) { // skip black openings
        const seek = wait(v, "seeked"); v.currentTime = Math.min(dur * at, at === 0.1 ? 8 : 1e9) || 0.01; await seek;
        x.drawImage(v, 0, 0, c.width, c.height); const d = x.getImageData(0, 0, c.width, c.height).data; let s = 0, n = 0;
        for (let i = 0; i < d.length; i += 4 * 97) { s += d[i] + d[i + 1] + d[i + 2]; n++; } if (s / n > 60) break;
      }
      return { duration: dur, blob: await blobOf(c) };
    } finally { v.removeAttribute("src"); v.load(); }
  }

  async function audioCover(url, bytes, name) { // a drawing of the sound itself, so two songs never look alike
    const a = new Audio(); a.preload = "metadata"; const meta = wait(a, "loadedmetadata"); a.src = url; await meta; const duration = isFinite(a.duration) ? a.duration : 0; a.removeAttribute("src");
    if (bytes > 60e6) return { duration };
    const buf = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(await (await fetch(url)).arrayBuffer());
    const W = 900, H = 560, N = 75, ch = buf.getChannelData(0), step = Math.max(1, Math.floor(ch.length / N)), P = [];
    for (let i = 0; i < N; i++) { let s = 0, n = 0; for (let j = i * step; j < Math.min(ch.length, (i + 1) * step); j += 7) { s += ch[j] * ch[j]; n++; } P.push(Math.sqrt(s / Math.max(1, n))); }
    const top = Math.max(...P, 1e-6); let hue = 0; for (const q of name) hue = (hue * 31 + q.charCodeAt(0)) % 360;
    const c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d");
    x.fillStyle = `hsl(${hue} 42% 90%)`; x.fillRect(0, 0, W, H); const w = (W - 96) / N;
    P.forEach((p, i) => { const h = 10 + (p / top) ** 0.8 * (H - 170); x.fillStyle = `hsl(${(hue + 200 + i * 0.7) % 360} 48% ${34 + 14 * (p / top)}%)`; x.fillRect(48 + i * w, H / 2 - h / 2, Math.max(3, w - 4), h); });
    return { duration, blob: await blobOf(c) };
  }

  async function cover(r) {
    try {
      const c = r.kind === "movie" ? await videoCover(r.file.url) : await audioCover(r.file.url, r.file.size, r.file.name), f = new FormData();
      if (c.blob) f.append("image", c.blob, "cover.webp"); if (c.duration) f.append("duration_ms", Math.round(c.duration * 1000));
      if (c.blob || c.duration) await call(`/assets/${r.asset_id}/cover`, f);
    } catch { /* this window can't play the format: the painted cover stays */ }
  }

  // ------------------------------------------------------------- adding
  async function addOne(file, pasted) {
    if (!KIND[extOf(file.name)]) return { error: "type", name: file.name };
    if (!file.size) return { error: "empty", name: file.name };
    try {
      let r;
      if (file.size > LIMIT) { const path = await pathOf(file); if (!path) return { error: "browser", name: file.name }; r = await call("/files/link", { path }); }
      else { const f = new FormData(); f.append("file", file, file.name); f.append("pasted", String(!!pasted)); r = await call("/files", f); }
      if (r.needs_cover) await cover(r);
      return r;
    } catch (e) { return { error: { 507: "disk", 415: "damaged" }[e.status] || "failed", name: file.name }; }
  }

  /** Add files one after another. each(result, index, total) runs after every file. */
  async function add(files, { pasted = false, each, start } = {}) {
    const out = []; for (let i = 0; i < files.length; i++) { start?.(i, files.length, files[i].name); const r = await addOne(files[i], pasted); out.push(r); await each?.(r, i, files.length); } return out;
  }

  function told(res) { // one plain sentence about what happened
    const n = (f) => res.filter(f).length, S = (k, one, many) => (k === 1 ? one : many.replace("#", k)), out = [], bad = res.filter((r) => r.error);
    const fresh = n((r) => !r.error && !r.duplicate), linked = n((r) => !r.error && !r.duplicate && r.file?.linked), back = n((r) => r.reconnected), dup = n((r) => r.duplicate && !r.reconnected);
    if (fresh) out.push(S(fresh, "Added 1 file", "Added # files") + (linked ? (fresh === 1 ? " as a link, because it's big" : `, ${linked} as ${linked === 1 ? "a link" : "links"} because of size`) : ""));
    if (back) out.push(S(back, "Reconnected 1 file", "Reconnected # files")); if (dup) out.push(S(dup, "1 was already saved", "# were already saved"));
    const why = { type: (b) => `${b.length === 1 ? `Aether can't add .${extOf(b[0].name) || "?"} files` : `${b.length} files have types Aether can't add`}`, browser: () => "Files over 100 MB can only be added in the Aether window, not in a browser tab", disk: () => "Not enough free disk space", damaged: (b) => `${b[0].name} looks damaged`, empty: (b) => `${b[0].name} is empty`, failed: (b) => `Couldn't add ${b.length === 1 ? b[0].name : b.length + " files"}` };
    for (const k in why) { const b = bad.filter((r) => r.error === k); if (b.length) out.push(why[k](b)); }
    return out.join(". ") + ".";
  }

  const hasFiles = (dt) => !!dt && [...(dt.types || [])].includes("Files");
  /** Every file in a drop, looking inside dropped folders. Call it at once: the browser clears drops. */
  async function fromDrop(dt) {
    const entries = [...(dt.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean), flat = [...dt.files];
    if (!entries.some((e) => e.isDirectory)) return flat;
    const out = [], walk = async (e) => { if (out.length >= 500 || e.name.startsWith(".")) return; if (e.isFile) { const f = await new Promise((r) => e.file(r, () => r(null))); if (f && KIND[extOf(f.name)]) out.push(f); } else { const rd = e.createReader(); for (;;) { const b = await new Promise((r) => rd.readEntries(r, () => r([]))); if (!b.length) break; for (const x of b) await walk(x); } } };
    for (const e of entries) await walk(e); return out;
  }

  /** Files on the clipboard (a screenshot, a copied picture, files copied in Explorer). */
  function fromPaste(e) {
    const t = e.target, typing = t?.closest?.("input, textarea, [contenteditable]"), f = [...(e.clipboardData?.files || [])];
    return f.length && !(typing && e.clipboardData.getData("text/plain")) ? f : [];
  }

  /** Watch the page for drops and pastes. onFiles(files, {x, y, pasted}). */
  function listen({ onFiles, blocked = () => false, label = "Drop to add to Aether" }) {
    const veil = document.createElement("div"); veil.className = "dropveil"; veil.hidden = true; veil.innerHTML = `<b></b><span>Pictures, video, audio, PDFs and documents</span>`; veil.firstChild.textContent = label; document.body.append(veil);
    let gone = 0; const show = (on) => { clearTimeout(gone); veil.hidden = !on; };
    addEventListener("dragover", (e) => { if (!hasFiles(e.dataTransfer) || blocked()) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; show(true); gone = setTimeout(() => show(false), 400); });
    addEventListener("drop", async (e) => { show(false); if (!hasFiles(e.dataTransfer)) return; e.preventDefault(); if (blocked()) return; const x = e.clientX, y = e.clientY, files = await fromDrop(e.dataTransfer); if (files.length) onFiles(files, { x, y, pasted: false }); });
    addEventListener("paste", (e) => { if (blocked()) return; const files = fromPaste(e); if (!files.length) return; e.preventDefault(); onFiles(files, { pasted: files.length === 1 && /^image\.\w+$/.test(files[0].name) }); });
  }

  /** Choose files with the system dialog. */
  function pick() { return new Promise((res) => { const i = document.createElement("input"); i.type = "file"; i.multiple = true; i.accept = Object.keys(KIND).map((e) => "." + e).join(","); i.onchange = () => res([...i.files]); i.oncancel = () => res([]); i.click(); }); }

  window.AetherFiles = { add, told, listen, pick, size, KIND };
})();
