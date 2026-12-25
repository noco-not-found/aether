import io
import json
import re
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from engine.main import create_app  # noqa: E402
from engine.urls import canonicalize, detect_source  # noqa: E402


def png(color=(200, 30, 30), size=(400, 300)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, "PNG")
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path):
    app = create_app(tmp_path)
    with TestClient(app, base_url="http://127.0.0.1:47821") as c:
        c.headers.update({"X-Aether-Token": app.state.token})
        yield c


def capture(client, url="https://example.com/post?utm_source=x", title="Moody blue UI study",
            tags=(), img=None, **extra):
    meta = {"original_url": url, "type": "article", "title": title, "text": "dark interface study",
            "tags": list(tags), "asset_kinds": ["image"], "asset_srcs": ["https://cdn/x.png"], **extra}
    files = [("files", ("a.png", img or png(), "image/png"))]
    return client.post("/api/capture", data={"meta": json.dumps(meta)}, files=files)


# ---------------------------------------------------------------- security
def test_health_is_open_but_api_needs_token(client):
    assert client.get("/api/health", headers={"X-Aether-Token": ""}).status_code == 200
    assert client.get("/api/items", headers={"X-Aether-Token": "nope"}).status_code == 401
    assert client.get("/api/items", headers={"X-Aether-Token": ""}).status_code == 401


def test_foreign_host_header_is_rejected(client):
    # DNS rebinding: attacker.example resolves to 127.0.0.1 but keeps its own Host header
    assert client.get("/api/health", headers={"Host": "attacker.example"}).status_code == 403


def test_ui_index_injects_token(client):
    r = client.get("/")
    assert r.status_code == 200
    assert client.app.state.token in r.text
    assert "frame-ancestors" in r.headers["content-security-policy"]


