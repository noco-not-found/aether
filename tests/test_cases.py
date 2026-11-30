"""Case Board: separate data, PIN lock, events/threads/sources, inbox, tools, report."""
import io
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from engine.casedates import DateError, find_dates, parse, to_text  # noqa: E402
from engine.main import create_app  # noqa: E402


@pytest.fixture()
def client(tmp_path):
    app = create_app(tmp_path)
    with TestClient(app, base_url="http://127.0.0.1:47821") as c:
        c.headers.update({"X-Aether-Token": app.state.token})
        c.root = tmp_path
        yield c


@pytest.fixture()
def board(client):
    """An unlocked Case Board."""
    s = client.post("/api/case/pin", json={"pin": "2468"}).json()["session"]
    client.headers["X-Case-Session"] = s
    return client


def png() -> bytes:
    b = io.BytesIO()
    Image.new("RGB", (300, 200), (90, 20, 20)).save(b, "PNG")
    return b.getvalue()


# ------------------------------------------------------------------------------------ dates
@pytest.mark.parametrize("text,start,end,precision", [
    ("12 March 1998", "1998-03-12", "1998-03-12", "day"),
    ("March 12, 1998", "1998-03-12", "1998-03-12", "day"),
    ("12/03/1998", "1998-03-12", "1998-03-12", "day"),           # day first
    ("March 1998", "1998-03-01", "1998-03-31", "month"),
    ("early March 1998", "1998-03-01", "1998-03-11", "range"),
    ("Q3 2019", "2019-07-01", "2019-09-30", "quarter"),
    ("summer 2019", "2019-06-01", "2019-08-31", "season"),
    ("1990s", "1990-01-01", "1999-12-31", "decade"),
    ("between 2001 and 2003", "2001-01-01", "2003-12-31", "range"),
    ("March to May 2019", "2019-03-01", "2019-05-31", "range"),
    ("3-7 March 2019", "2019-03-03", "2019-03-07", "range"),
    ("1066", "1066-01-01", "1066-12-31", "year"),
])
def test_fuzzy_dates(text, start, end, precision):
    p = parse(text)
    assert (to_text(p["t0"]), to_text(p["t1"] - 1e-6), p["precision"]) == (start, end, precision)


def test_circa_widens_and_bad_dates_explain_themselves():
    a, c = parse("June 2004"), parse("around June 2004")
    assert c["t0"] < a["t0"] and c["t1"] > a["t1"] and c["precision"] == "circa"
    for bad, says in [("31 Feb 2001", "no 31 February"), ("whenever", "couldn't read"), ("2005 to 2001", "end after")]:
        with pytest.raises(DateError, match=says):
            parse(bad)


def test_dates_found_in_text_are_only_dates_not_numbers():
    found = find_dates("Founded in 1998. On 12 March 2003 the CEO quit. Revenue hit 2003 crore. By early 2004 it was over.")
    assert [f["when"] for f in found] == ["1998", "12 March 2003", "early 2004"]
    assert found[1]["title"] == "On 12 March 2003 the CEO quit."


# ------------------------------------------------------------------------------------- lock
def test_everything_is_locked_until_a_pin_is_set_and_entered(client):
    assert client.get("/api/case/status").json() == {"pin_set": False, "unlocked": False}
    assert client.get("/api/case/all").status_code == 403                       # no PIN yet
    assert client.post("/api/case/pin", json={"pin": "12"}).status_code == 422   # too short
    s = client.post("/api/case/pin", json={"pin": "2468"}).json()["session"]
    assert client.get("/api/case/all", headers={"X-Case-Session": s}).status_code == 200
    assert client.get("/api/case/all").status_code == 423                       # no session: locked
    client.post("/api/case/lock", headers={"X-Case-Session": s})
    assert client.get("/api/case/all", headers={"X-Case-Session": s}).status_code == 423
    assert client.post("/api/case/unlock", json={"pin": "1111"}).status_code == 403
    s2 = client.post("/api/case/unlock", json={"pin": "2468"}).json()["session"]
    assert client.get("/api/case/status", headers={"X-Case-Session": s2}).json()["unlocked"] is True
    # changing the PIN needs the old one; then only the new one works
    assert client.post("/api/case/pin", json={"pin": "9999"}, headers={"X-Case-Session": s2}).status_code == 403
    client.post("/api/case/pin", json={"pin": "9999", "old_pin": "2468"}, headers={"X-Case-Session": s2})
    assert client.post("/api/case/unlock", json={"pin": "2468"}).status_code == 403
    assert client.post("/api/case/unlock", json={"pin": "9999"}).status_code == 200
    assert "2468" not in (client.root / "cases" / "pin.json").read_text()      # only a hash is stored


