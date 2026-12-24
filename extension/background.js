// Service worker: right-click menu, image download, multipart upload, offline queue.
// Work lives here (not in the popup) so a capture survives the popup closing mid-save.
import { getConfig, postCapture, version } from "./api.js";
import * as queue from "./queue.js";
import { extractTab, upgradeImage, locateInTab, artworkInTab } from "./extract_tab.js";
import { mediaFor, fetchLoop } from "./xmedia.js";

const MAX_IMAGES = 8;
const MAX_BYTES = 30 * 1024 * 1024;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "moment") {       // from content/youtube.js
    saveMoment(sender.tab, msg).then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }
  if (msg?.type === "moment-info") {  // read the video when the card opens: you may have moved on by the time you save
    extractTab(sender.tab).then(({ title, author, text, images, embed }) => sendResponse({ title, author, text, images, id: embed?.id })).catch(() => sendResponse(null));
    return true;
  }
  if (msg?.type === "grab-moment") {  // from the popup
    grabMoment(msg.tabId).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  if (msg?.type === "save") {
    handleSave(msg).then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }
  if (msg?.type === "drain") {
    drainQueue().then(() => queue.count()).then((n) => sendResponse({ queued: n }));
    return true;
  }
});

chrome.alarms.create("drain", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => a.name === "drain" && drainQueue());
chrome.runtime.onStartup.addListener(drainQueue);
// pixiv's image server answers only requests that say they come from pixiv, which an extension can't set on
// fetch. This adds it to the extension's own requests (this extension as the asker): the pages you browse are untouched.
const pixivReady = chrome.declarativeNetRequest.updateSessionRules({
  removeRuleIds: [1],
  addRules: [{ id: 1, action: { type: "modifyHeaders", requestHeaders: [{ header: "referer", operation: "set", value: "https://www.pixiv.net/" }] },
    condition: { requestDomains: ["pximg.net"], initiatorDomains: [chrome.runtime.id], resourceTypes: ["xmlhttprequest", "image", "other"] } }],
}).catch((e) => console.warn("pixiv rule", e));

chrome.runtime.onInstalled.addListener(() => { setupMenus(); drainQueue(); readyOpenTabs(); });
chrome.commands.onCommand.addListener((cmd, tab) => { if (cmd === "save-moment" && tab?.id != null) grabMoment(tab.id).catch(() => toast(tab.id, "Moments work on YouTube videos.", "bad")); });

// ----------------------------------------------------------- YouTube moments
const isYouTube = (url) => /^https?:\/\/([\w-]+\.)*youtube\.com\//.test(url || "");
const momentScript = (tabId) => chrome.scripting.executeScript({ target: { tabId }, files: ["content/youtube.js"] });
// pages that were already open when the extension was installed or updated
async function readyOpenTabs() { for (const t of await chrome.tabs.query({ url: "*://*.youtube.com/*" })) momentScript(t.id).catch(() => {}); }
async function grabMoment(tabId) {
  if (!isYouTube((await chrome.tabs.get(tabId)).url)) throw new Error("not YouTube");
  await momentScript(tabId);          // does nothing if it is already there
  await chrome.tabs.sendMessage(tabId, { type: "grab" });
}
/** One second of a video: the video itself (as always, from `info`) plus the frame, note and tags of the moment. */
async function saveMoment(tab, { id, at, frame, note, tags, info }) {
  if (!(await getConfig()).token) return { ok: false, error: "Click the Aether toolbar icon and paste your token first." };
  const meta = { original_url: `https://www.youtube.com/watch?v=${id}`, type: "video", moment_s: at, note: note || null, tags: tags || [],
    embed: { provider: "youtube", id }, asset_kinds: [], asset_srcs: [], asset_media: [], asset_durations: [], captured_at: Math.floor(Date.now() / 1000) };
  const v = await version();            // an app from before moments would file the frame as a second picture of the video
  if (v && (v[0] < 1 || (v[0] === 1 && v[1] < 4))) return { ok: false, error: "Moments need Aether 1.4 or newer. Update the app first." };
  let x = info;
  if (x?.id !== id) { x = await extractTab(tab); x.id = x.embed?.id; }
  if (x.id !== id) return { ok: false, error: "The video changed. Try again." };
  const got = await collectFiles(tab.id, { images: x.images, type: "video", autoShot: false });
  if (frame) { got.files.push({ blob: await (await fetch(frame)).blob(), name: "frame.jpg" }); got.kinds.push("frame"); got.srcs.push(""); got.media.push(null); got.durations.push(null); }
  return send({ ...meta, title: x.title || null, author: x.author || null, text: x.text || null,
    asset_kinds: got.kinds, asset_srcs: got.srcs, asset_media: got.media, asset_durations: got.durations }, got.files);
}

