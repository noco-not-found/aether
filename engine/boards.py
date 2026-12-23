"""Boards: free-form canvases (blank canvas, moodboard, North Star) made from saved pictures.

A board is one JSON document. It only refers to pictures by asset id, so the same picture can be on
many boards, deleting a board never touches the library, and a picture deleted from the library
simply leaves an empty frame on the board."""
from __future__ import annotations

import json
from typing import Literal, Optional
from urllib.parse import quote

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from . import repo
from .db import DB

MAX_DOC = 3_000_000     # characters of JSON; a 300-item board is about 60,000
MAX_ITEMS = 2000
Kind = Literal["canvas", "mood", "star"]


class NewBoard(BaseModel):
    name: str = Field(default="", max_length=120)
    kind: Kind
    doc: dict = Field(default_factory=dict)


class BoardPatch(BaseModel):
    name: Optional[str] = Field(default=None, max_length=120)
    doc: Optional[dict] = None
    rev: Optional[int] = None    # the revision this edit started from


def _dump(doc: dict) -> str:
    items = doc.get("items", [])
    if not isinstance(items, list) or len(items) > MAX_ITEMS or not all(isinstance(i, dict) for i in items):
        raise HTTPException(status_code=422, detail="bad board")
    s = json.dumps(doc, separators=(",", ":"), ensure_ascii=False)
    if len(s) > MAX_DOC:
        raise HTTPException(status_code=413, detail="board too big")
    return s


def _assets(c, docs: list[dict]) -> dict:
    ids = sorted({i["a"] for d in docs for i in d.get("items", []) if type(i.get("a")) is int})
    out = {}
    for n in range(0, len(ids), 500):
        part = ids[n:n + 500]
        for a in c.execute(
            "SELECT a.id, a.item_id, a.path, a.thumb, a.w, a.h, a.color, i.title FROM assets a "
            f"JOIN items i ON i.id=a.item_id WHERE a.id IN ({','.join('?' * len(part))})", part):
            out[a["id"]] = {"item": a["item_id"], "url": f"/files/originals/{quote(a['path'])}",
                            "thumb": f"/files/thumbs/{a['thumb']}", "w": a["w"], "h": a["h"],
                            "color": a["color"], "title": a["title"]}
    return out


def _row(r) -> dict:
    return {"id": r["id"], "name": r["name"], "kind": r["kind"], "rev": r["rev"],
            "created_at": r["created_at"], "updated_at": r["updated_at"], "doc": json.loads(r["doc"])}


def router(db: DB) -> APIRouter:
    api = APIRouter(prefix="/boards")

    def one(board_id: int) -> dict:
        r = db.conn().execute("SELECT * FROM boards WHERE id=?", (board_id,)).fetchone()
        if r is None:
            raise HTTPException(status_code=404, detail="not found")
        return _row(r)

    @api.get("")
    def list_boards():
        boards = [_row(r) for r in db.conn().execute("SELECT * FROM boards ORDER BY updated_at DESC, id DESC")]
        return {"boards": boards, "assets": _assets(db.conn(), [b["doc"] for b in boards])}

    @api.post("")
    def create(body: NewBoard):
        doc, now = _dump(body.doc), repo.now()
        with db.tx() as c:
            cur = c.execute("INSERT INTO boards(name, kind, doc, created_at, updated_at) VALUES (?,?,?,?,?)",
                            (body.name.strip(), body.kind, doc, now, now))
        return one(cur.lastrowid)

    @api.get("/{board_id}")
    def get(board_id: int):
        b = one(board_id)
        return {**b, "assets": _assets(db.conn(), [b["doc"]])}

    @api.patch("/{board_id}")
    def patch(board_id: int, body: BoardPatch):
        doc = _dump(body.doc) if body.doc is not None else None
        with db.tx() as c:
            r = c.execute("SELECT rev FROM boards WHERE id=?", (board_id,)).fetchone()
            if r is None:
                raise HTTPException(status_code=404, detail="not found")
            if doc is not None and body.rev is not None and body.rev != r["rev"]:
                raise HTTPException(status_code=409, detail="changed elsewhere")   # open in two windows
            c.execute("UPDATE boards SET name=COALESCE(?, name), doc=COALESCE(?, doc), rev=rev+?, updated_at=? WHERE id=?",
                      (body.name.strip() if body.name is not None else None, doc, 1 if doc else 0, repo.now(), board_id))
            return {"rev": r["rev"] + (1 if doc else 0)}

    @api.delete("/{board_id}")
    def delete(board_id: int):
        with db.tx() as c:
            if not c.execute("DELETE FROM boards WHERE id=?", (board_id,)).rowcount:
                raise HTTPException(status_code=404, detail="not found")
        return {"ok": True}

    return api