def test_repeated_wrong_pins_pause_guessing(client):
    client.post("/api/case/pin", json={"pin": "2468"})
    codes = [client.post("/api/case/unlock", json={"pin": "0000"}).status_code for _ in range(6)]
    assert codes[:5] == [403] * 5 and codes[5] == 429
    assert client.post("/api/case/unlock", json={"pin": "2468"}).status_code == 429   # even the right one, for now


def test_the_extension_can_drop_pages_in_while_locked_but_never_read(client):
    client.post("/api/case/pin", json={"pin": "2468"})
    client.headers.pop("X-Case-Session", None)
    meta = {"original_url": "https://news.example/a", "title": "Merger talks", "text": "On 12 March 2003 the CEO quit."}
    r = client.post("/api/case/inbox", data={"meta": json.dumps(meta)}, files=[("files", ("a.png", png(), "image/png"))])
    assert r.json() == {"ok": True}
    assert client.get("/api/case/inbox").status_code == 423
    s = client.post("/api/case/unlock", json={"pin": "2468"}).json()["session"]
    items = client.get("/api/case/inbox", headers={"X-Case-Session": s}).json()
    assert len(items) == 1 and items[0]["title"] == "Merger talks" and len(items[0]["files"]) == 1
    f = items[0]["files"][0]
    assert client.get(f"/api/case/files/{f}").status_code == 423                   # files are locked too
    assert client.get(f"/api/case/files/{f}", params={"s": s}).status_code == 200


def test_case_data_is_separate_from_the_library(board):
    board.post("/api/case/events", json={"title": "Secret meeting", "when": "1998"})
    lib = board.get("/api/items").json()
    assert lib["total"] == 0 and board.get("/api/stats").json()["items"] == 0
    assert (board.root / "cases" / "cases.db").exists()
    assert "Secret meeting" not in (board.root / "aether.db").read_bytes().decode("latin-1")


# --------------------------------------------------------------------------- events & threads
def test_events_entities_cases_threads_and_sources(board):
    case = board.post("/api/case/cases", json={"name": "The merger"}).json()["id"]
    board.post("/api/case/kinds", json={"name": "Ship"})
    e1 = board.post("/api/case/events", json={
        "title": "CEO resigns", "when": "12 March 2003", "case_ids": [case],
        "entities": [{"name": "Acme Corp", "kind": "organization"}, {"name": "J. Doe", "kind": "person"}],
        "source": {"url": "https://news.example/a", "title": "News", "reliability": "solid"}}).json()["id"]
    e2 = board.post("/api/case/events", json={"title": "Shares fall", "when": "April 2003", "case_ids": [case],
                                              "entities": [{"name": "acme corp", "kind": "organization"}]}).json()["id"]
    assert board.post("/api/case/events", json={"title": "x", "when": "someday"}).status_code == 422
    assert board.post("/api/case/events", json={"title": "x", "when": "1998",
                                                "entities": [{"name": "y", "kind": "dragon"}]}).status_code == 422
    t = board.post("/api/case/threads", json={"event_ids": [e1, e2], "case_id": case, "kind": "caused",
                                             "claim": "The resignation triggered the fall", "confidence": "plausible",
                                             "evidence_against": "Whole market fell that month"}).json()["id"]
    assert board.post("/api/case/threads", json={"event_ids": [e1]}).status_code == 422
    assert board.post("/api/case/threads", json={"event_ids": [e1, e2], "kind": "teleported"}).status_code == 422
    a = board.get("/api/case/all").json()
    assert [e["title"] for e in a["events"]] == ["CEO resigns", "Shares fall"]                 # by time
    assert len(a["entities"]) == 2, "names match regardless of case: one Acme Corp"
    assert "ship" in [k["name"] for k in a["kinds"]]
    assert a["events"][0]["sources"] == 1 and a["threads"][0]["events"] == [e1, e2]
    board.patch(f"/api/case/events/{e2}", json={"when": "early April 2003"})
    assert board.get(f"/api/case/events/{e2}").json()["precision"] == "range"
    board.patch(f"/api/case/threads/{t}", json={"confidence": "supported"})
    assert board.get(f"/api/case/threads/{t}").json()["confidence"] == "supported"
    # the report has the claim, both sides and the source
    md = board.get(f"/api/case/cases/{case}/report.md").text
    assert "# The merger" in md and "The resignation triggered the fall" in md
    assert "Whole market fell that month" in md and "[News](https://news.example/a)" in md
    # deleting an event takes along a thread that would be left with one event
    board.delete(f"/api/case/events/{e2}")
    assert board.get("/api/case/all").json()["threads"] == []
    # deleting a case keeps its events
    board.delete(f"/api/case/cases/{case}")
    assert [e["title"] for e in board.get("/api/case/all").json()["events"]] == ["CEO resigns"]