// ------------------------------------------------------------ right-click
function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    const entries = [
      ["aether-image", "Save image to Aether", ["image"]],
      ["aether-selection", "Save selection to Aether", ["selection"]],
      ["aether-link", "Save link to Aether", ["link"]],
      ["aether-page", "Save page to Aether", ["page"]],
      ["case-image", "Save image to Case Board", ["image"]],
      ["case-selection", "Save selection to Case Board", ["selection"]],
      ["case-link", "Save link to Case Board", ["link"]],
      ["case-page", "Save page to Case Board", ["page"]],
    ];
    for (const [id, title, contexts] of entries) chrome.contextMenus.create({ id, title, contexts });
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id != null) saveFromMenu(info, tab).catch((e) => toast(tab.id, String(e?.message || e), "bad"));
});

async function saveFromMenu(info, tab) {
  const { token } = await getConfig();
  if (!token) return toast(tab.id, "Click the Aether toolbar icon and paste your token first.", "bad");

  const x = await extractTab(tab);
  const sel = (info.selectionText || "").trim();
  const p = { ...x, tags: [], note: "", screenshot: false };
  const toCase = String(info.menuItemId).startsWith("case-");
  if (toCase) p.target = "case";

  switch (String(info.menuItemId).replace(/^case-/, "aether-")) {
    case "aether-image": {
      const art = info.srcUrl ? await artworkInTab(tab.id, info.srcUrl) : null;   // pixiv, also from a feed or a profile
      const group = art ? art.image : info.srcUrl ? await upgradeImage(tab.id, info.srcUrl) : [];
      p.images = group.length ? [group] : [];
      p.text = sel; // an image save never drags the whole article along
      p.autoShot = false;
      if (info.srcUrl) await deepLink(p, tab, { src: info.srcUrl }); // Wikipedia: link to the spot, not the page
      if (art) Object.assign(p, { original_url: art.original_url, title: art.title, author: art.author, type: art.type, embed: null });
      else if (x.known_host && !x.adapter && group.length && !toCase) {
        // A feed or timeline (X home, Pinterest board...): the page URL would merge every image
        // saved from it into one item, so the image becomes its own item and remembers the page.
        p.original_url = group[0];
        p.type = "image";
        p.title = sel || `Image from ${new URL(tab.url).hostname.replace(/^www\./, "")}`;
        p.author = "";
        p.embed = null;
        p.note = `From ${tab.url}`;
      }
      break;
    }
    case "aether-selection":
      p.text = sel || x.text; // the quote itself, not the page around it
      p.images = [];
      p.autoShot = false;
      if (sel) await deepLink(p, tab, { quote: sel });
      break;
    case "aether-link":
      Object.assign(p, { original_url: info.linkUrl, type: "page", title: sel || info.linkUrl, author: "", text: "", images: [], embed: null, autoShot: false });
      break;
    default: // whole page: identical to the popup's defaults
      p.autoShot = true;
  }

  if (!/^https?:\/\//i.test(p.original_url || "")) return toast(tab.id, "Aether can only save web pages.", "bad");
  const res = await handleSave({ tabId: tab.id, payload: p });
  if (res.ok) toast(tab.id, toCase ? "Saved to the Case Board inbox" : res.duplicate ? "Already in Aether: updated" : "Saved to Aether", "ok");
  else if (res.queued) toast(tab.id, "Aether is offline: queued, it will save when the engine starts", "warn");
  else toast(tab.id, res.error || "Save failed", "bad");
}

// Wikipedia: point the item at the section (and the exact words) it came from.
async function deepLink(p, tab, args) {
  const loc = await locateInTab(tab.id, args);
  if (!loc) return;
  p.original_url = loc.url;
  if (loc.section && p.title && !p.title.includes(" › ")) p.title = `${p.title} › ${loc.section}`;
}

// A small confirmation in the page itself (right-click has no popup to show a result in).
async function toast(tabId, message, kind) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      args: [message, kind],
      func: (msg, k) => {
        const id = "__aether_toast";
        document.getElementById(id)?.remove();
        const el = document.createElement("div");
        el.id = id;
        el.setAttribute("role", "status");
        el.textContent = msg;
        const bg = { ok: "#166534", warn: "#92400e", bad: "#991b1b" }[k] || "#1f2937";
        el.style.cssText = "position:fixed;z-index:2147483647;right:18px;bottom:18px;max-width:340px;padding:10px 14px;" +
          "border-radius:10px;font:13px/1.4 system-ui,sans-serif;color:#fff;box-shadow:0 8px 30px rgba(0,0,0,.35);" +
          `background:${bg};opacity:0;transition:opacity .15s`;
        document.documentElement.appendChild(el);
        setTimeout(() => (el.style.opacity = "1"), 10);
        setTimeout(() => { el.style.opacity = "0"; setTimeout(() => el.remove(), 250); }, 2800);
      },
    });
  } catch { /* pages that can't be scripted just don't get a toast */ }
}