# ----------------------------------------------------------------- capture
def test_capture_search_tag_delete_roundtrip(client):
    r = capture(client, tags=["Design Inspo"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["duplicate"] is False and body["new_assets"] == 1

    listing = client.get("/api/items", params={"q": "moody"}).json()
    assert listing["total"] == 1
    card = listing["items"][0]
    assert card["thumb"] and card["w"] and card["h"] and card["color"]
    names = {t["name"] for t in card["tags"]}
    assert {"design inspo", "web", "article"} <= names

    thumb = client.get(card["thumb"])
    assert thumb.status_code == 200 and thumb.headers["content-type"] == "image/webp"

    # prefix search + tag filter
    assert client.get("/api/items", params={"q": "interf"}).json()["total"] == 1
    assert client.get("/api/items", params={"tag": "design inspo"}).json()["total"] == 1
    assert client.get("/api/items", params={"tag": ["design inspo", "nope"]}).json()["total"] == 0

    # tags are searchable through FTS too
    client.patch(f"/api/items/{body['id']}", json={"add_tags": ["#Vaporwave"], "note": "revisit"})
    assert client.get("/api/items", params={"q": "vaporwave"}).json()["total"] == 1
    detail = client.get(f"/api/items/{body['id']}").json()
    assert detail["note"] == "revisit" and detail["assets"][0]["url"].startswith("/files/originals/")

    assert client.delete(f"/api/items/{body['id']}").status_code == 200
    assert client.get("/api/items").json()["total"] == 0
    assert client.get("/api/tags").json() == []
    assert client.get(card["thumb"]).status_code == 404


def test_resaving_same_page_dedups(client):
    first = capture(client, url="https://example.com/post?utm_source=x").json()
    second = capture(client, url="https://www.example.com/post/?fbclid=zzz", tags=["later"]).json()
    assert second["id"] == first["id"] and second["duplicate"] is True
    assert second["new_assets"] == 0  # identical image bytes are not stored twice
    assert client.get("/api/items").json()["total"] == 1
    assert client.get("/api/items", params={"tag": "later"}).json()["total"] == 1

    # a different image on the same item *is* added
    third = capture(client, url="https://example.com/post", img=png((10, 200, 10))).json()
    assert third["new_assets"] == 1
    assert len(client.get(f"/api/items/{first['id']}").json()["assets"]) == 2


def test_junk_uploads_are_ignored(client):
    meta = {"original_url": "https://example.com/a", "type": "page", "title": "no image"}
    files = [("files", ("x.png", b"not an image", "image/png")),
             ("files", ("tiny.png", png(size=(8, 8)), "image/png"))]
    r = client.post("/api/capture", data={"meta": json.dumps(meta)}, files=files)
    assert r.status_code == 200 and r.json()["new_assets"] == 0
    assert client.get("/api/items").json()["items"][0]["thumb"] is None


def test_bad_meta_is_rejected(client):
    r = client.post("/api/capture", data={"meta": json.dumps({"original_url": "javascript:alert(1)"})})
    assert r.status_code == 422
    r = client.post("/api/capture", data={"meta": "{}"})
    assert r.status_code == 422


def test_bulk_tag_and_delete(client):
    ids = [capture(client, url=f"https://example.com/{i}", img=png((i * 40, 0, 0))).json()["id"] for i in range(3)]
    client.post("/api/items/bulk", json={"ids": ids, "add_tags": ["batch"]})
    assert client.get("/api/items", params={"tag": "batch"}).json()["total"] == 3
    client.post("/api/items/bulk", json={"ids": ids[:2], "delete": True})
    assert client.get("/api/items").json()["total"] == 1


# -------------------------------------------------------------------- jobs
def test_ocr_jobs_are_queued_and_settle(client):
    capture(client)
    deadline = time.time() + 10
    while time.time() < deadline:
        jobs = client.get("/api/stats").json()["jobs"]
        if jobs and not (jobs.get("pending") or jobs.get("running")):
            break
        time.sleep(0.2)
    # 'skipped' when rapidocr is not installed, 'done' when it is
    assert set(jobs) <= {"done", "skipped"}, jobs


def test_running_jobs_are_recovered_after_a_crash(tmp_path):
    app = create_app(tmp_path)
    with app.state.db.tx() as c:
        iid = c.execute(
            "INSERT INTO items(url_canonical, original_url, source, type, created_at, updated_at) "
            "VALUES ('https://a.b/c','https://a.b/c','web','page',1,1)").lastrowid
        aid = c.execute(
            "INSERT INTO assets(item_id, path, thumb, sha256) VALUES (?, 'x', 'x', 'abc')", (iid,)).lastrowid
        c.execute("INSERT INTO jobs(type, item_id, asset_id, status, attempts, created_at) "
                  "VALUES ('ocr', ?, ?, 'running', 1, 1)", (iid, aid))
    app.state.worker.recover()
    status = app.state.db.conn().execute("SELECT status FROM jobs").fetchone()[0]
    assert status == "pending"


# --------------------------------------------------------------------- urls
@pytest.mark.parametrize("a,b", [
    ("https://youtu.be/dQw4w9WgXcQ?si=abc", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s&feature=share"),
    ("https://youtube.com/shorts/dQw4w9WgXcQ", "https://m.youtube.com/watch?v=dQw4w9WgXcQ"),
    ("https://twitter.com/jack/status/20?s=20", "https://x.com/jack/status/20"),
    ("https://www.instagram.com/someone/reel/Cabc123/?igsh=zzz", "https://instagram.com/reel/Cabc123"),
    ("https://in.pinterest.com/pin/123456/", "https://www.pinterest.com/pin/123456/?utm_medium=x"),
    ("https://en.m.wikipedia.org/wiki/Cat#History", "https://en.wikipedia.org/wiki/Cat?oldid=5#History"),
    ("https://blog.example.com/a/?utm_campaign=1&id=7", "http://www.blog.example.com/a?id=7&fbclid=2"),
])
def test_canonicalize_merges_equivalent_urls(a, b):
    assert canonicalize(a) == canonicalize(b)


def test_canonicalize_keeps_distinct_pages_apart():
    assert canonicalize("https://example.com/a?id=1") != canonicalize("https://example.com/a?id=2")
    assert canonicalize("https://x.com/a/status/1") != canonicalize("https://x.com/a/status/2")


def test_wikipedia_fragment_is_part_of_identity():
    """#Section and the text directive say where an image/quote came from: different spots, different items."""
    base = "https://en.wikipedia.org/wiki/Cat"
    whole = canonicalize(base)
    history = canonicalize(base + "#History")
    quote = canonicalize(base + "#History:~:text=Cats%20are%20small")
    assert whole == base
    assert history == base + "#History"
    assert quote == base + "#History:~:text=Cats%20are%20small"
    assert len({whole, history, quote}) == 3
    # other sites still ignore fragments
    assert canonicalize("https://example.com/a#x") == canonicalize("https://example.com/a")


def test_detect_source():
    assert detect_source("https://www.youtube.com/watch?v=x") == "youtube"
    assert detect_source("https://mobile.twitter.com/a") == "x"
    assert detect_source("https://someone.tumblr.com/post/1") == "tumblr"
    assert detect_source("https://pinterest.co.uk/pin/1") == "pinterest"
    assert detect_source("https://news.ycombinator.com") == "web"


# ------------------------------------------------------- tags & hand-drawn links
def test_tags_never_start_with_a_hash(client):
    item = capture(client, tags=["#Ramen", "# #  spicy   food"]).json()["id"]
    names = {t["name"] for t in client.get(f"/api/items/{item}").json()["tags"]}
    assert {"ramen", "spicy food"} <= names and not any(n.startswith("#") for n in names)
    client.patch(f"/api/items/{item}", json={"add_tags": ["##todo", "#"]})
    names = {t["name"] for t in client.get(f"/api/items/{item}").json()["tags"]}
    assert "todo" in names and "" not in names and not any(n.startswith("#") for n in names)


def test_old_hash_tags_are_renamed_or_merged_on_start(tmp_path):
    from engine.db import DB
    app = create_app(tmp_path)
    with TestClient(app, base_url="http://127.0.0.1:47821") as c:
        c.headers.update({"X-Aether-Token": app.state.token})
        a = capture(c, url="https://e.com/a", tags=["ramen"]).json()["id"]
        b = capture(c, url="https://e.com/b").json()["id"]
    db = DB(next(tmp_path.rglob("*.db")))
    with db.tx() as conn:   # what an older version could have stored
        conn.execute("INSERT INTO tags(name) VALUES ('#ramen'), ('#solo')")
        for tid, item in ((conn.execute("SELECT id FROM tags WHERE name='#ramen'").fetchone()[0], b),
                          (conn.execute("SELECT id FROM tags WHERE name='#solo'").fetchone()[0], a)):
            conn.execute("INSERT INTO item_tags(item_id, tag_id, origin) VALUES (?,?, 'manual')", (item, tid))
    app = create_app(tmp_path)
    with TestClient(app, base_url="http://127.0.0.1:47821") as c:
        c.headers.update({"X-Aether-Token": app.state.token})
        tags = {t["name"]: t["count"] for t in c.get("/api/tags").json()}
    assert tags.get("ramen") == 2 and tags.get("solo") == 1 and not any(n.startswith("#") for n in tags)


def test_hand_drawn_links_are_one_way_and_go_with_their_items(client):
    a = capture(client, url="https://e.com/a", title="A").json()["id"]
    b = capture(client, url="https://e.com/b", title="B").json()["id"]
    cc = capture(client, url="https://e.com/c", title="C").json()["id"]
    assert client.post("/api/links", json={"src": a, "dst": b}).json()["created"] is True
    assert client.post("/api/links", json={"src": a, "dst": b}).json()["created"] is False
    assert client.post("/api/links", json={"src": b, "dst": cc}).status_code == 200
    assert client.post("/api/links", json={"src": a, "dst": a}).status_code == 400
    assert client.post("/api/links", json={"src": a, "dst": 9999}).status_code == 404
    item_b = client.get(f"/api/items/{b}").json()
    assert [x["title"] for x in item_b["linked_from"]] == ["A"] and [x["title"] for x in item_b["links_to"]] == ["C"]
    g = client.get("/api/graph").json()
    ix = {n["id"]: i for i, n in enumerate(g["nodes"])}
    assert sorted(map(tuple, g["manual"])) == sorted([(ix[a], ix[b]), (ix[b], ix[cc])])
    assert client.delete("/api/links", params={"src": b, "dst": a}).status_code == 404   # direction matters
    assert client.delete("/api/links", params={"src": a, "dst": b}).status_code == 200
    client.delete(f"/api/items/{cc}")
    assert client.get(f"/api/items/{b}").json()["links_to"] == [] and client.get("/api/graph").json()["manual"] == []


# ---------------------------------------------------------- background mode (packaged app)
def test_background_mode_saves_now_and_does_heavy_work_when_a_window_returns(tmp_path, monkeypatch):
    import engine.main as main_mod
    monkeypatch.setattr(main_mod, "AWAY_AFTER", 0)          # no window -> away immediately
    app = create_app(tmp_path, background_mode=True)
    with TestClient(app, base_url="http://127.0.0.1:47821") as c:
        c.headers.update({"X-Aether-Token": app.state.token})
        assert capture(c).status_code == 200                 # the extension can still save
        time.sleep(1.0)
        jobs = c.get("/api/stats").json()["jobs"]
        assert jobs.get("pending") == 1, jobs                # OCR waits while nobody is looking
        assert app.state.worker._unloaded
        monkeypatch.setattr(main_mod, "AWAY_AFTER", 3600)
        assert c.post("/api/presence", headers={"X-Aether-Client": "ui"}).json()["background"] is False
        deadline = time.time() + 10
        while time.time() < deadline:
            jobs = c.get("/api/stats").json()["jobs"]
            if not (jobs.get("pending") or jobs.get("running")):
                break
            time.sleep(0.2)
        assert set(jobs) <= {"done", "skipped"}, jobs


def test_app_endpoints_outside_the_packaged_app(client):
    info = client.get("/api/app").json()
    assert info["packaged"] is False and info["can_quit"] is False and info["version"]
    assert client.post("/api/app", json={"start_at_login": True}).status_code == 409
    assert client.post("/api/app/quit").status_code == 409
    assert client.get("/api/health").json()["app"] == "aether"


def test_graph_links_can_be_selected_and_deleted_of_every_kind(client):
    """Arrows are deleted; similarity / tag links are hidden for good (until restored)."""
    ids = [capture(client, url=f"https://e.com/{i}", title=f"T{i}", tags=["pair"] if i < 2 else []).json()["id"] for i in range(3)]
    a, b, c3 = ids
    client.post("/api/links", json={"src": a, "dst": c3})
    g = client.get("/api/graph").json()
    ix = {n["id"]: i for i, n in enumerate(g["nodes"])}
    assert [ix[a], ix[b], "pair"] in g["tagged"] or [ix[b], ix[a], "pair"] in g["tagged"]
    r = client.post("/api/links/remove", json={"links": [
        {"kind": "man", "src": a, "dst": c3}, {"kind": "tag", "src": b, "dst": a, "tag": "pair"}]}).json()
    assert r == {"deleted": 1, "hidden": 1}
    g = client.get("/api/graph").json()
    assert g["manual"] == [] and g["tagged"] == []
    assert client.get("/api/links/hidden").json()["count"] == 1
    # the tag itself stays, and the link survives other changes until restored
    assert "pair" in {t["name"] for t in client.get(f"/api/items/{a}").json()["tags"]}
    # undo brings both back
    assert client.post("/api/links/restore", json={"links": [
        {"kind": "man", "src": a, "dst": c3}, {"kind": "tag", "src": a, "dst": b, "tag": "pair"}]}).json()["restored"] == 2
    g = client.get("/api/graph").json()
    assert len(g["manual"]) == 1 and len(g["tagged"]) == 1
    client.post("/api/links/remove", json={"links": [{"kind": "tag", "src": a, "dst": b, "tag": "pair"}]})
    assert client.post("/api/links/restore", json={"all": True}).json()["restored"] == 1
    assert client.get("/api/links/hidden").json()["count"] == 0
    assert client.post("/api/links/remove", json={"links": [{"kind": "bogus", "src": a, "dst": b}]}).status_code == 422


# ------------------------------------------------------------ X videos and GIFs
MP4 = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 200  # enough of an MP4 header for the check


def x_capture(client, kinds, media, files, durations=None):
    meta = {"original_url": "https://x.com/someone/status/2128823632432660674", "type": "post", "title": "A post",
            "embed": {"provider": "x", "id": "2128823632432660674"},
            "asset_kinds": kinds, "asset_srcs": ["https://pbs.twimg.com/x.jpg"] * len(kinds),
            "asset_media": media, "asset_durations": durations or [None] * len(kinds)}
    return client.post("/api/capture", data={"meta": json.dumps(meta)},
                       files=[("files", (f"f{i}", b, "application/octet-stream")) for i, b in enumerate(files)])


def test_x_video_keeps_a_stream_link_and_gif_keeps_its_loop(client):
    vid = "https://video.twimg.com/amplify_video/1/vid/avc1/720x1280/a.mp4"
    r = x_capture(client, ["video", "gif", "loop"], [vid, None, None], [png((10, 10, 10)), png((20, 200, 20)), MP4],
                  durations=[25658, None, None])
    assert r.status_code == 200, r.text
    it = client.get(f"/api/items/{r.json()['id']}").json()
    v, g = it["assets"]
    assert (v["kind"], v["media_url"], v["duration_ms"], v["loop"]) == ("video", vid, 25658, None)
    assert g["kind"] == "gif" and g["media_url"] is None and g["loop"].endswith(".mp4")
    assert client.get(g["loop"]).content == MP4                       # served like any original
    card = client.get("/api/items").json()["items"][0]
    assert (card["media"], card["duration_ms"]) == ("video", 25658)    # the grid knows it's a video


def test_x_video_rejects_foreign_stream_hosts_and_fake_loops(client):
    r = x_capture(client, ["video", "gif", "loop"], ["https://evil.example/v.mp4", None, None],
                  [png((10, 10, 10)), png((20, 200, 20)), b"<html>not a video</html>"])
    a = client.get(f"/api/items/{r.json()['id']}").json()["assets"]
    assert a[0]["kind"] == "image" and a[0]["media_url"] is None     # just the poster
    assert a[1]["kind"] == "gif" and a[1]["loop"] is None            # poster kept, fake MP4 dropped


def ig_page(media):
    ctx = json.dumps(json.dumps({"context": {}, "gql_data": {"shortcode_media": media}}))
    return '<script>s.handle({"a":[{"contextJSON":%s}]})</script>' % ctx


def test_instagram_video_gets_a_fresh_link_on_each_play(client, monkeypatch):
    from engine import igmedia
    r = x_capture(client, ["image", "video"], [None, "instagram:DgiU4vbkW0P:1"], [png((10, 10, 10)), png((20, 200, 20))],
                  durations=[None, 30000])
    pic, vid = client.get(f"/api/items/{r.json()['id']}").json()["assets"]
    assert (vid["kind"], vid["media_url"], vid["duration_ms"]) == ("video", "instagram:DgiU4vbkW0P:1", 30000)
    mp4 = "https://instagram.fdel29-1.fna.fbcdn.net/o1/v/a.mp4?oe=1"
    kids = lambda u: {"shortcode": "DgiU4vbkW0P", "edge_sidecar_to_children": {"edges": [{"node": {}}, {"node": {"video_url": u}}]}}
    asked = []
    serve = lambda html: monkeypatch.setattr(igmedia, "fetch_embed", lambda code: asked.append(code) or html)
    serve(ig_page(kids(mp4)))
    assert client.get(f"/api/assets/{vid['id']}/stream").json() == {"url": mp4}
    assert asked == ["DgiU4vbkW0P"]
    assert client.get(f"/api/assets/{pic['id']}/stream").status_code == 404
    for bad in (ig_page(kids("https://evil.example/a.mp4")), ig_page(kids("https://evilfbcdn.net/a.mp4")), ig_page(kids(None)), "<html>log in"):
        serve(bad)
        assert client.get(f"/api/assets/{vid['id']}/stream").status_code == 410

    def down(code):
        raise igmedia.httpx.ConnectError("offline")
    monkeypatch.setattr(igmedia, "fetch_embed", down)
    assert client.get(f"/api/assets/{vid['id']}/stream").status_code == 502


def test_malformed_instagram_references_are_just_pictures(client):
    r = x_capture(client, ["video"], ["instagram:../../x:0"], [png((10, 10, 10))])
    a = client.get(f"/api/items/{r.json()['id']}").json()["assets"][0]
    assert a["kind"] == "image" and a["media_url"] is None


def test_resaving_an_old_x_post_upgrades_its_poster(client):
    poster = png((10, 10, 10))
    first = x_capture(client, ["image"], [None], [poster])           # saved before videos were understood
    vid = "https://video.twimg.com/ext_tw_video/2/pu/vid/1280x720/b.mp4"
    again = x_capture(client, ["video"], [vid], [poster], durations=[9000])
    assert again.json()["id"] == first.json()["id"] and again.json()["new_assets"] == 0
    a = client.get(f"/api/items/{first.json()['id']}").json()["assets"]
    assert len(a) == 1 and (a[0]["kind"], a[0]["media_url"], a[0]["duration_ms"]) == ("video", vid, 9000)


def test_card_says_video_when_the_video_is_not_the_first_picture(client):
    vid = "https://video.twimg.com/amplify_video/3/vid/avc1/720x1280/c.mp4"
    x_capture(client, ["image", "video"], [None, vid], [png((200, 10, 10)), png((10, 10, 10))], durations=[None, 15533])
    card = client.get("/api/items").json()["items"][0]
    assert (card["media"], card["duration_ms"], card["loop"]) == ("video", 15533, None)


# ------------------------------------------------------------ hidden tags
def test_hidden_tags_stay_out_of_grid_graph_and_tag_list_until_searched(client):
    plain = capture(client, url="https://a.example/1", title="plain one", tags=["art"]).json()["id"]
    secret = capture(client, url="https://a.example/2", title="secret one", tags=["nsfw", "art"]).json()["id"]
    goal = capture(client, url="https://a.example/3", title="goal one", tags=["TrueGoal"]).json()["id"]
    ids = lambda r: {it["id"] for it in r.json()["items"]}
    gids = lambda r: {n["id"] for n in r.json()["nodes"]}

    assert client.get("/api/hidden-tags").json()["tags"] == ["truegoal", "nsfw"]   # the starting list
    assert ids(client.get("/api/items")) == {plain}
    assert client.get("/api/items").json()["total"] == 1
    assert gids(client.get("/api/graph")) == {plain}
    assert ids(client.get("/api/items", params={"tag": "art"})) == {plain}         # another tag doesn't reveal it
    assert ids(client.get("/api/items", params={"q": "secret"})) == set()           # nor does plain text
    assert ids(client.get("/api/items", params={"tag": "nsfw"})) == {secret}        # its own tag does
    assert gids(client.get("/api/graph", params={"tag": "nsfw"})) == {secret}
    assert ids(client.get("/api/items", params={"tag": "truegoal"})) == {goal}
    tags = {t["name"]: t["hidden"] for t in client.get("/api/tags").json()}
    assert tags["nsfw"] and tags["truegoal"] and not tags["art"]
    assert client.get(f"/api/items/{secret}").status_code == 200                    # opening it directly still works

    r = client.put("/api/hidden-tags", json={"tags": ["#Art", "nsfw", "nsfw", "  "]})
    assert r.json()["tags"] == ["art", "nsfw"]                                       # cleaned up like any tag
    assert ids(client.get("/api/items")) == {goal}
    client.put("/api/hidden-tags", json={"tags": []})
    assert ids(client.get("/api/items")) == {plain, secret, goal}


# ----------------------------------------------------------------- boards
def test_boards_keep_pictures_by_reference(client):
    item = capture(client).json()["id"]
    asset = client.get(f"/api/items/{item}").json()["assets"][0]["id"]
    b = client.post("/api/boards", json={"kind": "mood", "name": " Dusk ", "doc": {"surface": "rain", "items": []}}).json()
    assert (b["name"], b["kind"], b["rev"], b["doc"]["items"]) == ("Dusk", "mood", 1, [])
    doc = {"surface": "indigo", "items": [{"id": "a1", "t": "pic", "a": asset, "x": 1.5}, {"id": "a2", "t": "pic", "a": None}, {"id": "a3", "t": "text", "s": "héllo ☆"}]}
    assert client.patch(f"/api/boards/{b['id']}", json={"doc": doc, "rev": 1}).json() == {"rev": 2}
    got = client.get(f"/api/boards/{b['id']}").json()
    assert got["doc"] == doc and got["name"] == "Dusk"                 # a save without a name keeps it
    assert got["assets"][str(asset)]["item"] == item and got["assets"][str(asset)]["url"].startswith("/files/originals/")
    # an older copy in a second window must not overwrite the newer one
    assert client.patch(f"/api/boards/{b['id']}", json={"doc": {"items": []}, "rev": 1}).status_code == 409
    # deleting the save leaves an empty frame; deleting the board leaves the library alone
    client.delete(f"/api/items/{item}")
    got = client.get(f"/api/boards/{b['id']}").json()
    assert got["assets"] == {} and got["doc"]["items"][0]["a"] == asset
    other = capture(client, url="https://example.com/other").json()["id"]
    assert client.delete(f"/api/boards/{b['id']}").json() == {"ok": True}
    assert client.get("/api/boards").json() == {"boards": [], "assets": {}}
    assert client.get(f"/api/items/{other}").status_code == 200


def test_boards_reject_bad_input_and_need_the_token(client):
    assert client.post("/api/boards", json={"kind": "poster"}).status_code == 422
    assert client.post("/api/boards", json={"kind": "canvas", "doc": {"items": "x"}}).status_code == 422
    assert client.post("/api/boards", json={"kind": "canvas", "doc": {"items": [{}] * 2001}}).status_code == 422
    assert client.get("/api/boards/99").status_code == 404 and client.delete("/api/boards/99").status_code == 404
    assert client.get("/api/boards", headers={"X-Aether-Token": "nope"}).status_code == 401
    page = client.get("/boards/99")
    assert page.status_code == 200 and "__AETHER_TOKEN__" not in page.text and page.headers["content-security-policy"] == "frame-ancestors 'none'"


# -------------------------------------------------------------- your own files
def add(client, name, data, **form):
    return client.post("/api/files", files={"file": (name, data, "application/octet-stream")}, data=form)


def tiny_pdf(text="Notes about lanterns"):
    s = f"BT /F1 24 Tf 40 700 Td ({text}) Tj ET".encode()
    objs = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
            b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
            b"<</Length %d>>stream\n%s\nendstream" % (len(s), s), b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
    out, at = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        at.append(len(out))
        out += b"%d 0 obj" % i + o + b"endobj\n"
    x = len(out)
    out += b"xref\n0 6\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % a for a in at)
    return out + b"trailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % x


def test_own_picture_is_copied_once(client):
    data = png((12, 90, 200))
    r = add(client, "My study #2.png", data).json()
    assert not r["duplicate"] and not r["needs_cover"]
    it = client.get(f"/api/items/{r['id']}").json()
    a = it["assets"][0]
    assert (it["source"], it["type"], it["title"], a["kind"], a["file"]["name"]) == ("file", "image", "My study #2", "image", "My study #2.png")
    assert client.get(a["url"]).content == data and a["url"] == a["file"]["url"]          # one copy serves as picture and file
    # same content under another name, and a picture already saved from the web: nothing new is stored
    assert add(client, "copy.png", data).json() == {**r, "duplicate": True}
    web = capture(client, url="https://example.com/w").json()["id"]
    sha_src = client.get(f"/api/items/{web}").json()["assets"][0]["url"]
    assert add(client, "again.png", client.get(sha_src).content).json()["id"] == web
    s = client.get("/api/storage").json()
    assert (s["copied"], s["copied_bytes"], s["linked"]) == (1, len(data), 0)
    root = client.app.state.paths
    assert not list((root.root / "incoming").iterdir())
    client.delete(f"/api/items/{r['id']}")
    assert not (root.originals / str(r["id"])).exists() and client.get(a["url"]).status_code == 404


def test_documents_are_searchable_inside(client):
    import zipfile
    pdf = add(client, "Lantern notes.pdf", tiny_pdf()).json()
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("word/document.xml", '<w:document xmlns:w="w"><w:p><w:r><w:t>Quokka </w:t><w:t>husbandry</w:t></w:r></w:p></w:document>')
    doc = add(client, "essay.docx", b.getvalue()).json()
    txt = add(client, "plan.md", "# Plan\r\nbuy ultramarine \u2606".encode()).json()
    bad = add(client, "broken.pdf", b"%PDF-1.4 nope").json()
    find = lambda q: [i["id"] for i in client.get("/api/items", params={"q": q}).json()["items"]]
    assert find("lanterns") == [pdf["id"]] and find("quokka husbandry") == [doc["id"]] and find("ultramarine") == [txt["id"]]
    assert find("broken") == [bad["id"]]
    card = client.get("/api/items", params={"q": "lanterns"}).json()["items"][0]
    assert (card["media"], card["ext"], card["type"]) == ("doc", "pdf", "document") and card["h"] > card["w"]
    f = client.get(f"/api/items/{pdf['id']}").json()["assets"][0]["file"]
    assert client.get(f["url"]).headers["content-type"] == "application/pdf"
    r = client.get(client.get(f"/api/items/{txt['id']}").json()["assets"][0]["file"]["url"])
    assert r.headers["content-type"].startswith("text/plain") and r.headers["x-content-type-options"] == "nosniff"


def test_video_gets_its_cover_from_the_window_and_can_be_seeked(client):
    data = bytes(range(256)) * 40
    r = add(client, "clip.mp4", data).json()
    assert r["needs_cover"] and r["kind"] == "movie"
    up = client.post(f"/api/assets/{r['asset_id']}/cover", files={"image": ("c.webp", png((200, 40, 40)), "image/png")}, data={"duration_ms": "61000"})
    assert up.status_code == 200
    a = client.get(f"/api/items/{r['id']}").json()["assets"][0]
    assert a["duration_ms"] == 61000 and not a["file"]["cover"] and client.get(a["url"]).status_code == 200
    part = client.get(a["file"]["url"], headers={"Range": "bytes=10-19"})
    assert part.status_code == 206 and part.content == data[10:20] and part.headers["content-type"] == "video/mp4"
    card = client.get("/api/items").json()["items"][0]
    assert card["media"] == "movie" and card["duration_ms"] == 61000
    assert client.post(f"/api/assets/{r['asset_id'] + 50}/cover", data={"duration_ms": "1"}).status_code == 404


def test_big_files_are_linked_not_copied(client, tmp_path, monkeypatch):
    from engine import files
    monkeypatch.setattr(files, "COPY_LIMIT", 1000)
    big = tmp_path / "Long talk.mp4"
    big.write_bytes(b"v" * 5000)
    assert add(client, "Long talk.mp4", b"v" * 5000).status_code == 413
    link = lambda p: client.post("/api/files/link", json={"path": str(p)})
    r = link(big).json()
    f = client.get(f"/api/items/{r['id']}").json()["assets"][0]["file"]
    assert f["linked"] and not f["missing"] and client.get(f["url"], headers={"Range": "bytes=0-3"}).content == b"vvvv"
    assert client.get(f["url"].replace(f["url"].split("/")[4], "0" * 24)).status_code == 404       # the link can't be guessed
    s = client.get("/api/storage").json()
    assert (s["copied"], s["linked"], s["linked_bytes"]) == (0, 1, 5000)
    # moved: says so, and adding it from its new place reconnects the same save
    new = tmp_path / "talks" / "Long talk.mp4"
    new.parent.mkdir()
    big.rename(new)
    assert client.get(f"/api/items/{r['id']}").json()["assets"][0]["file"]["missing"] and client.get(f["url"]).status_code == 404
    again = link(new).json()
    assert again["id"] == r["id"] and again["reconnected"] and not again["file"]["missing"]
    client.delete(f"/api/items/{r['id']}")
    assert new.exists()                                                                     # deleting a save never deletes your file


def test_files_that_could_run_code_are_refused(client, tmp_path, monkeypatch):
    from engine import files
    for name in ("a.exe", "a.html", "a.svg", "a.js", "a.lnk", "a.pdf.bat", "noext"):
        assert add(client, name, b"x").status_code == 415, name
    assert add(client, "fake.png", b"not a picture").status_code == 415 and add(client, "empty.txt", b"").status_code == 415
    monkeypatch.setattr(files, "COPY_LIMIT", 1)
    p = tmp_path / "secret.key"
    p.write_bytes(b"12345")
    link = lambda s: client.post("/api/files/link", json={"path": s}).status_code
    assert link(str(p)) == 415 and link("notes.txt") == 422 and link(str(tmp_path / ".." / "x.txt")) == 422 and link(str(tmp_path / "gone.txt")) == 404
    assert client.get("/api/items").json()["total"] == 0
    assert files.safe_name("..\\..\\win/CON.TXT") == "_CON.txt" and files.safe_name('a:b*?"<>|.PDF') == "a_b______.pdf"


def test_an_update_never_runs_the_old_cached_scripts(client):
    from engine import __version__
    for url in ("/", "/boards", "/case"):
        page = client.get(url)
        assets = re.findall(r'(?:src|href)="(/ui/[^"]+)"', page.text)
        assert page.headers["cache-control"] == "no-store" and assets, url
        for a in assets:
            assert a.startswith(f"/ui/{__version__}/"), a
            r = client.get(a)
            assert r.status_code == 200 and r.headers["cache-control"] == "no-cache", a


# ----------------------------------------------------------------- moments
def moment(client, at, note=None, tags=(), color=(10, 90, 200), vid="abc123DEF45"):
    meta = {"original_url": f"https://www.youtube.com/watch?v={vid}", "type": "video", "title": "Slide guitar basics", "moment_s": at,
            "note": note, "tags": list(tags), "embed": {"provider": "youtube", "id": vid},
            "asset_kinds": ["image", "frame"], "asset_srcs": ["https://i.ytimg.com/x.jpg", ""]}
    files = [("files", ("a.png", png((1, 2, 3)), "image/png")), ("files", ("f.png", png(color), "image/png"))]
    r = client.post("/api/capture", data={"meta": json.dumps(meta)}, files=files)
    assert r.status_code == 200, r.text
    return r.json()


def test_moments_are_nodes_in_the_graph_and_one_card_in_the_library(client):
    other = capture(client, url="https://e.com/slide", title="A shop", tags=["slide"]).json()["id"]
    b = moment(client, 133, "the vibrato", ["slide"], (9, 9, 200))
    a = moment(client, 12, None, [], (200, 9, 9))
    video = a["video_id"]
    assert b["video_id"] == video and a["id"] != b["id"] != video
    lib = client.get("/api/items").json()
    assert {i["id"] for i in lib["items"]} == {video, other} and lib["total"] == 2
    assert next(i for i in lib["items"] if i["id"] == video)["moments"] == 2

    g = client.get("/api/graph").json()
    ids = [n["id"] for n in g["nodes"]]
    assert set(ids) == {a["id"], b["id"], other}                       # the video's own node is gone
    assert [[ids[x], ids[y]] for x, y in g["time"]] == [[a["id"], b["id"]]]   # chained by time, not by when saved
    titles = {n["id"]: n["title"] for n in g["nodes"]}
    assert titles[b["id"]] == "2:13 the vibrato" and titles[a["id"]] == "0:12 Slide guitar basics"
    assert [{ids[x], ids[y]} for x, y, _ in g["tagged"]] == [{b["id"], other}]

    d = client.get(f"/api/items/{video}").json()
    assert [(m["clock"], m["note"], m["tags"]) for m in d["moments"]] == [("0:12", None, []), ("2:13", "the vibrato", ["slide"])]
    assert d["note"] is None and all(m["thumb"] for m in d["moments"]) and len(d["assets"]) == 1
    one = client.get(f"/api/items/{b['id']}").json()
    assert one["parent_id"] == video and one["url"].endswith("&t=133s")


def test_a_moment_finds_its_video_and_filters_the_graph(client):
    a, b = moment(client, 5, "open tuning"), moment(client, 60, "vibrato", ["technique"], (200, 9, 9))
    video = a["video_id"]
    ids = lambda path, **p: [n["id"] for n in client.get(path, params=p).json()["nodes" if path.endswith("graph") else "items"]]
    assert ids("/api/items", q="vibrato") == [video] and ids("/api/items", tag="technique") == [video]
    assert ids("/api/items", q="guitar") == [video]                    # and only once
    assert ids("/api/graph", q="vibrato") == [b["id"]] == ids("/api/graph", tag="technique")
    assert set(ids("/api/graph", q="guitar")) == {a["id"], b["id"]}    # the video matches: all its moments
    assert set(ids("/api/graph", source="youtube", type="video")) == {a["id"], b["id"]}
    # hidden tags: on one moment it hides that one, on the video it hides them all
    client.patch(f"/api/items/{b['id']}", json={"add_tags": ["nsfw"]})
    assert ids("/api/graph") == [a["id"]] and ids("/api/items") == [video]
    client.patch(f"/api/items/{video}", json={"add_tags": ["nsfw"]})
    assert ids("/api/graph") == [] == ids("/api/items")
    assert client.get("/api/stats").json()["items"] == 1


def test_saving_the_same_second_adds_to_it_and_deleting_cleans_up(client, tmp_path):
    a = moment(client, 5, "first")
    again = moment(client, 5, "second", ["x"])
    assert again["id"] == a["id"] and again["duplicate"]
    d = client.get(f"/api/items/{a['video_id']}").json()
    assert len(d["moments"]) == 1 and d["moments"][0]["note"] == "first\nsecond" and d["moments"][0]["tags"] == ["x"]
    other = capture(client, url="https://e.com/q").json()["id"]
    assert client.post("/api/links", json={"src": a["video_id"], "dst": other}).status_code == 200
    g = client.get("/api/graph").json(); ids = [n["id"] for n in g["nodes"]]
    assert [[ids[x], ids[y]] for x, y in g["manual"]] == [[a["id"], other]]          # the video's arrow is not lost
    gone = client.post("/api/links/remove", json={"links": [{"kind": "man", "src": a["id"], "dst": other}]}).json()
    assert gone["deleted"] == 1
    assert client.delete(f"/api/items/{a['id']}").status_code == 200                 # one moment: the video stays
    assert client.get(f"/api/items/{a['video_id']}").json()["moments"] == []
    assert [n["id"] for n in client.get("/api/graph").json()["nodes"]].count(a["video_id"]) == 1
    b = moment(client, 9)
    assert client.delete(f"/api/items/{a['video_id']}").status_code == 200           # the video: its moments go too
    assert client.get(f"/api/items/{b['id']}").status_code == 404
    left = {p.name for p in tmp_path.rglob("*.webp")}
    assert not any(n.startswith((f"{a['id']}_", f"{b['id']}_", f"{a['video_id']}_")) for n in left)


def test_moments_are_only_for_youtube(client):
    assert capture(client, moment_s=5).status_code == 422


# ------------------------------------------------- delete, then save again
def test_a_deleted_id_is_never_given_out_again(client):
    a = capture(client, url="https://e.com/a", tags=["nsfw"]).json()["id"]
    pic = client.get(f"/api/items/{a}").json()["assets"][0]["id"]
    client.delete(f"/api/items/{a}")
    r = capture(client, url="https://e.com/a", tags=["nsfw"]).json()
    assert r["id"] > a and not r["duplicate"]
    assert client.get(f"/api/items/{r['id']}").json()["assets"][0]["id"] > pic      # a board can't mistake it for the old one
    assert [i["id"] for i in client.get("/api/items", params={"tag": "nsfw"}).json()["items"]] == [r["id"]]
    v = moment(client, 5)
    client.delete(f"/api/items/{v['video_id']}")
    assert moment(client, 5)["video_id"] > v["id"]


def test_saving_again_during_undo_keeps_it(client):
    a = capture(client, url="https://e.com/a").json()["id"]
    now = client.get(f"/api/items/{a}").json()["created_at"]
    assert client.delete(f"/api/items/{a}", params={"before": now - 60}).status_code == 409   # touched after Delete was pressed
    assert client.get(f"/api/items/{a}").status_code == 200
    assert client.delete(f"/api/items/{a}", params={"before": now + 60}).status_code == 200


def test_ids_stay_unique_in_a_library_from_before(tmp_path):
    from engine.db import DB, new_id
    db = DB(tmp_path / "x.db"); db.init()
    c = db.conn()
    c.executescript("DROP TRIGGER items_last_id; DROP TRIGGER assets_last_id; DROP TABLE last_ids; PRAGMA user_version=7;")
    add = lambda u: c.execute(f"INSERT INTO items(id, url_canonical, original_url, source, type, created_at, updated_at) VALUES ({new_id('items')},?,?,'web','page',1,1)", (u, u)).lastrowid
    c.execute("INSERT INTO items(id, url_canonical, original_url, source, type, created_at, updated_at) VALUES (87,'o','o','web','page',1,1)")
    db.init()
    c.execute("DELETE FROM items WHERE id=87")
    assert [add("a"), add("b")] == [88, 89]
