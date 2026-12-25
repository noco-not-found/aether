"""SQLite layer: WAL mode, per-thread connections, explicit transactions."""
from __future__ import annotations

import sqlite3
import threading
from contextlib import contextmanager

SCHEMA_VERSION = 8


def new_id(table: str) -> str:
    """SQL for the id of a new row in `items` or `assets`. SQLite gives a deleted newest row's id to the next
    one, but ids are remembered outside these tables (boards, picture sizes, an open graph), so a new save
    would be taken for the deleted one. This never gives an id twice; the triggers note the deleted ones."""
    return (f"(SELECT 1 + MAX(COALESCE((SELECT MAX(id) FROM {table}), 0), "
            f"COALESCE((SELECT high FROM last_ids WHERE name='{table}'), 0)))")


SCHEMA = """
CREATE TABLE IF NOT EXISTS items (
  id             INTEGER PRIMARY KEY,
  url_canonical  TEXT NOT NULL UNIQUE,
  original_url   TEXT NOT NULL,
  source         TEXT NOT NULL,              -- youtube, x, instagram, pinterest, tumblr, wikipedia, web
  type           TEXT NOT NULL,              -- video, post, image, article, page
  author         TEXT,
  title          TEXT,
  text           TEXT,
  note           TEXT,
  embed_provider TEXT,
  embed_id       TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  embed_stale    INTEGER NOT NULL DEFAULT 1,
  parent_id      INTEGER REFERENCES items(id) ON DELETE CASCADE,  -- a moment in a video: the video it belongs to
  at_s           INTEGER                     -- ...and the second it starts at
);
CREATE INDEX IF NOT EXISTS idx_items_created ON items(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_source  ON items(source);

CREATE TABLE IF NOT EXISTS assets (
  id        INTEGER PRIMARY KEY,
  item_id   INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  kind      TEXT NOT NULL DEFAULT 'image',   -- image, screenshot, video (poster of an online video), gif; own files: movie, audio, doc
  path      TEXT NOT NULL,                   -- relative to storage/originals
  thumb     TEXT NOT NULL,                   -- file name in storage/thumbs
  w INTEGER, h INTEGER,                      -- original size
  tw INTEGER, th INTEGER,                    -- thumbnail size (drives grid layout)
  color     TEXT,                            -- average colour, used as placeholder
  sha256    TEXT NOT NULL,
  phash     TEXT,
  src_url   TEXT,
  ocr_text  TEXT,
  position  INTEGER NOT NULL DEFAULT 0,
  media_url   TEXT,                          -- video: where it streams from (never downloaded); Instagram: instagram:<code>:<slide>
  loop_path   TEXT,                          -- gif: the small looping MP4, relative to storage/originals
  duration_ms INTEGER,                       -- video length, for the card badge
  file_path   TEXT,                          -- your own file: the copy, relative to storage/originals
  link_path   TEXT,                          -- your own big file: where it is on this PC (not copied)
  file_name   TEXT,
  file_size   INTEGER,
  gen         INTEGER NOT NULL DEFAULT 0,    -- 1: the picture is a painted cover, not what the file looks like
  UNIQUE(item_id, sha256)
);
CREATE INDEX IF NOT EXISTS idx_assets_item ON assets(item_id, position);
CREATE INDEX IF NOT EXISTS idx_assets_sha  ON assets(sha256);

CREATE TABLE IF NOT EXISTS tags (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS item_tags (
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  tag_id  INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
  origin  TEXT NOT NULL DEFAULT 'manual',    -- manual | auto | suggested | accepted
  PRIMARY KEY (item_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_item_tags_tag ON item_tags(tag_id);

CREATE TABLE IF NOT EXISTS jobs (
  id          INTEGER PRIMARY KEY,
  type        TEXT NOT NULL,
  item_id     INTEGER REFERENCES items(id)  ON DELETE CASCADE,
  asset_id    INTEGER REFERENCES assets(id) ON DELETE CASCADE,
  status      TEXT NOT NULL DEFAULT 'pending', -- pending | running | done | failed | skipped
  attempts    INTEGER NOT NULL DEFAULT 0,
  error       TEXT,
  run_after   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE(type, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, run_after);

CREATE TABLE IF NOT EXISTS embeddings (
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL,                     -- image | text
  model   TEXT NOT NULL,                     -- model name + variant
  dim     INTEGER NOT NULL,
  vector  BLOB NOT NULL,                     -- float32, L2-normalised
  src_hash TEXT,                             -- hash of what was embedded: unchanged input is never re-embedded
  PRIMARY KEY (item_id, kind)
);

-- Latest clustering run (replaced as a whole by every run).
CREATE TABLE IF NOT EXISTS clusters (
  id       INTEGER PRIMARY KEY,
  name     TEXT NOT NULL,
  keywords TEXT NOT NULL DEFAULT '[]',       -- JSON list of the terms behind the name
  size     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS item_clusters (
  item_id    INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  cluster_id INTEGER REFERENCES clusters(id) ON DELETE CASCADE,   -- NULL: fits no cluster
  x REAL, y REAL                             -- 2-D position for a map view
);
CREATE INDEX IF NOT EXISTS idx_item_clusters_c ON item_clusters(cluster_id);
-- Links you draw by hand in the graph: one-way arrows, src -> dst.
CREATE TABLE IF NOT EXISTS links (
  src        INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  dst        INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (src, dst),
  CHECK (src <> dst)
);
CREATE INDEX IF NOT EXISTS idx_links_dst ON links(dst);
-- Automatic links you deleted in the graph (similarity or shared-tag), so they stay gone.
-- a < b (these links have no direction); tag = '' for similarity links.
CREATE TABLE IF NOT EXISTS last_ids (        -- the highest id ever deleted, see new_id()
  name TEXT PRIMARY KEY,
  high INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS items_last_id AFTER DELETE ON items BEGIN
  INSERT INTO last_ids(name, high) VALUES ('items', OLD.id) ON CONFLICT(name) DO UPDATE SET high=MAX(high, excluded.high);
END;
CREATE TRIGGER IF NOT EXISTS assets_last_id AFTER DELETE ON assets BEGIN
  INSERT INTO last_ids(name, high) VALUES ('assets', OLD.id) ON CONFLICT(name) DO UPDATE SET high=MAX(high, excluded.high);
END;

CREATE TABLE IF NOT EXISTS prefs (           -- small library-wide settings, e.g. hidden tags
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hidden_links (
  a          INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  b          INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('sim','tag')),
  tag        TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b, kind, tag)
);
CREATE TABLE IF NOT EXISTS boards (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL,                  -- canvas | mood | star (North Star)
  doc        TEXT NOT NULL,                  -- JSON: what is on it and where; pictures are asset ids
  rev        INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY, value TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
  title, text, ocr, tags, author,
  tokenize = 'porter unicode61'
);
"""


