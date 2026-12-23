// The embed page's shape, as Instagram served it in December 2026 (trimmed to the fields used).
import test from "node:test";
import assert from "node:assert/strict";
import { parseEmbed, applyEmbed, igCode } from "../../extension/igmedia.js";

const IMG = "https://instagram.fdel29-1.fna.fbcdn.net/v/t51/";
const page = (media) => `<html><script>s.handle({"x":[{"contextJSON":${JSON.stringify(JSON.stringify({ context: {}, gql_data: { shortcode_media: media } }))}}]})</script></html>`;
const caption = (t) => ({ edges: t ? [{ node: { text: t } }] : [] });
const reel = { shortcode: "C6yecLwLcVP", is_video: true, display_url: IMG + "cover.jpg?oe=1", video_duration: 30.04,
  video_url: "https://instagram.fdel29-1.fna.fbcdn.net/o1/a.mp4", owner: { username: "yungkhan" },
  edge_media_to_caption: caption('Say \\"hi\\" \u{1F525}\nsecond line') };
const base = () => ({ original_url: "https://www.instagram.com/reel/C6yecLwLcVP/", type: "post", title: "x", author: "", text: "",
  text_source: "none", images: [["wrong.jpg"]], embed: { provider: "instagram", id: "reel/C6yecLwLcVP" } });

test("reel: cover, caption, length and a stable reference instead of the expiring link", () => {
  const r = applyEmbed(base(), parseEmbed(page(reel), "C6yecLwLcVP"));
  assert.equal(r.type, "video");
  assert.equal(r.author, "yungkhan");
  assert.equal(r.text, reel.edge_media_to_caption.edges[0].node.text);
  assert.equal(r.title, r.text.split("\n")[0]);
  assert.deepEqual(r.images, [[reel.display_url]]);
  assert.deepEqual(r.media, [{ kind: "video", poster: reel.display_url, url: "instagram:C6yecLwLcVP:0", duration_ms: 30040 }]);
});

test("carousel: every slide, videos keep their slide number", () => {
  const kids = [false, true].map((v, i) => ({ node: { is_video: v, display_url: `${IMG}${i}.jpg` } }));
  const r = applyEmbed(base(), parseEmbed(page({ shortcode: "Abc123", owner: { username: "a" }, edge_media_to_caption: caption(""), edge_sidecar_to_children: { edges: kids } }), "Abc123"));
  assert.equal(r.type, "post");
  assert.equal(r.title, "a on Instagram");
  assert.equal(r.images.length, 2);
  assert.deepEqual(r.media.map((m) => m.url), ["instagram:Abc123:1"]);
});

test("a private or changed page keeps what the extractor found; a selection stays the text", () => {
  assert.equal(parseEmbed("<html>log in</html>", "C6yecLwLcVP"), null);
  assert.equal(parseEmbed(page(reel), "Other12"), null);
  assert.deepEqual(applyEmbed(base(), null), base());
  const r = applyEmbed({ ...base(), text: "picked", text_source: "selection" }, parseEmbed(page(reel), "C6yecLwLcVP"));
  assert.equal(r.text, "picked");
  assert.equal(igCode("reel/C6yecLwLcVP"), "C6yecLwLcVP");
  assert.equal(igCode("reel/../../x"), null);
});
