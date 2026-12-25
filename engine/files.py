"""Your own files: pictures, video, audio and documents added by dropping or pasting them.

Space is never spent twice. A file is copied into the library only up to COPY_LIMIT; bigger ones are
linked where they are. Files are recognised by content, so adding the same one again (or one already
saved from the web) finds the existing save. Only known, inert file types are accepted: nothing that
could run code, and no HTML or SVG, which would run as part of Aether's own page."""
from __future__ import annotations

import hashlib
import io
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
import zipfile
from pathlib import Path
from typing import BinaryIO, Optional
from urllib.parse import quote
from xml.etree import ElementTree

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, ImageDraw, ImageFont, ImageStat
from pydantic import BaseModel, Field

from . import jobs, repo
from .config import Paths
from .db import DB, new_id
from .images import ProcessedImage, process_image

log = logging.getLogger("aether.files")
COPY_LIMIT = 100 * 1024 * 1024
KEEP_FREE = 500 * 1024 * 1024          # never fill the disk to the last byte
POSTER_MAX = 1400                       # px, longest side of a generated cover
TEXT_LIMIT = 200_000

MIME = {
    "image": {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp", "gif": "image/gif",
              "bmp": "image/bmp", "tif": "image/tiff", "tiff": "image/tiff", "avif": "image/avif"},
    "video": {"mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/mp4", "webm": "video/webm", "mkv": "video/x-matroska"},
    "audio": {"mp3": "audio/mpeg", "wav": "audio/wav", "m4a": "audio/mp4", "aac": "audio/aac", "ogg": "audio/ogg",
              "oga": "audio/ogg", "opus": "audio/ogg", "flac": "audio/flac"},
    "document": {"pdf": "application/pdf", "txt": "text/plain; charset=utf-8", "md": "text/plain; charset=utf-8",
                 "markdown": "text/plain; charset=utf-8", "csv": "text/plain; charset=utf-8",
                 "docx": "application/octet-stream", "pptx": "application/octet-stream", "xlsx": "application/octet-stream",
                 "odt": "application/octet-stream", "doc": "application/octet-stream", "ppt": "application/octet-stream",
                 "xls": "application/octet-stream"},
}
KIND = {ext: kind for kind, exts in MIME.items() for ext in exts}
ASSET_KIND = {"video": "movie", "audio": "audio", "document": "doc"}    # assets.kind; pictures keep image/gif


def ext_of(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def mime_of(name: str) -> str:
    e = ext_of(name)
    return MIME[KIND[e]][e] if e in KIND else "application/octet-stream"


def safe_name(name: str) -> str:
    """The user's own file name, minus what Windows can't store."""
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name.replace("\\", "/").rsplit("/", 1)[-1]).strip(" .")
    stem, dot, ext = name.rpartition(".")
    stem = (stem or "file")[:100].rstrip(" .") or "file"
    if re.fullmatch(r"(con|prn|aux|nul|com\d|lpt\d)", stem.split(".")[0], re.I):
        stem = "_" + stem
    return f"{stem}.{ext.lower()}"


def digest(f: BinaryIO) -> tuple[str, int]:
    h, n = hashlib.sha256(), 0
    f.seek(0)
    while chunk := f.read(1 << 20):
        h.update(chunk)
        n += len(chunk)
    f.seek(0)
    return h.hexdigest(), n


def fingerprint(path: Path) -> str:
    """Big linked files: size plus both ends, so a 20 GB video is recognised without reading all of it."""
    size = path.stat().st_size
    h = hashlib.sha256(str(size).encode())
    with path.open("rb") as f:
        h.update(f.read(4 << 20))
        if size > 8 << 20:
            f.seek(-(4 << 20), os.SEEK_END)
            h.update(f.read())
    return h.hexdigest()


# ------------------------------------------------------------------ reading documents
_pdf_lock = threading.Lock()                          # pdfium is not thread-safe


def _read_pdf(path: Path) -> tuple[str, Optional[Image.Image]]:
    import pypdfium2 as pdfium
    with _pdf_lock:
        doc = pdfium.PdfDocument(str(path))
        try:
            page = doc[0]
            w, h = page.get_size()
            cover = page.render(scale=min(4.0, POSTER_MAX / max(w, h, 1))).to_pil().convert("RGB")
            parts, total = [], 0
            for i in range(min(len(doc), 400)):
                t = doc[i].get_textpage().get_text_range()
                parts.append(t)
                total += len(t)
                if total > TEXT_LIMIT:
                    break
            return "\n".join(parts), cover
        finally:
            doc.close()


