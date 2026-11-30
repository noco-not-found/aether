"""Case Board: a separate mode for connecting events by hand through time.

Nothing is shared with the library: its own database and files in <data dir>/cases/, its own API under
/api/case, its own page (/case). A PIN locks the mode in the app (the files on disk are not encrypted;
forgetting the PIN means deleting cases/pin.json, which keeps all data). The browser extension can drop
pages into the Inbox while the mode is locked, but can never read anything back.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import mimetypes
import re
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Literal, Optional

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field, ValidationError

from . import casetools
from .casedates import DateError, find_dates, parse, to_text
from .images import process_image

SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kinds (name TEXT PRIMARY KEY, builtin INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS entities (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL REFERENCES kinds(name) ON UPDATE CASCADE,
  note TEXT NOT NULL DEFAULT '', UNIQUE(name, kind)
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', place TEXT NOT NULL DEFAULT '',
  when_text TEXT NOT NULL, t0 REAL NOT NULL, t1 REAL NOT NULL, precision TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_t0 ON events(t0);
CREATE TABLE IF NOT EXISTS event_entities (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  entity_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE, PRIMARY KEY (event_id, entity_id)
);
CREATE TABLE IF NOT EXISTS case_events (
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE, PRIMARY KEY (case_id, event_id)
);
CREATE TABLE IF NOT EXISTS threads (
  id INTEGER PRIMARY KEY, case_id INTEGER REFERENCES cases(id) ON DELETE SET NULL,
  kind TEXT NOT NULL, claim TEXT NOT NULL DEFAULT '', confidence TEXT NOT NULL,
  evidence_for TEXT NOT NULL DEFAULT '', evidence_against TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS thread_events (
  thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL, PRIMARY KEY (thread_id, event_id)
);
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY,
  event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
  thread_id INTEGER REFERENCES threads(id) ON DELETE CASCADE,
  url TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', quote TEXT NOT NULL DEFAULT '',
  reliability TEXT NOT NULL DEFAULT 'unknown', file TEXT, created_at INTEGER NOT NULL,
  CHECK (event_id IS NOT NULL OR thread_id IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '', files TEXT NOT NULL DEFAULT '[]', done INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS board (
  case_id INTEGER NOT NULL, event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  x REAL NOT NULL, y REAL NOT NULL, PRIMARY KEY (case_id, event_id)
);
"""
BUILTIN_KINDS = ("person", "organization", "place", "thing")
THREAD_KINDS = ("preceded", "caused", "funded", "same people", "covered up", "contradicts", "rhymes with")
CONFIDENCE = ("hunch", "plausible", "supported", "confirmed")
RELIABILITY = ("unknown", "doubtful", "mixed", "solid", "primary")
SESSION_IDLE = 15 * 60          # a session (unlocked app) ends after 15 minutes without a request
MAX_TRIES, LOCKOUT = 5, 30      # five wrong PINs -> wait 30 seconds


def now() -> int:
    return int(time.time())


class CaseStore:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.files = root / "files"
        self.files.mkdir(parents=True, exist_ok=True)
        self.path = root / "cases.db"
        self._local = threading.local()
        self.conn().executescript(SCHEMA)          # executescript manages its own transaction
        with self.tx() as c:
            c.executemany("INSERT OR IGNORE INTO kinds(name, builtin) VALUES (?, 1)", [(k,) for k in BUILTIN_KINDS])

    def conn(self) -> sqlite3.Connection:
        c = getattr(self._local, "c", None)
        if c is None:
            c = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
            c.row_factory = sqlite3.Row
            c.execute("PRAGMA journal_mode=WAL")
            c.execute("PRAGMA foreign_keys=ON")
            c.execute("PRAGMA busy_timeout=5000")
            self._local.c = c
        return c

    @contextmanager
    def tx(self):
        c = self.conn()
        c.execute("BEGIN IMMEDIATE")
        try:
            yield c
            c.execute("COMMIT")
        except BaseException:
            c.execute("ROLLBACK")
            raise