class DB:
    """One SQLite connection per thread; writes go through tx()."""

    def __init__(self, path) -> None:
        self.path = str(path)
        self._local = threading.local()

    def conn(self) -> sqlite3.Connection:
        c = getattr(self._local, "c", None)
        if c is None:
            c = sqlite3.connect(self.path, isolation_level=None, timeout=30)
            c.row_factory = sqlite3.Row
            c.execute("PRAGMA journal_mode=WAL")
            c.execute("PRAGMA synchronous=NORMAL")
            c.execute("PRAGMA foreign_keys=ON")
            c.execute("PRAGMA busy_timeout=30000")
            self._local.c = c
        return c

    @contextmanager
    def tx(self):
        c = self.conn()
        c.execute("BEGIN IMMEDIATE")
        try:
            yield c
        except BaseException:
            c.execute("ROLLBACK")
            raise
        else:
            c.execute("COMMIT")

    def init(self) -> None:
        c = self.conn()
        c.executescript(SCHEMA)
        # v1 -> v2: columns added to tables that already exist in users' databases
        def has(table: str, col: str) -> bool:
            return any(r[1] == col for r in c.execute(f"PRAGMA table_info({table})"))
        if not has("items", "embed_stale"):
            # a counter, not a flag: bumped on every change, and only reset if it still has the value
            # the embedder saw, so an edit made while embedding is never lost. Existing rows start dirty.
            c.execute("ALTER TABLE items ADD COLUMN embed_stale INTEGER NOT NULL DEFAULT 1")
        if not has("items", "parent_id"):   # 1.4.0: moments in a video
            c.execute("ALTER TABLE items ADD COLUMN parent_id INTEGER REFERENCES items(id) ON DELETE CASCADE")
            c.execute("ALTER TABLE items ADD COLUMN at_s INTEGER")
        c.execute("CREATE INDEX IF NOT EXISTS idx_items_parent ON items(parent_id) WHERE parent_id IS NOT NULL")
        if not has("embeddings", "src_hash"):
            c.execute("ALTER TABLE embeddings ADD COLUMN src_hash TEXT")
        for col, typ in (("media_url", "TEXT"), ("loop_path", "TEXT"), ("duration_ms", "INTEGER"),
                         # 1.2.0: your own files
                         ("file_path", "TEXT"), ("link_path", "TEXT"), ("file_name", "TEXT"), ("file_size", "INTEGER"),
                         ("gen", "INTEGER NOT NULL DEFAULT 0")):
            if not has("assets", col):  # 1.0.4: X videos (stream link) and GIFs (looping file)
                c.execute(f"ALTER TABLE assets ADD COLUMN {col} {typ}")
        # the job loop asks "anything to embed?" before every job: answer it without scanning every item
        c.execute("CREATE INDEX IF NOT EXISTS idx_items_stale ON items(id) WHERE embed_stale>0")
        # "have the vectors changed?" is asked before every search, related list and graph: answered from
        # this small index instead of reading every vector row (21 ms at 3,000 items)
        c.execute("CREATE INDEX IF NOT EXISTS idx_embeddings_kind_model ON embeddings(kind, model)")
        c.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