def _read_office(path: Path, ext: str) -> tuple[str, Optional[Image.Image]]:
    """Text (and the cover picture, if the app stored one) of docx, pptx, xlsx and odt: zips of XML."""
    out, total, cover = [], 0, None
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        num = lambda n: int((re.findall(r"\d+", n) or ["0"])[-1])
        want = {"docx": ["word/document.xml"], "odt": ["content.xml"], "xlsx": ["xl/sharedStrings.xml"],
                "pptx": sorted((n for n in names if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)), key=num)}[ext]
        for n in want:
            if n not in names or z.getinfo(n).file_size > 60_000_000:      # a zip bomb, not a document
                continue
            with z.open(n) as f:
                for _, el in ElementTree.iterparse(f):
                    tag = el.tag.rsplit("}", 1)[-1]
                    if tag == "t" and el.text:
                        out.append(el.text)
                        total += len(el.text)
                    elif tag in ("p", "si"):
                        if ext == "odt":
                            t = "".join(el.itertext())
                            out.append(t)
                            total += len(t)
                        out.append("\n")
                    if tag in ("p", "si"):
                        el.clear()
                    if total > TEXT_LIMIT:
                        break
            out.append("\n")
            if total > TEXT_LIMIT:
                break
        for n in ("docProps/thumbnail.jpeg", "docProps/thumbnail.png", "Thumbnails/thumbnail.png"):
            if n in names and z.getinfo(n).file_size < 20_000_000:
                try:
                    cover = Image.open(io.BytesIO(z.read(n))).convert("RGB")
                    # many apps store an empty or tiny picture: a painted cover says more
                    if min(cover.size) < 100 or max(ImageStat.Stat(cover.convert("L")).stddev) < 6:
                        cover = None
                except Exception:
                    cover = None
                break
    return "".join(out), cover


def _read_text(path: Path) -> str:
    with path.open("rb") as f:
        raw = f.read(TEXT_LIMIT * 4)
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16", "replace")
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError as e:
        return raw.decode("utf-8-sig", "ignore") if e.start > len(raw) - 5 else raw.decode("cp1252", "replace")


def read_document(path: Path, ext: str) -> tuple[str, Optional[Image.Image]]:
    try:
        if ext == "pdf":
            text, cover = _read_pdf(path)
        elif ext in ("docx", "pptx", "xlsx", "odt"):
            text, cover = _read_office(path, ext)
        elif ext in ("txt", "md", "markdown", "csv"):
            text, cover = _read_text(path), None
        else:
            return "", None
    except Exception as e:        # damaged or password-protected: still worth keeping, just not searchable inside
        log.warning("can't read inside a .%s file: %s", ext, type(e).__name__)
        return "", None
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "")
    return re.sub(r"[ \t]+\n", "\n", re.sub(r"\n{3,}", "\n\n", text)).strip()[:TEXT_LIMIT], cover


# ---------------------------------------------------------------- painted covers
TINT = {"video": "#d3603f", "audio": "#7a68c9", "document": "#4576b8", "image": "#5c9a6b"}


def _font(size: int, bold: bool, sample: str):
    names = ["segoeuib.ttf" if bold else "segoeui.ttf", "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"]
    if re.search(r"[\u0900-\u0dff]", sample):
        names.insert(0, "NirmalaB.ttf" if bold else "Nirmala.ttf")
        names.insert(0, "Nirmala.ttc")
    elif re.search(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]", sample):
        names = ["YuGothB.ttc" if bold else "YuGothM.ttc", "msgothic.ttc", "malgun.ttf", *names]
    for n in names:
        try:
            return ImageFont.truetype(n, size)
        except OSError:
            continue
    return ImageFont.load_default(size)


def _wrap(d: ImageDraw.ImageDraw, s: str, font, width: int, limit: int) -> list[str]:
    out: list[str] = []
    for para in s.split("\n"):
        line = ""
        for word in para[:2000].split(" "):
            trial = f"{line} {word}" if line else word
            if d.textlength(trial, font=font) <= width:
                line = trial
                continue
            if line:
                out.append(line)
            while d.textlength(word, font=font) > width and len(word) > 1:      # one very long word
                k = max(1, int(len(word) * width / d.textlength(word, font=font)) - 1)
                out.append(word[:k])
                word = word[k:]
            line = word
            if len(out) >= limit:
                return out[:limit]
        out.append(line)
        if len(out) >= limit:
            return out[:limit]
    return out