# ---------------------------------------------------------------------------------- PIN lock
class Lock:
    """The PIN only gates the app. Stored as a salted scrypt hash; sessions live in memory only."""

    def __init__(self, root: Path) -> None:
        self.file = root / "pin.json"
        self.sessions: dict[str, float] = {}
        self.fails, self.blocked_until = 0, 0.0
        self._mx = threading.Lock()

    def is_set(self) -> bool:
        return self.file.exists()

    @staticmethod
    def _hash(pin: str, salt: bytes) -> bytes:
        return hashlib.scrypt(pin.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)

    def set(self, pin: str) -> None:
        salt = secrets.token_bytes(16)
        self.file.write_text(json.dumps({"salt": salt.hex(), "hash": self._hash(pin, salt).hex()}))

    def check(self, pin: str) -> bool:
        with self._mx:
            if time.time() < self.blocked_until:
                raise HTTPException(status_code=429, detail=f"too many wrong PINs: wait {int(self.blocked_until - time.time()) + 1} s")
        d = json.loads(self.file.read_text())
        ok = hmac.compare_digest(self._hash(pin, bytes.fromhex(d["salt"])).hex(), d["hash"])
        with self._mx:
            if ok:
                self.fails = 0
            else:
                self.fails += 1
                if self.fails >= MAX_TRIES:
                    self.fails, self.blocked_until = 0, time.time() + LOCKOUT
        return ok

    def open(self) -> str:
        s = secrets.token_urlsafe(24)
        with self._mx:
            self.sessions[s] = time.time()
        return s

    def valid(self, s: Optional[str]) -> bool:
        if not s:
            return False
        with self._mx:
            t = self.sessions.get(s)
            if t is None or time.time() - t > SESSION_IDLE:
                self.sessions.pop(s, None)
                return False
            self.sessions[s] = time.time()
            return True

    def close(self, s: Optional[str] = None) -> None:
        with self._mx:
            if s is None:
                self.sessions.clear()
            else:
                self.sessions.pop(s, None)


# ----------------------------------------------------------------------------------- bodies
def _pin_ok(v: str) -> str:
    if not re.fullmatch(r"\d{4,12}", v or ""):
        raise ValueError("the PIN must be 4 to 12 digits")
    return v


class PinBody(BaseModel):
    pin: str
    old_pin: Optional[str] = None


