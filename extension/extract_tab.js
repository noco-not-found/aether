// Shared by the popup and the right-click menu: run the page extractor inside a tab.
import { xMedia, mediaFor } from "./xmedia.js";
import { addIgMedia } from "./igmedia.js";

export async function extractTab(tab) {
  try {
    if (/^https?:\/\/([\w-]+\.)*youtube\.com\//.test(tab.url || "")) await exposeYouTubeData(tab.id);
    try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["lib/Readability.js"] }); } catch { /* optional */ }
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/extract.js"] });
    const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__aetherExtract() });
    if (result) {
      if (result.embed?.provider === "x") await addXMedia(result);
      if (result.embed?.provider === "instagram") await addIgMedia(tab.id, result);
      return result;
    }
  } catch (e) {
    console.warn("extract failed", e);
  }
  // chrome:// pages, the Web Store, PDF viewers etc. can't be scripted: save just the link
  return { original_url: tab.url, title: tab.title || tab.url, type: "page", text: "", text_source: "none", images: [], candidates: [], restricted: true };
}

// X: mark which pictures are video/GIF posters. A poster the page hadn't rendered yet is added, so the
// popup offers it like any picture (and unticking it skips the video, as with any picture).
async function addXMedia(r) {
  const media = await xMedia(r.embed.id);
  if (!media.length) return;
  r.images = r.images || [];
  for (const m of media) if (!r.images.some((g) => mediaFor([m], g))) r.images.push([m.poster]);
  r.media = media;
}

// YouTube keeps the clean title/channel/description in the player's data, which only the page's own
// JS world can read. Copy it into a DOM attribute (the DOM is shared with the extractor).
async function exposeYouTubeData(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        try {
          const pr = document.querySelector("#movie_player")?.getPlayerResponse?.() || window.ytInitialPlayerResponse;
          const d = pr?.videoDetails;
          document.documentElement.setAttribute(
            "data-aether-yt",
            d?.videoId ? JSON.stringify({ videoId: d.videoId, title: d.title || "", author: d.author || "", description: d.shortDescription || "" }) : ""
          );
        } catch { document.documentElement.setAttribute("data-aether-yt", ""); }
      },
    });
  } catch { /* DOM fallback in extract.js */ }
}

// Wikipedia only: { url, section } deep link to the section (and exact words) holding an image or
// a selection, or null elsewhere. The extractor must already be injected (extractTab does that).
export async function locateInTab(tabId, args) {
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [args],
      func: (a) => (window.__aetherLocate ? window.__aetherLocate(a) : null),
    });
    return result && result.url ? result : null;
  } catch { return null; }
}

// pixiv: { original_url, title, author, type, image } of the artwork a right-clicked picture belongs to, else null.
export async function artworkInTab(tabId, src) {
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId }, args: [src], func: (u) => window.__aetherArtwork?.(u) ?? null });
    return result?.original_url ? result : null;
  } catch { return null; }
}

// [bestUrl, ...fallbacks] for one image URL (full-size Wikimedia / X / Pinterest / Tumblr variants).
export async function upgradeImage(tabId, url) {
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [url],
      func: (u) => (window.__aetherUpgrade ? window.__aetherUpgrade(u) : [u]),
    });
    if (Array.isArray(result) && result.length) return result;
  } catch { /* fall through */ }
  return [url];
}