def paint_cover(title: str, kind: str, text: str = "") -> Image.Image:
    """A page with the title and first lines, for files that have no picture of their own."""
    wide = kind in ("video", "audio")
    W, H = (900, 560) if wide else (720, 930)
    im = Image.new("RGB", (W, H), "#fbfcfd")
    d = ImageDraw.Draw(im)
    d.rectangle((0, 0, W, 16), fill=TINT[kind])
    tf, y = _font(50, True, title), 118            # below the badge the grid puts in the corner
    for line in _wrap(d, title, tf, W - 96, 3):
        d.text((48, y), line, font=tf, fill="#1d2540")
        y += 62
    y += 18
    bf = _font(24, False, text[:400])
    for line in _wrap(d, text[:4000].strip(), bf, W - 96, max(0, (H - y - 40) // 36)) if text.strip() else []:
        d.text((48, y), line, font=bf, fill="#4a5370")
        y += 36
    return im


def _webp(im: Image.Image) -> bytes:
    im = im.convert("RGB")
    im.thumbnail((POSTER_MAX, POSTER_MAX), Image.Resampling.LANCZOS)
    b = io.BytesIO()
    im.save(b, "WEBP", quality=82, method=4)
    return b.getvalue()


# -------------------------------------------------------------------- the API
class LinkFile(BaseModel):
    path: str = Field(min_length=3, max_length=4000)
    name: Optional[str] = Field(default=None, max_length=400)


class OpenFile(BaseModel):
    folder: bool = False


def asset_file(paths: Paths, a) -> Optional[Path]:
    """Where the file itself is on disk (a copy, or the linked original)."""
    if a["link_path"]:
        return Path(a["link_path"])
    return paths.originals / a["file_path"] if a["file_path"] else None


def describe(a) -> Optional[dict]:
    """What the UI needs to know about the file behind an asset; None for things saved from the web."""
    if not a["file_name"]:
        return None
    linked = bool(a["link_path"])
    url = (f"/files/linked/{a['id']}/{a['sha256'][:24]}/{quote(a['file_name'])}" if linked
           else f"/files/originals/{quote(a['file_path'])}")
    return {"name": a["file_name"], "ext": ext_of(a["file_name"]), "size": a["file_size"], "linked": linked, "url": url,
            "missing": linked and not os.path.isfile(a["link_path"]), "cover": bool(a["gen"])}


def router(db: DB, paths: Paths, worker) -> tuple[APIRouter, APIRouter]:
    api, public = APIRouter(), APIRouter()

    def existing(sha: str, canon: str):
        c = db.conn()
        r = c.execute("SELECT id AS item_id FROM items WHERE url_canonical=?", (canon,)).fetchone()
        return r or c.execute("SELECT item_id FROM assets WHERE sha256=? ORDER BY id LIMIT 1", (sha,)).fetchone()

    def reply(item_id: int, duplicate: bool, **more) -> dict:
        a = db.conn().execute("SELECT * FROM assets WHERE item_id=? ORDER BY position, id LIMIT 1", (item_id,)).fetchone()
        title = db.conn().execute("SELECT title FROM items WHERE id=?", (item_id,)).fetchone()[0]
        f = describe(a) if a else None
        return {"id": item_id, "duplicate": duplicate, "title": title, "asset_id": a["id"] if a else None, "file": f,
                "kind": a["kind"] if a else None,
                # the window makes the real cover: it can already play video and audio, so no FFmpeg is needed
                "needs_cover": bool(a and a["kind"] in ("movie", "audio") and a["gen"] and not a["duration_ms"]), **more}

    def store(path: Path, name: str, sha: str, size: int, canon: str, link: bool, pasted: bool) -> dict:
        ext = ext_of(name)
        kind = KIND[ext]
        title = re.sub(r"\s+", " ", name.rsplit(".", 1)[0]).strip()[:300]
        if pasted:
            title = "Pasted picture"
        text, gen, pi, data, asset_kind = "", 0, None, None, ASSET_KIND.get(kind, "image")
        if kind == "image":
            data = path.read_bytes() if size <= 400 * 1024 * 1024 else b""
            pi = process_image(data)
            if pi is None:
                raise HTTPException(status_code=415, detail="unreadable")
            if ext == "gif" and getattr(Image.open(io.BytesIO(data)), "is_animated", False):
                asset_kind = "gif"
        else:
            cover = None
            if kind == "document":
                text, cover = read_document(path, ext)
            gen = 0 if cover else 1
            pi = process_image(_webp(cover or paint_cover(title, kind, text)))
        browser_ok = kind == "image" and not link and ext not in ("tif", "tiff")

        with db.tx() as c:
            r = c.execute("SELECT id FROM items WHERE url_canonical=?", (canon,)).fetchone()
            if r:                                        # the same file, added twice at once
                return reply(r["id"], True)
            item_id, _ = repo.create_or_update_item(
                c, canon=canon, original_url=canon, source="file", type_=kind, title=title, author=None, text=text,
                note=None, embed=None, created_at=repo.now())
            folder = paths.originals / str(item_id)
            file_rel = None if link else f"{item_id}/{sha[:12]}/{name}"
            poster_rel = file_rel if browser_ok else f"{item_id}/{sha[:12]}_cover.webp"
            thumb = f"{item_id}_{sha[:20]}.webp"
            try:
                if file_rel:
                    (paths.originals / file_rel).parent.mkdir(parents=True, exist_ok=True)
                    os.replace(path, paths.originals / file_rel)      # moved, so it is never on disk twice
                else:
                    folder.mkdir(parents=True, exist_ok=True)
                if poster_rel != file_rel:
                    (paths.originals / poster_rel).write_bytes(
                        pi.data if kind != "image" else _webp(Image.open(io.BytesIO(data))))
                (paths.thumbs / thumb).write_bytes(pi.thumb)
                cur = c.execute(
                    "INSERT INTO assets(id, item_id, kind, path, thumb, w, h, tw, th, color, sha256, phash, position, loop_path, "
                    f"file_path, link_path, file_name, file_size, gen) VALUES ({new_id('assets')},?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?)",
                    (item_id, asset_kind, poster_rel, thumb, pi.w, pi.h, pi.tw, pi.th, pi.color, sha, pi.phash,
                     file_rel if asset_kind == "gif" else None, file_rel, str(path) if link else None, name, size, gen))
                # pictures, and PDFs that are only scans, are read by OCR
                if kind == "image" or (ext == "pdf" and not gen and len(text) < 40):
                    jobs.enqueue(c, "ocr", item_id, cur.lastrowid)
                repo.add_tags(c, item_id, ["file", kind], "auto")
                repo.reindex(c, item_id)
            except BaseException:
                shutil.rmtree(folder, ignore_errors=True)
                (paths.thumbs / thumb).unlink(missing_ok=True)
                raise
        worker.wake()
        return reply(item_id, False)

    def check(name: str) -> str:
        name = safe_name(name)
        if ext_of(name) not in KIND:
            raise HTTPException(status_code=415, detail="unsupported")
        return name

    @api.post("/files")
    def add_file(file: UploadFile = File(...), pasted: bool = Form(default=False)):
        """Copy a file into the library, unless it is already there."""
        name = check(file.filename or "")
        if (file.size or 0) > COPY_LIMIT:
            raise HTTPException(status_code=413, detail="too big to copy")
        sha, size = digest(file.file)
        if size > COPY_LIMIT:
            raise HTTPException(status_code=413, detail="too big to copy")
        if not size:
            raise HTTPException(status_code=415, detail="empty")
        canon = f"file:{sha}"
        if old := existing(sha, canon):
            return reply(old["item_id"], True)
        if shutil.disk_usage(paths.root).free < size + KEEP_FREE:
            raise HTTPException(status_code=507, detail="disk full")
        tmp = paths.root / "incoming"
        tmp.mkdir(exist_ok=True)
        part = tmp / f"{sha[:24]}.{threading.get_ident()}.part"
        try:
            with part.open("wb") as out:
                shutil.copyfileobj(file.file, out, 1 << 20)
            return store(part, name, sha, size, canon, link=False, pasted=pasted)
        finally:
            part.unlink(missing_ok=True)

    @api.post("/files/link")
    def link_file(body: LinkFile):
        """Remember where a big file is, without copying it. Linking it again after a move reconnects it."""
        p = Path(body.path)
        if not p.is_absolute() or ".." in p.parts:
            raise HTTPException(status_code=422, detail="bad path")
        name = check(p.name)
        try:
            p = p.resolve(strict=True)
            if not p.is_file() or ext_of(p.name) not in KIND:
                raise HTTPException(status_code=415, detail="unsupported")
            size, fp = p.stat().st_size, fingerprint(p)
        except OSError:
            raise HTTPException(status_code=404, detail="file not found")
        if size <= COPY_LIMIT:
            raise HTTPException(status_code=422, detail="small enough to copy")
        canon = f"link:{fp}"
        if old := existing(fp, canon):
            with db.tx() as c:
                a = c.execute("SELECT id, link_path FROM assets WHERE item_id=? AND link_path IS NOT NULL", (old["item_id"],)).fetchone()
                moved = bool(a and not os.path.isfile(a["link_path"]))
                if moved:
                    c.execute("UPDATE assets SET link_path=?, file_name=? WHERE id=?", (str(p), name, a["id"]))
            return reply(old["item_id"], True, reconnected=moved)
        return store(p, name, fp, size, canon, link=True, pasted=False)

    @api.post("/assets/{asset_id}/cover")
    def set_cover(asset_id: int, image: Optional[UploadFile] = File(default=None), duration_ms: Optional[int] = Form(default=None, ge=0)):
        """The window sends a video's frame, or a drawing of the sound, once it has opened the file."""
        a = db.conn().execute("SELECT * FROM assets WHERE id=?", (asset_id,)).fetchone()
        if a is None or a["kind"] not in ("movie", "audio"):
            raise HTTPException(status_code=404, detail="not found")
        pi: Optional[ProcessedImage] = None
        if image is not None:
            pi = process_image(image.file.read(20 * 1024 * 1024))
            if pi is None:
                raise HTTPException(status_code=415, detail="unreadable")
        with db.tx() as c:
            if pi:
                rel, thumb = f"{a['item_id']}/{pi.sha256[:12]}_cover.webp", f"{a['item_id']}_{pi.sha256[:20]}.webp"
                (paths.originals / rel).write_bytes(_webp(Image.open(io.BytesIO(pi.data))))
                (paths.thumbs / thumb).write_bytes(pi.thumb)
                c.execute("UPDATE assets SET path=?, thumb=?, w=?, h=?, tw=?, th=?, color=?, phash=?, gen=? WHERE id=?",
                          (rel, thumb, pi.w, pi.h, pi.tw, pi.th, pi.color, pi.phash, 0 if a["kind"] == "movie" else 1, asset_id))
                repo.reindex(c, a["item_id"])
            if duration_ms:
                c.execute("UPDATE assets SET duration_ms=? WHERE id=?", (duration_ms, asset_id))
        if pi:
            for old, new in ((paths.originals / a["path"], rel), (paths.thumbs / a["thumb"], thumb)):
                if old.name != Path(new).name:
                    old.unlink(missing_ok=True)
        worker.wake()
        return {"ok": True}

    @api.post("/assets/{asset_id}/open")
    def open_file(asset_id: int, body: OpenFile):
        a = db.conn().execute("SELECT * FROM assets WHERE id=?", (asset_id,)).fetchone()
        f = asset_file(paths, a) if a else None
        if f is None or ext_of(f.name) not in KIND:
            raise HTTPException(status_code=404, detail="not found")
        if not f.is_file():
            raise HTTPException(status_code=410, detail="moved")
        if sys.platform != "win32":
            raise HTTPException(status_code=409, detail="only on Windows")
        if body.folder:
            subprocess.Popen(f'explorer /select,"{f}"')           # noqa: S603 - explorer needs its own quoting
        else:
            os.startfile(str(f))                                  # noqa: S606 - a known, inert file type
        return {"ok": True}

    @api.get("/storage")
    def storage():
        c = db.conn()
        q = lambda w: c.execute(f"SELECT COUNT(*), COALESCE(SUM(file_size), 0) FROM assets WHERE {w}").fetchone()
        copied, linked = q("file_path IS NOT NULL"), q("link_path IS NOT NULL")
        total = sum(f.stat().st_size for d in (paths.originals, paths.thumbs) for f in d.rglob("*") if f.is_file())
        return {"total": total, "copied": copied[0], "copied_bytes": copied[1], "linked": linked[0], "linked_bytes": linked[1],
                "copy_limit": COPY_LIMIT, "free": shutil.disk_usage(paths.root).free}

    @public.get("/files/linked/{asset_id}/{fp}/{name}", include_in_schema=False)
    def linked(asset_id: int, fp: str, name: str):
        a = db.conn().execute("SELECT * FROM assets WHERE id=?", (asset_id,)).fetchone()
        if a is None or not a["link_path"] or fp != a["sha256"][:24]:
            raise HTTPException(status_code=404, detail="not found")
        if not os.path.isfile(a["link_path"]):
            raise HTTPException(status_code=404, detail="moved")
        return FileResponse(a["link_path"], media_type=mime_of(a["file_name"]))

    return api, public