def test_board_positions_and_inbox_date_proposals(board):
    e = board.post("/api/case/events", json={"title": "A", "when": "2001"}).json()["id"]
    board.put("/api/case/board/0", json={"positions": {str(e): [120, 80]}})
    assert board.get("/api/case/all").json()["board"] == {"0": {str(e): [120.0, 80.0]}}
    board.post("/api/case/inbox", data={"meta": json.dumps({"original_url": "https://x.example/p", "title": "Page",
                                                            "text": "In Q3 2005 they relisted. Nothing else."})})
    iid = board.get("/api/case/inbox").json()[0]["id"]
    props = board.post(f"/api/case/inbox/{iid}/dates").json()
    assert [(p["when"], p["from"]) for p in props] == [("Q3 2005", "2005-07-01")]
    board.patch(f"/api/case/inbox/{iid}", json={"done": True})
    assert board.get("/api/case/inbox").json() == [] and len(board.get("/api/case/inbox", params={"done": True}).json()) == 1


# ------------------------------------------------------------------------------------ tools
def test_tools_measure_only_what_you_ask(board):
    ids = {}
    for name, when in [("a1", "1 Jan 2001"), ("a2", "1 Jan 2003"), ("a3", "1 Jan 2005"), ("a4", "1 Jan 2007"),
                       ("b1", "21 Jan 2001"), ("b2", "21 Jan 2003"), ("b3", "21 Jan 2005"), ("b4", "21 Jan 2007")]:
        ids[name] = board.post("/api/case/events", json={"title": name, "when": when}).json()["id"]
    A = {"event_ids": [ids[k] for k in ("a1", "a2", "a3", "a4")]}
    B = {"event_ids": [ids[k] for k in ("b1", "b2", "b3", "b4")]}
    assert board.get("/api/case/all").json()["threads"] == [], "no tool ever creates a link"
    lag = board.post("/api/case/tools/lag", json={"a": A, "b": B}).json()
    assert lag["median"] == 20 and lag["count"] == 4
    co = board.post("/api/case/tools/coincidence", json={"a": A, "b": B, "within_days": 25}).json()
    assert co["observed"] == 4 and co["p"] < 0.05
    cyc = board.post("/api/case/tools/cycles", json={"group": A}).json()
    assert cyc["periods"][0]["period"] == "year" and "January" in cyc["periods"][0]["peak"]
    win = board.post("/api/case/tools/window", json={"event_id": ids["a1"], "days": 30}).json()["ids"]
    assert win == [ids["b1"]]
    assert board.post("/api/case/tools/cycles", json={"group": {"event_ids": [ids["a1"]]}}).status_code == 422
    assert board.get("/api/case/all").json()["threads"] == []


def test_coincidence_shuffles_match_the_plain_loop():
    """The vectorised shuffles must count exactly what one-shuffle-at-a-time would."""
    import numpy as np
    from engine import casetools as ct
    r = np.random.default_rng(7)
    for na, nb, w in ((300, 80, 30), (40, 500, 5), (2000, 10, 400), (5, 5, 1000)):
        a, b = r.uniform(0, 20000, na), r.uniform(0, 20000, nb)
        lo, hi = float(min(a.min(), b.min())), float(max(a.max(), b.max()))
        for d in ("after", "before", "either"):
            rng = np.random.default_rng(0)
            plain = [int((ct._gaps(a, np.sort(rng.uniform(lo, hi, nb)), d) <= w).sum()) for _ in range(200)]
            assert ct._null_counts(a, nb, lo, hi, w, d, 200, 0).tolist() == plain