class EntityRef(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    kind: str = "person"


class EventBody(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    when: str = Field(min_length=1, max_length=120)
    note: str = Field(default="", max_length=20000)
    place: str = Field(default="", max_length=200)
    entities: list[EntityRef] = Field(default_factory=list, max_length=50)
    case_ids: list[int] = Field(default_factory=list)
    source: Optional["SourceBody"] = None            # e.g. the page it was found in (from the Inbox)


class EventPatch(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=300)
    when: Optional[str] = Field(default=None, min_length=1, max_length=120)
    note: Optional[str] = Field(default=None, max_length=20000)
    place: Optional[str] = Field(default=None, max_length=200)
    entities: Optional[list[EntityRef]] = None
    case_ids: Optional[list[int]] = None


class CaseBody(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    note: str = Field(default="", max_length=20000)


class CasePatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    note: Optional[str] = Field(default=None, max_length=20000)


class KindBody(BaseModel):
    name: str = Field(min_length=1, max_length=40)


class EntityPatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    kind: Optional[str] = None
    note: Optional[str] = Field(default=None, max_length=5000)


class ThreadBody(BaseModel):
    event_ids: list[int] = Field(min_length=2, max_length=50)
    case_id: Optional[int] = None
    kind: Literal[THREAD_KINDS] = "preceded"
    claim: str = Field(default="", max_length=2000)
    confidence: Literal[CONFIDENCE] = "hunch"
    evidence_for: str = Field(default="", max_length=20000)
    evidence_against: str = Field(default="", max_length=20000)


class ThreadPatch(BaseModel):
    event_ids: Optional[list[int]] = Field(default=None, min_length=2, max_length=50)
    case_id: Optional[int] = None
    kind: Optional[Literal[THREAD_KINDS]] = None
    claim: Optional[str] = Field(default=None, max_length=2000)
    confidence: Optional[Literal[CONFIDENCE]] = None
    evidence_for: Optional[str] = Field(default=None, max_length=20000)
    evidence_against: Optional[str] = Field(default=None, max_length=20000)


class SourceBody(BaseModel):
    url: str = Field(default="", max_length=4000)
    title: str = Field(default="", max_length=500)
    quote: str = Field(default="", max_length=5000)
    reliability: Literal[RELIABILITY] = "unknown"
    file: Optional[str] = None                       # a file already stored (from an Inbox entry)
    event_id: Optional[int] = None
    thread_id: Optional[int] = None


EventBody.model_rebuild()


class BoardBody(BaseModel):
    positions: dict[int, tuple[float, float]]


class GroupSpec(BaseModel):
    """A group of events for the tools: explicit ids, or everything tied to an entity / in a case."""
    event_ids: list[int] = Field(default_factory=list)
    entity_id: Optional[int] = None
    case_id: Optional[int] = None


class WindowBody(BaseModel):
    event_id: int
    days: float = Field(gt=0, le=36500)


class LagBody(BaseModel):
    a: GroupSpec
    b: GroupSpec
    direction: Literal["after", "before", "either"] = "after"


class CoincidenceBody(LagBody):
    within_days: float = Field(gt=0, le=36500)
    shuffles: int = Field(1000, ge=100, le=20000)


class CyclesBody(BaseModel):
    group: GroupSpec
    custom_days: Optional[float] = Field(default=None, gt=1, le=36500)


class InboxMeta(BaseModel):
    original_url: str
    title: Optional[str] = None
    text: Optional[str] = None
    note: Optional[str] = None


# ---------------------------------------------------------------------------------- the router
def make_router(root: Path, require_token) -> tuple[APIRouter, CaseStore, Lock]:
    store = CaseStore(root)
    lock = Lock(root)
    r = APIRouter(prefix="/api/case", dependencies=[Depends(require_token)])

    def session(x_case_session: Optional[str] = Header(default=None), s: Optional[str] = Query(default=None)) -> str:
        if not lock.is_set():
            raise HTTPException(status_code=403, detail="set a PIN first")
        tok = x_case_session or s
        if not lock.valid(tok):
            raise HTTPException(status_code=423, detail="locked")
        return tok

    unlocked = [Depends(session)]

    # ------------------------------------------------------------------------- lock
    @r.get("/status")
    def status(x_case_session: Optional[str] = Header(default=None)):
        return {"pin_set": lock.is_set(), "unlocked": lock.is_set() and lock.valid(x_case_session)}

    @r.post("/pin")
    def set_pin(body: PinBody, x_case_session: Optional[str] = Header(default=None)):
        try:
            _pin_ok(body.pin)
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e))
        if lock.is_set():   # changing it needs the old PIN and an open session
            if not lock.valid(x_case_session) or not body.old_pin or not lock.check(body.old_pin):
                raise HTTPException(status_code=403, detail="the current PIN is needed to change it")
        lock.set(body.pin)
        lock.close()
        return {"session": lock.open()}

    @r.post("/unlock")
    def unlock(body: PinBody):
        if not lock.is_set():
            raise HTTPException(status_code=403, detail="set a PIN first")
        if not lock.check(body.pin):
            raise HTTPException(status_code=403, detail="wrong PIN")
        return {"session": lock.open()}

    @r.post("/lock")
    def do_lock(x_case_session: Optional[str] = Header(default=None)):
        lock.close(x_case_session)
        return {"ok": True}

    # --------------------------------------------- inbox (the extension: works while locked)
    @r.post("/inbox")
    def inbox_add(meta: str = Form(...), files: Optional[list[UploadFile]] = File(default=None)):
        """Write-only: saves a page for later. Returns nothing about what is already stored."""
        try:
            m = InboxMeta.model_validate_json(meta)
        except ValidationError as e:
            raise HTTPException(status_code=422, detail=e.errors(include_url=False, include_context=False))
        if not re.match(r"^https?://", m.original_url, re.I):
            raise HTTPException(status_code=422, detail="original_url must be http(s)")
        names = []
        for f in (files or [])[:8]:
            data = f.file.read(30 * 1024 * 1024 + 1)
            pi = process_image(data) if len(data) <= 30 * 1024 * 1024 else None
            if pi is None:
                continue
            name = f"{pi.sha256[:24]}.{pi.ext}"
            (store.files / name).write_bytes(pi.data)
            if name not in names:
                names.append(name)
        with store.tx() as c:
            c.execute("INSERT INTO inbox(url, title, text, note, files, created_at) VALUES (?,?,?,?,?,?)",
                      (m.original_url, (m.title or "")[:500], (m.text or "")[:200_000], (m.note or "")[:5000],
                       json.dumps(names), now()))
        return {"ok": True}

    # -------------------------------------------------------------------- everything
    @r.get("/all", dependencies=unlocked)
    def everything():
        """The whole board in one answer: a case library is small (thousands of events at most)."""
        c = store.conn()
        ev_ent: dict[int, list[int]] = {}
        for x in c.execute("SELECT event_id, entity_id FROM event_entities"):
            ev_ent.setdefault(x[0], []).append(x[1])
        ev_case: dict[int, list[int]] = {}
        for x in c.execute("SELECT case_id, event_id FROM case_events"):
            ev_case.setdefault(x[1], []).append(x[0])
        n_src: dict[int, int] = {x[0]: x[1] for x in c.execute(
            "SELECT event_id, COUNT(*) FROM sources WHERE event_id IS NOT NULL GROUP BY event_id")}
        events = [{**dict(e), "entities": ev_ent.get(e["id"], []), "cases": ev_case.get(e["id"], []),
                   "sources": n_src.get(e["id"], 0)} for e in c.execute("SELECT * FROM events ORDER BY t0, id")]
        th_ev: dict[int, list[int]] = {}
        for x in c.execute("SELECT thread_id, event_id FROM thread_events ORDER BY thread_id, pos"):
            th_ev.setdefault(x[0], []).append(x[1])
        threads = [{**dict(t), "events": th_ev.get(t["id"], [])} for t in c.execute("SELECT * FROM threads ORDER BY id")]
        board: dict[int, dict] = {}
        for x in c.execute("SELECT case_id, event_id, x, y FROM board"):
            board.setdefault(x[0], {})[x[1]] = [x[2], x[3]]
        # plain json.dumps: FastAPI's generic encoder walks every value first (several times slower here)
        return Response(json.dumps({
            "cases": [dict(x) for x in c.execute("SELECT * FROM cases ORDER BY name COLLATE NOCASE")],
            "kinds": [dict(x) for x in c.execute("SELECT * FROM kinds ORDER BY builtin DESC, name")],
            "entities": [dict(x) for x in c.execute("SELECT * FROM entities ORDER BY name COLLATE NOCASE")],
            "events": events, "threads": threads, "board": board,
            "inbox": c.execute("SELECT COUNT(*) FROM inbox WHERE done=0").fetchone()[0],
            "thread_kinds": THREAD_KINDS, "confidence": CONFIDENCE, "reliability": RELIABILITY,
        }, separators=(",", ":"), ensure_ascii=False), media_type="application/json")

    @r.post("/parse-date", dependencies=unlocked)
    def parse_date(body: dict):
        try:
            p = parse(str(body.get("when", "")))
        except DateError as e:
            return {"ok": False, "error": str(e)}
        return {"ok": True, **p, "from": to_text(p["t0"]), "to": to_text(p["t1"] - 1e-6)}

    # ------------------------------------------------------------------------ events
    def _entity_ids(c, refs: list[EntityRef]) -> list[int]:
        out = []
        for e in refs:
            kind = e.kind.strip().lower()
            if not c.execute("SELECT 1 FROM kinds WHERE name=?", (kind,)).fetchone():
                raise HTTPException(status_code=422, detail=f"unknown kind “{kind}”")
            name = re.sub(r"\s+", " ", e.name).strip()
            row = c.execute("SELECT id FROM entities WHERE name=? COLLATE NOCASE AND kind=?", (name, kind)).fetchone()
            out.append(row[0] if row else c.execute("INSERT INTO entities(name, kind) VALUES (?,?)", (name, kind)).lastrowid)
        return list(dict.fromkeys(out))

    def _date(when: str) -> dict:
        try:
            return parse(when)
        except DateError as e:
            raise HTTPException(status_code=422, detail=str(e))

    def _set_links(c, event_id: int, entity_ids=None, case_ids=None):
        if entity_ids is not None:
            c.execute("DELETE FROM event_entities WHERE event_id=?", (event_id,))
            c.executemany("INSERT INTO event_entities VALUES (?,?)", [(event_id, x) for x in entity_ids])
        if case_ids is not None:
            c.execute("DELETE FROM case_events WHERE event_id=?", (event_id,))
            known = {x[0] for x in c.execute("SELECT id FROM cases")}
            c.executemany("INSERT INTO case_events VALUES (?,?)", [(x, event_id) for x in dict.fromkeys(case_ids) if x in known])

    @r.post("/events", dependencies=unlocked)
    def add_event(body: EventBody):
        d = _date(body.when)
        with store.tx() as c:
            eid = c.execute("INSERT INTO events(title, note, place, when_text, t0, t1, precision, created_at) "
                            "VALUES (?,?,?,?,?,?,?,?)", (body.title.strip(), body.note, body.place.strip(), d["when"],
                                                          d["t0"], d["t1"], d["precision"], now())).lastrowid
            _set_links(c, eid, _entity_ids(c, body.entities), body.case_ids)
            if body.source:
                _add_source(c, body.source.model_copy(update={"event_id": eid, "thread_id": None}))
        return {"id": eid}

    @r.patch("/events/{eid}", dependencies=unlocked)
    def edit_event(eid: int, body: EventPatch):
        with store.tx() as c:
            if not c.execute("SELECT 1 FROM events WHERE id=?", (eid,)).fetchone():
                raise HTTPException(status_code=404, detail="not found")
            if body.when is not None:
                d = _date(body.when)
                c.execute("UPDATE events SET when_text=?, t0=?, t1=?, precision=? WHERE id=?",
                          (d["when"], d["t0"], d["t1"], d["precision"], eid))
            for col in ("title", "note", "place"):
                v = getattr(body, col)
                if v is not None:
                    c.execute(f"UPDATE events SET {col}=? WHERE id=?", (v.strip() if col != "note" else v, eid))
            _set_links(c, eid, _entity_ids(c, body.entities) if body.entities is not None else None, body.case_ids)
        return {"ok": True}

    @r.delete("/events/{eid}", dependencies=unlocked)
    def delete_event(eid: int):
        with store.tx() as c:
            # a thread needs two events: one left behind by this delete goes too
            for (tid,) in c.execute("SELECT thread_id FROM thread_events WHERE event_id=?", (eid,)).fetchall():
                if c.execute("SELECT COUNT(*) FROM thread_events WHERE thread_id=?", (tid,)).fetchone()[0] <= 2:
                    c.execute("DELETE FROM threads WHERE id=?", (tid,))
            gone = c.execute("DELETE FROM events WHERE id=?", (eid,)).rowcount
        if not gone:
            raise HTTPException(status_code=404, detail="not found")
        return {"ok": True}

    @r.get("/events/{eid}", dependencies=unlocked)
    def event_detail(eid: int):
        c = store.conn()
        e = c.execute("SELECT * FROM events WHERE id=?", (eid,)).fetchone()
        if not e:
            raise HTTPException(status_code=404, detail="not found")
        return {**dict(e), "from": to_text(e["t0"]), "to": to_text(e["t1"] - 1e-6),
                "sources": [dict(s) for s in c.execute("SELECT * FROM sources WHERE event_id=? ORDER BY id", (eid,))]}

    # --------------------------------------------------------- cases, kinds, entities
    @r.post("/cases", dependencies=unlocked)
    def add_case(body: CaseBody):
        with store.tx() as c:
            return {"id": c.execute("INSERT INTO cases(name, note, created_at) VALUES (?,?,?)",
                                    (body.name.strip(), body.note, now())).lastrowid}

    @r.patch("/cases/{cid}", dependencies=unlocked)
    def edit_case(cid: int, body: CasePatch):
        with store.tx() as c:
            for col in ("name", "note"):
                v = getattr(body, col)
                if v is not None:
                    c.execute(f"UPDATE cases SET {col}=? WHERE id=?", (v, cid))
        return {"ok": True}

    @r.delete("/cases/{cid}", dependencies=unlocked)
    def delete_case(cid: int):
        """The case goes; its events stay (they may belong to other cases) and its threads become loose."""
        with store.tx() as c:
            c.execute("DELETE FROM board WHERE case_id=?", (cid,))
            c.execute("DELETE FROM cases WHERE id=?", (cid,))
        return {"ok": True}

    @r.post("/kinds", dependencies=unlocked)
    def add_kind(body: KindBody):
        name = re.sub(r"\s+", " ", body.name).strip().lower()
        with store.tx() as c:
            c.execute("INSERT OR IGNORE INTO kinds(name) VALUES (?)", (name,))
        return {"name": name}

    @r.delete("/kinds/{name}", dependencies=unlocked)
    def delete_kind(name: str):
        with store.tx() as c:
            row = c.execute("SELECT builtin FROM kinds WHERE name=?", (name,)).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="not found")
            if row[0]:
                raise HTTPException(status_code=409, detail="built-in kinds stay")
            if c.execute("SELECT 1 FROM entities WHERE kind=?", (name,)).fetchone():
                raise HTTPException(status_code=409, detail="some entities still use this kind")
            c.execute("DELETE FROM kinds WHERE name=?", (name,))
        return {"ok": True}

    @r.patch("/entities/{xid}", dependencies=unlocked)
    def edit_entity(xid: int, body: EntityPatch):
        with store.tx() as c:
            if body.kind is not None and not c.execute("SELECT 1 FROM kinds WHERE name=?", (body.kind,)).fetchone():
                raise HTTPException(status_code=422, detail="unknown kind")
            try:
                for col in ("name", "kind", "note"):
                    v = getattr(body, col)
                    if v is not None:
                        c.execute(f"UPDATE entities SET {col}=? WHERE id=?", (v.strip() if col != "note" else v, xid))
            except sqlite3.IntegrityError:
                raise HTTPException(status_code=409, detail="another entity already has that name and kind")
        return {"ok": True}

    @r.delete("/entities/{xid}", dependencies=unlocked)
    def delete_entity(xid: int):
        with store.tx() as c:
            c.execute("DELETE FROM entities WHERE id=?", (xid,))
        return {"ok": True}

    # ----------------------------------------------------------------------- threads
    def _thread_events(c, tid: int, ids: list[int]):
        ids = list(dict.fromkeys(ids))
        if len(ids) < 2:
            raise HTTPException(status_code=422, detail="a thread joins at least two events")
        known = {x[0] for x in c.execute(f"SELECT id FROM events WHERE id IN ({','.join('?' * len(ids))})", ids)}
        if len(known) != len(ids):
            raise HTTPException(status_code=404, detail="an event in this thread doesn't exist")
        c.execute("DELETE FROM thread_events WHERE thread_id=?", (tid,))
        c.executemany("INSERT INTO thread_events VALUES (?,?,?)", [(tid, e, k) for k, e in enumerate(ids)])

    @r.post("/threads", dependencies=unlocked)
    def add_thread(body: ThreadBody):
        with store.tx() as c:
            tid = c.execute("INSERT INTO threads(case_id, kind, claim, confidence, evidence_for, evidence_against, created_at) "
                            "VALUES (?,?,?,?,?,?,?)", (body.case_id, body.kind, body.claim, body.confidence,
                                                       body.evidence_for, body.evidence_against, now())).lastrowid
            _thread_events(c, tid, body.event_ids)
        return {"id": tid}

    @r.patch("/threads/{tid}", dependencies=unlocked)
    def edit_thread(tid: int, body: ThreadPatch):
        with store.tx() as c:
            if not c.execute("SELECT 1 FROM threads WHERE id=?", (tid,)).fetchone():
                raise HTTPException(status_code=404, detail="not found")
            data = body.model_dump(exclude_unset=True)
            for col in ("case_id", "kind", "claim", "confidence", "evidence_for", "evidence_against"):
                if col in data:
                    c.execute(f"UPDATE threads SET {col}=? WHERE id=?", (data[col], tid))
            if body.event_ids is not None:
                _thread_events(c, tid, body.event_ids)
        return {"ok": True}

    @r.delete("/threads/{tid}", dependencies=unlocked)
    def delete_thread(tid: int):
        with store.tx() as c:
            c.execute("DELETE FROM threads WHERE id=?", (tid,))
        return {"ok": True}

    @r.get("/threads/{tid}", dependencies=unlocked)
    def thread_detail(tid: int):
        c = store.conn()
        t = c.execute("SELECT * FROM threads WHERE id=?", (tid,)).fetchone()
        if not t:
            raise HTTPException(status_code=404, detail="not found")
        return {**dict(t), "events": [x[0] for x in c.execute("SELECT event_id FROM thread_events WHERE thread_id=? ORDER BY pos", (tid,))],
                "sources": [dict(s) for s in c.execute("SELECT * FROM sources WHERE thread_id=? ORDER BY id", (tid,))]}

    # ----------------------------------------------------------------------- sources
    def _add_source(c, s: SourceBody) -> int:
        if (s.event_id is None) == (s.thread_id is None):
            raise HTTPException(status_code=422, detail="a source belongs to one event or one thread")
        if s.file and not (store.files / s.file).is_file():
            raise HTTPException(status_code=422, detail="unknown file")
        return c.execute("INSERT INTO sources(event_id, thread_id, url, title, quote, reliability, file, created_at) "
                         "VALUES (?,?,?,?,?,?,?,?)", (s.event_id, s.thread_id, s.url, s.title, s.quote, s.reliability,
                                                      s.file, now())).lastrowid

    @r.post("/sources", dependencies=unlocked)
    def add_source(body: SourceBody):
        with store.tx() as c:
            return {"id": _add_source(c, body)}

    @r.patch("/sources/{sid}", dependencies=unlocked)
    def edit_source(sid: int, body: dict):
        with store.tx() as c:
            for col in ("url", "title", "quote", "reliability"):
                if col in body:
                    if col == "reliability" and body[col] not in RELIABILITY:
                        raise HTTPException(status_code=422, detail="unknown reliability")
                    c.execute(f"UPDATE sources SET {col}=? WHERE id=?", (str(body[col])[:5000], sid))
        return {"ok": True}

    @r.delete("/sources/{sid}", dependencies=unlocked)
    def delete_source(sid: int):
        with store.tx() as c:
            c.execute("DELETE FROM sources WHERE id=?", (sid,))
        return {"ok": True}

    @r.get("/files/{name}", dependencies=unlocked)
    def get_file(name: str):
        if not re.fullmatch(r"[0-9a-f]{24}\.[a-z0-9]{2,5}", name) or not (store.files / name).is_file():
            raise HTTPException(status_code=404, detail="not found")
        return FileResponse(store.files / name, media_type=mimetypes.guess_type(name)[0] or "application/octet-stream",
                            headers={"Cache-Control": "private, max-age=3600"})

    # -------------------------------------------------------------------------- inbox
    @r.get("/inbox", dependencies=unlocked)
    def inbox_list(done: bool = False):
        rows = store.conn().execute("SELECT id, url, title, note, files, done, created_at, LENGTH(text) AS chars "
                                    "FROM inbox WHERE done=? ORDER BY id DESC", (int(done),))
        return [{**dict(x), "files": json.loads(x["files"])} for x in rows]

    @r.get("/inbox/{iid}", dependencies=unlocked)
    def inbox_item(iid: int):
        x = store.conn().execute("SELECT * FROM inbox WHERE id=?", (iid,)).fetchone()
        if not x:
            raise HTTPException(status_code=404, detail="not found")
        return {**dict(x), "files": json.loads(x["files"])}

    @r.post("/inbox/{iid}/dates", dependencies=unlocked)
    def inbox_dates(iid: int):
        """Only when asked: every date mentioned in the saved page, as an editable draft event."""
        x = store.conn().execute("SELECT title, text, note FROM inbox WHERE id=?", (iid,)).fetchone()
        if not x:
            raise HTTPException(status_code=404, detail="not found")
        text = "\n".join(t for t in (x["title"], x["note"], x["text"]) if t)
        return [{**p, "from": to_text(p["t0"]), "to": to_text(p["t1"] - 1e-6)} for p in find_dates(text)]

    @r.patch("/inbox/{iid}", dependencies=unlocked)
    def inbox_mark(iid: int, body: dict):
        with store.tx() as c:
            c.execute("UPDATE inbox SET done=? WHERE id=?", (int(bool(body.get("done", True))), iid))
        return {"ok": True}

    @r.delete("/inbox/{iid}", dependencies=unlocked)
    def inbox_delete(iid: int):
        with store.tx() as c:
            c.execute("DELETE FROM inbox WHERE id=?", (iid,))
        return {"ok": True}

    # -------------------------------------------------------------------------- board
    @r.put("/board/{cid}", dependencies=unlocked)
    def board_save(cid: int, body: BoardBody):
        """Where cards sit on the red-string board (case 0 = all events)."""
        with store.tx() as c:
            c.executemany("INSERT OR REPLACE INTO board(case_id, event_id, x, y) SELECT ?,?,?,? "
                          "WHERE EXISTS (SELECT 1 FROM events WHERE id=?)",
                          [(cid, e, float(x), float(y), e) for e, (x, y) in body.positions.items()])
        return {"ok": True}

    # -------------------------------------------------------------------------- tools
    def _group(g: GroupSpec) -> list[dict]:
        c = store.conn()
        if g.entity_id is not None:
            sql, arg = "SELECT e.* FROM events e JOIN event_entities x ON x.event_id=e.id WHERE x.entity_id=?", [g.entity_id]
        elif g.case_id is not None:
            sql, arg = "SELECT e.* FROM events e JOIN case_events x ON x.event_id=e.id WHERE x.case_id=?", [g.case_id]
        else:
            ids = list(dict.fromkeys(g.event_ids))[:5000]
            sql, arg = f"SELECT * FROM events WHERE id IN ({','.join('?' * len(ids)) or 'NULL'})", ids
        return [dict(x) for x in c.execute(sql + " ORDER BY t0", arg)]

    def _tool(fn, *a, **k):
        try:
            return fn(*a, **k)
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e))

    @r.post("/tools/window", dependencies=unlocked)
    def tool_window(body: WindowBody):
        c = store.conn()
        center = c.execute("SELECT * FROM events WHERE id=?", (body.event_id,)).fetchone()
        if not center:
            raise HTTPException(status_code=404, detail="not found")
        return {"ids": casetools.window([dict(x) for x in c.execute("SELECT id, t0, t1 FROM events")], dict(center), body.days)}

    @r.post("/tools/lag", dependencies=unlocked)
    def tool_lag(body: LagBody):
        A, B = _group(body.a), _group(body.b)
        if not A or not B:
            raise HTTPException(status_code=422, detail="both groups need events")
        return _tool(casetools.lag, A, B, body.direction)

    @r.post("/tools/coincidence", dependencies=unlocked)
    def tool_coincidence(body: CoincidenceBody):
        return _tool(casetools.coincidence, _group(body.a), _group(body.b), body.within_days, body.direction, body.shuffles)

    @r.post("/tools/cycles", dependencies=unlocked)
    def tool_cycles(body: CyclesBody):
        periods = dict(casetools.PERIODS)
        if body.custom_days:
            periods[f"{body.custom_days:g} days"] = body.custom_days
        return _tool(casetools.cycles, _group(body.group), periods)

    # ------------------------------------------------------------------------- report
    @r.get("/cases/{cid}/report.md", dependencies=unlocked)
    def report(cid: int):
        c = store.conn()
        case = c.execute("SELECT * FROM cases WHERE id=?", (cid,)).fetchone()
        if not case:
            raise HTTPException(status_code=404, detail="not found")
        md = case_report(c, case)
        fname = re.sub(r"[^A-Za-z0-9._-]+", "-", case["name"]).strip("-") or "case"
        return Response(md, media_type="text/markdown; charset=utf-8",
                        headers={"Content-Disposition": f'attachment; filename="{fname}.md"'})

    return r, store, lock


