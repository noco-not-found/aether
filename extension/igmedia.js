// Instagram posts, reels and carousels. The page itself is no help: its markup has no article or
// caption hooks, the video is a blob: stream without a poster, and after clicking around the og: tags
// still describe the page opened first. So this reads the public embed page (what other sites show when
// they embed a post; no login, no cookies). Videos are never downloaded. Instagram's video links expire
// within about a day, so Aether stores "instagram:<code>:<slide>" and asks for a fresh link on play.

export const igCode = (embedId) => String(embedId || "").match(/^(?:p|reel|tv)\/([\w-]{5,40})$/)?.[1] || null;

const IMAGE_HOST = /^https:\/\/([\w-]+\.)*(cdninstagram\.com|fbcdn\.net)\//;

/** { author, text, slides: [{kind: "video"|"image", poster, url, duration_ms}] } from an embed page, or null. */
export function parseEmbed(html, code) {
  try {
    const m = String(html || "").match(/"contextJSON":("(?:[^"\\]|\\.)*")/);
    const gql = m && JSON.parse(JSON.parse(m[1]))?.gql_data;
    const post = gql?.shortcode_media || gql?.xdt_shortcode_media;
    if (!post || post.shortcode !== code) return null;
    const kids = (post.edge_sidecar_to_children?.edges || []).map((e) => e.node);
    const slides = (kids.length ? kids : [post]).flatMap((n, i) => {
      if (!IMAGE_HOST.test(n?.display_url || "")) return [];
      const video = n.is_video === true;
      return [{ kind: video ? "video" : "image", poster: n.display_url, url: video ? `instagram:${code}:${i}` : null,
                duration_ms: video && n.video_duration > 0 ? Math.round(n.video_duration * 1000) : null }];
    });
    if (!slides.length) return null;
    return { author: post.owner?.username || "", text: post.edge_media_to_caption?.edges?.[0]?.node?.text || "",
             video: !kids.length && post.is_video === true, slides };
  } catch {
    return null;
  }
}

/** Fill in an extracted Instagram page from its embed data. A selection the user made stays the text. */
export function applyEmbed(r, info) {
  if (!info) return r;
  const line = info.text.split("\n").map((s) => s.trim()).find(Boolean) || "";
  r.author = info.author || r.author;
  r.title = (line || `${r.author} on Instagram`).slice(0, 100);
  if (info.video) r.type = "video";
  if (r.text_source !== "selection") {
    r.text = info.text;
    r.text_source = info.text ? "page" : "none";
  }
  r.images = info.slides.map((s) => [s.poster]);
  r.media = info.slides.filter((s) => s.kind === "video");
  return r;
}

export async function addIgMedia(tabId, r) {
  const code = igCode(r.embed?.id);
  if (!code) return;
  const path = `/p/${code}/embed/captioned/`;
  let info = null;
  try { // from the page: same site, so Instagram answers with the full data
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId }, args: [path],
      func: async (p) => { try { const x = await fetch(p, { credentials: "omit" }); return x.ok ? await x.text() : null; } catch { return null; } },
    });
    info = parseEmbed(result, code);
  } catch { /* try from here */ }
  if (!info) {
    try {
      const x = await fetch(`https://www.instagram.com${path}`, { credentials: "omit" });
      if (x.ok) info = parseEmbed(await x.text(), code);
    } catch { /* keep what the page gave us */ }
  }
  applyEmbed(r, info);
}
