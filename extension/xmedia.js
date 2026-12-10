// X posts: which pictures are really videos or GIFs, and where they play from. The page itself only
// holds a blob: stream, so this asks the public endpoint X's own embeds use (no login, no cookies).
// Videos are never downloaded: Aether keeps the poster and streams the MP4 when you press play.
// GIFs (X sends them as small silent MP4s) are downloaded so they loop offline like pictures.

const VIDEO_HOST = /^https:\/\/video\.twimg\.com\//;
export const MAX_LOOP_BYTES = 15 * 1024 * 1024;

/** [{kind: "video"|"gif", poster, url, duration_ms}] for a post id; [] when X doesn't say. */
export async function xMedia(tweetId) {
  if (!/^\d{1,25}$/.test(String(tweetId || ""))) return [];
  // the token X's embed code computes from the id (not a secret; it just has to match)
  const token = ((Number(tweetId) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
  try {
    const r = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&lang=en&token=${token}`,
      { credentials: "omit", referrerPolicy: "no-referrer" });
    if (!r.ok) return [];
    const j = await r.json();
    return (j.mediaDetails || []).flatMap((m) => {
      if (m.type !== "video" && m.type !== "animated_gif") return [];
      const mp4 = (m.video_info?.variants || [])
        .filter((v) => v.content_type === "video/mp4" && VIDEO_HOST.test(v.url || ""))
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));   // streaming: the best one X offers
      if (!mp4.length || !m.media_url_https) return [];
      return [{ kind: m.type === "video" ? "video" : "gif", poster: m.media_url_https, url: mp4[0].url,
                duration_ms: m.type === "video" ? (m.video_info?.duration_millis ?? null) : null }];
    });
  } catch {
    return [];
  }
}

/** Same picture, whatever size/format query X put on the URL. */
export const posterKey = (u) => {
  try { const x = new URL(u); return (x.origin + x.pathname).replace(/\.(jpe?g|png|webp)$/i, ""); } catch { return u; }
};

/** The media entry whose poster is this image group, if any. */
export const mediaFor = (media, group) => {
  const keys = new Set((group || []).map(posterKey));
  return (media || []).find((m) => keys.has(posterKey(m.poster))) || null;
};

/** The GIF's MP4, fetched without a referrer (X's video server refuses unknown ones). */
export async function fetchLoop(url) {
  if (!VIDEO_HOST.test(url || "")) return null;
  try {
    const r = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
    if (!r.ok) return null;
    const b = await r.blob();
    return b.size > 0 && b.size <= MAX_LOOP_BYTES ? new Blob([b], { type: "video/mp4" }) : null;
  } catch {
    return null;
  }
}