def _md(s: str) -> str:
    return (s or "").replace("\r", "").strip()


def case_report(c, case) -> str:
    """A case as Markdown: what it claims, the timeline, every thread with evidence for and against, sources."""
    events = c.execute("SELECT e.* FROM events e JOIN case_events x ON x.event_id=e.id WHERE x.case_id=? ORDER BY e.t0, e.id",
                       (case["id"],)).fetchall()
    ids = {e["id"] for e in events}
    ents: dict[int, list[str]] = {}
    for x in c.execute("SELECT ee.event_id, en.name, en.kind FROM event_entities ee JOIN entities en ON en.id=ee.entity_id"):
        if x[0] in ids:
            ents.setdefault(x[0], []).append(f"{x[1]} ({x[2]})")
    num = {e["id"]: k + 1 for k, e in enumerate(events)}
    out = [f"# {case['name']}", ""]
    if _md(case["note"]):
        out += [_md(case["note"]), ""]
    out += [f"*{len(events)} events. Exported from Aether Case Board on {time.strftime('%Y-%m-%d')}.*", "", "## Timeline", ""]
    for e in events:
        who = f" — {', '.join(ents[e['id']])}" if e["id"] in ents else ""
        where = f" — {e['place']}" if e["place"] else ""
        out.append(f"{num[e['id']]}. **{e['when_text']}** ({e['precision']}, {to_text(e['t0'])} to {to_text(e['t1'] - 1e-6)}): "
                   f"{e['title']}{who}{where}")
        if _md(e["note"]):
            out.append(f"   > {_md(e['note']).replace(chr(10), chr(10) + '   > ')}")
    threads = c.execute("SELECT * FROM threads WHERE case_id=? ORDER BY id", (case["id"],)).fetchall()
    out += ["", "## Threads", ""]
    if not threads:
        out.append("*No threads yet.*")
    for t in threads:
        evs = [x[0] for x in c.execute("SELECT event_id FROM thread_events WHERE thread_id=? ORDER BY pos", (t["id"],))]
        chain = " → ".join(f"#{num[e]}" if e in num else f"(event {e}, outside this case)" for e in evs)
        out += [f"### {t['kind'].capitalize()}: {chain}", "", f"**Claim:** {_md(t['claim']) or '(none written)'}  ",
                f"**Confidence:** {t['confidence']}", ""]
        if _md(t["evidence_for"]):
            out += ["**Evidence for**", "", _md(t["evidence_for"]), ""]
        out += ["**Evidence against**", "", _md(t["evidence_against"]) or "*None written down. Worth looking for.*", ""]
        srcs = c.execute("SELECT * FROM sources WHERE thread_id=? ORDER BY id", (t["id"],)).fetchall()
        if srcs:
            out += ["Sources: " + "; ".join(_src(s) for s in srcs), ""]
    src_rows = [(num[s["event_id"]], s) for s in c.execute("SELECT * FROM sources WHERE event_id IS NOT NULL ORDER BY event_id, id")
                if s["event_id"] in num]
    out += ["## Sources", ""]
    if not src_rows:
        out.append("*No sources attached.*")
    for n, s in src_rows:
        out.append(f"- #{n}: {_src(s)}" + (f"\n  > {_md(s['quote'])}" if _md(s["quote"]) else ""))
    return "\n".join(out).rstrip() + "\n"


def _src(s) -> str:
    label = s["title"] or s["url"] or (s["file"] or "file")
    link = f"[{label}]({s['url']})" if s["url"] else label
    return f"{link} (reliability: {s['reliability']})"
