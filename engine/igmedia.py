"""Fresh stream links for saved Instagram videos.

Instagram's video links expire within about a day, so the library stores "instagram:<code>:<slide>" and
this asks the public embed page (no login, no cookies) for a current link each time you press play.
Nothing is downloaded or kept."""
from __future__ import annotations

import json
import re
from typing import Optional
from urllib.parse import urlsplit

import httpx

REF = re.compile(r"instagram:([\w-]{5,40}):(\d{1,2})", re.ASCII)
_CONTEXT = re.compile(r'"contextJSON":("(?:[^"\\]|\\.)*")')
# Instagram only includes the video data when the request looks like a browser loading the embed frame.
_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
    "Accept": "text/html", "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "cross-site",
}


def is_ref(s: Optional[str]) -> bool:
    return bool(s and REF.fullmatch(s))


def video_url(html: str, code: str, slide: int) -> Optional[str]:
    m = _CONTEXT.search(html)
    if not m:
        return None
    try:
        gql = json.loads(json.loads(m[1])).get("gql_data") or {}
        post = gql.get("shortcode_media") or gql.get("xdt_shortcode_media") or {}
        if post.get("shortcode") != code:
            return None
        nodes = [e["node"] for e in (post.get("edge_sidecar_to_children") or {}).get("edges", [])] or [post]
        url = nodes[slide].get("video_url") or ""
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        return None
    p = urlsplit(url)
    ok = p.scheme == "https" and (p.hostname or "").endswith((".fbcdn.net", ".cdninstagram.com"))
    return url if ok else None


def fetch_embed(code: str) -> str:
    r = httpx.get(f"https://www.instagram.com/p/{code}/embed/captioned/", headers=_HEADERS, timeout=15)
    r.raise_for_status()
    return r.text


def resolve(ref: str) -> Optional[str]:
    """A link that plays now, or None if the video is gone or private. Network trouble raises httpx.HTTPError."""
    m = REF.fullmatch(ref)
    return video_url(fetch_embed(m[1]), m[1], int(m[2])) if m else None