// ---------------------------------------------------------------- saving
async function handleSave({ tabId, payload: p }) {
  const { files, kinds, srcs, media, durations } = await collectFiles(tabId, p);
  const meta = {
    original_url: p.original_url,
    type: p.type || "page",
    title: p.title || null,
    author: p.author || null,
    text: p.text || null,
    note: p.note || null,
    tags: p.tags || [],
    embed: p.embed || null,
    asset_kinds: kinds,
    asset_srcs: srcs,
    asset_media: media,
    asset_durations: durations,
    captured_at: Math.floor(Date.now() / 1000),
  };
  if (p.target === "case") meta.target = "case";
  return send(meta, files);
}

async function send(meta, files) {
  try {
    const r = await postCapture(meta, files);
    if (r.ok) return { ok: true, ...(await r.json()) };
    if (r.status === 401) return { ok: false, error: "Wrong token. Open the Aether UI → Extension setup and paste it again." };
    if (r.status >= 500) throw new Error(`engine error ${r.status}`);
    return { ok: false, error: `Rejected (${r.status}): ${(await r.text()).slice(0, 160)}` };
  } catch (_e) {
    // engine not running (or crashed): keep the capture and retry later
    await queue.add({ meta, files });
    await updateBadge();
    return { ok: false, queued: true };
  }
}

async function drainQueue() {
  if (drainQueue.busy) return;
  drainQueue.busy = true;
  try {
    for (const entry of await queue.all()) {
      try {
        const r = await postCapture(entry.meta, entry.files);
        if (r.ok || (r.status >= 400 && r.status < 500 && r.status !== 401)) await queue.remove(entry.id);
        else break; // 401 or 5xx: try again next time
      } catch (_e) {
        break; // engine still offline
      }
    }
  } finally {
    drainQueue.busy = false;
    await updateBadge();
  }
}

async function updateBadge() {
  const n = await queue.count().catch(() => 0);
  await chrome.action.setBadgeText({ text: n ? String(n) : "" });
  await chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
}

// ---------------------------------------------------------------- images
async function collectFiles(tabId, p) {
  const files = [], kinds = [], srcs = [], media = [], durations = [];
  const add = (blob, name, kind, src, mediaUrl = null, ms = null) => {
    files.push({ blob, name }); kinds.push(kind); srcs.push(src); media.push(mediaUrl); durations.push(ms);
  };
  for (const group of (p.images || []).slice(0, MAX_IMAGES)) {
    const m = mediaFor(p.media, group);  // this picture is the poster of an X/Instagram video or an X GIF
    for (const url of group) {
      const blob = await fetchImage(tabId, url);
      if (!blob) continue;
      const name = `img${files.length}.${extFor(blob.type)}`;
      if (m?.kind === "video") add(blob, name, "video", url, m.url, m.duration_ms);
      else if (m?.kind === "gif") {
        add(blob, name, "gif", url);
        const loop = p.target === "case" ? null : await fetchLoop(m.url);  // the inbox keeps pictures only
        if (loop) add(loop, `loop${files.length}.mp4`, "loop", m.url);
      } else add(blob, name, "image", url);
      break;
    }
  }
  // A screenshot is the safety net when image download failed. It is skipped when the user
  // deliberately picked no image (autoShot === false) and for pages that aren't posts/videos/images.
  const wantShot = p.screenshot || (files.length === 0 && p.autoShot !== false && ["video", "post", "image"].includes(p.type));
  if (wantShot && !p.restricted) {
    try {
      const tab = await chrome.tabs.get(tabId);
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 85 });
      add(await (await fetch(dataUrl)).blob(), "screenshot.jpg", "screenshot", "");
    } catch (_e) { /* tab not capturable (e.g. not focused) */ }
  }
  return { files, kinds, srcs, media, durations };
}

const extFor = (type) => ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[type] || "img");

// 1) fetch inside the page (right origin + cookies, works for signed CDN URLs)
// 2) fall back to the service worker (host permission bypasses CORS; no page cookies)
async function fetchImage(tabId, url) {
  if (!/^https:\/\/[\w.-]*\.pximg\.net\//.test(url)) try {   // pixiv never lets its own page read a picture
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [url, MAX_BYTES],
      func: async (u, max) => {
        try {
          const r = await fetch(u);
          if (!r.ok) return null;
          const b = await r.blob();
          if (!b.type.startsWith("image/") || b.size > max) return null;
          return await new Promise((res, rej) => {
            const fr = new FileReader();
            fr.onload = () => res(fr.result);
            fr.onerror = rej;
            fr.readAsDataURL(b);
          });
        } catch (_e) { return null; }
      },
    });
    if (result) return await (await fetch(result)).blob();
  } catch (_e) { /* fall through */ }
  try {
    await pixivReady;
    const r = await fetch(url, { credentials: "omit" });
    if (!r.ok) return null;
    const b = await r.blob();
    return b.type.startsWith("image/") && b.size <= MAX_BYTES ? b : null;
  } catch (_e) {
    return null;
  }
}
