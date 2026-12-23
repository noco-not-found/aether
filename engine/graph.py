"""The item network: which saved items are linked, for the graph view.

Four kinds of link:
  * similarity: each item to its nearest neighbours by meaning, kept only when the match stands out
    from what is typical for that item (the same robust z-score idea as search), so an item with
    nothing alike in the library gets no links rather than its least-bad ones;
  * tag: items you gave the same tag by hand (or accepted), for tags worn by a handful of items.
    Broad tags ("recipes" on 200 items) would turn the graph into a hairball, so they are skipped;
  * time: the moments you saved in one video, chained in order;
  * manual: one-way arrows you drew yourself (always shown when both ends are on screen).
Automatic links you deleted (table hidden_links) are left out.
"""
from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor

import numpy as np

SIM_Z = 3.0              # a neighbour must stand this many robust deviations above the item's typical similarity
MAX_TAG_GROUP = 10       # tags worn by more items than this are not drawn as links
MAX_NODES = 3000


def _row_median(S: np.ndarray) -> np.ndarray:
    """np.median along rows, without its copy: S is reordered in place (it is not needed afterwards)."""
    m = S.shape[1]
    if m % 2:
        S.partition(m // 2, axis=1)
        return S[:, m // 2:m // 2 + 1].copy()
    S.partition([m // 2 - 1, m // 2], axis=1)
    return (S[:, m // 2 - 1:m // 2] + S[:, m // 2:m // 2 + 1]) / 2


def _rows(X: np.ndarray, lo: int, hi: int, kk: int, kin: dict[int, list[int]] | None = None):
    """Top-k neighbours of rows lo..hi with their robust z-scores against each row's own similarities."""
    S = X[lo:hi] @ X.T
    S[np.arange(hi - lo), np.arange(lo, hi)] = -1.0        # not your own neighbour
    for i, sibs in (kin or {}).items():                    # nor another moment of the same video: those are chained
        if lo <= i < hi:
            S[i - lo, sibs] = -1.0
    top = np.argpartition(-S, kk - 1, axis=1)[:, :kk]
    cand = np.take_along_axis(S, top, axis=1)
    med = _row_median(S)
    S -= med
    np.abs(S, out=S)
    mad = np.maximum(_row_median(S) * 1.4826, 1e-4)
    return top, cand, (cand - med) / mad


def similarity_edges(X: np.ndarray, k: int, z: float = SIM_Z, kin: dict[int, list[int]] | None = None) -> list[tuple[int, int, float]]:
    """Top-k neighbours per row of the unit-vector matrix X, as (i, j, sim) with i < j.
    Rows are done in blocks on a few threads (numpy releases the GIL for the products and the medians):
    the same links as one big n x n pass, ~3x faster at 3,000 items and without the 36 MB matrix."""
    n = len(X)
    if n < 3 or k < 1:
        return []
    X = np.ascontiguousarray(X, dtype=np.float32)
    kk = min(k, n - 1)
    step = 256
    blocks = [(lo, min(n, lo + step)) for lo in range(0, n, step)]
    if len(blocks) == 1:
        parts = [_rows(X, 0, n, kk, kin)]
    else:
        with ThreadPoolExecutor(max_workers=min(4, os.cpu_count() or 2)) as ex:
            parts = list(ex.map(lambda b: _rows(X, b[0], b[1], kk, kin), blocks))
    top = np.concatenate([p[0] for p in parts]); cand = np.concatenate([p[1] for p in parts])
    Z = np.concatenate([p[2] for p in parts])
    best: dict[tuple[int, int], float] = {}
    keep_i, keep_c = np.nonzero(Z >= z)
    for i, c in zip(keep_i.tolist(), keep_c.tolist()):
        j = int(top[i, c])
        key = (i, j) if i < j else (j, i)
        s = float(cand[i, c])
        if s <= -1.0:
            continue
        if s > best.get(key, -1.0):
            best[key] = s
    return [(a, b, s) for (a, b), s in best.items()]


def tag_edges(groups: dict[str, list[int]]) -> list[tuple[int, int, str]]:
    """groups: tag -> node indices. Pairs for two items, a ring for 3..MAX_TAG_GROUP (connected, uncluttered)."""
    out: list[tuple[int, int, str]] = []
    for name, members in groups.items():
        m = sorted(set(members))
        if len(m) < 2 or len(m) > MAX_TAG_GROUP:
            continue
        if len(m) == 2:
            out.append((m[0], m[1], name))
        else:
            out += [(m[i], m[(i + 1) % len(m)], name) for i in range(len(m))]
    return out


def build(c, cards: list[dict], total: int, sem, *, k: int, visual: float, use_tags: bool,
          z: float = SIM_Z, link_tags: list[str] | None = None) -> dict:
    """cards: items to draw (as returned by repo.list_items). Returns a JSON-ready graph."""
    truncated = total > min(len(cards), MAX_NODES)
    cards = cards[:MAX_NODES]
    index = {it["id"]: n for n, it in enumerate(cards)}
    videos: dict[int, list[int]] = {}           # video -> its moments on screen, in time order
    for n in sorted((n for n, it in enumerate(cards) if it.get("parent_id")), key=lambda n: cards[n]["at_s"]):
        videos.setdefault(cards[n]["parent_id"], []).append(n)
    # what you tagged or linked on the video itself hangs on its first moment, which stands in for it
    index_v = {**{v: m[0] for v, m in videos.items() if v not in index}, **index}
    ph = ",".join("?" * len(cards)) or "NULL"
    pos = {r["item_id"]: (r["cluster_id"], r["x"], r["y"]) for r in c.execute(
        f"SELECT item_id, cluster_id, x, y FROM item_clusters WHERE item_id IN ({ph})", [it.get("parent_id") or it["id"] for it in cards])}
    nodes = []
    for it in cards:
        cl, x, y = pos.get(it.get("parent_id") or it["id"], (None, None, None))
        nodes.append({"id": it["id"], "title": it["title"] or it["url"], "thumb": it.get("thumb"), "color": it.get("color"),
                      "source": it["source"], "type": it["type"], "cluster": cl, "x": x, "y": y,
                      "created_at": it.get("created_at"), "tags": [t["name"] for t in it.get("tags", [])],
                      "video": it.get("parent_id"), "at_s": it.get("at_s"), "of": it.get("video")})

    sim: list[list] = []
    have_vectors = 0
    if sem is not None and sem.ready() and len(cards) >= 3:
        all_ids, X = sem.blended(visual)
        row = {int(i): r for r, i in enumerate(all_ids)}
        mine = [(index[i], row[i]) for i in index if i in row]
        have_vectors = len(mine)
        if len(mine) >= 3:
            node_ix = np.array([m[0] for m in mine])
            at = {m[0]: r for r, m in enumerate(mine)}
            kin = {at[n]: [at[m] for m in ms if m in at] for ms in videos.values() if len(ms) > 1 for n in ms if n in at}
            for a, b, s in similarity_edges(X[[m[1] for m in mine]], k, z, kin):
                sim.append([int(node_ix[a]), int(node_ix[b]), round(s, 3)])

    ids = [it["id"] for it in cards]
    hidden: set[tuple] = set()
    if cards:
        for r in c.execute(f"SELECT a, b, kind, tag FROM hidden_links WHERE a IN ({ph}) AND b IN ({ph})", ids + ids):
            hidden.add((index[r["a"]], index[r["b"]], r["kind"], r["tag"]))

    def gone(x: int, y: int, kind: str, tag: str = "") -> bool:
        if not hidden:
            return False
        a, b = (x, y) if cards[x]["id"] < cards[y]["id"] else (y, x)
        return (a, b, kind, tag) in hidden

    sim = [e for e in sim if not gone(e[0], e[1], "sim")]

    pv = ",".join("?" * len(index_v))
    tagged: list[list] = []
    tag_names: list[dict] = []
    if cards:
        groups: dict[str, list[int]] = {}
        for r in c.execute(
                "SELECT it.item_id, t.name FROM item_tags it JOIN tags t ON t.id=it.tag_id "
                f"WHERE it.origin IN ('manual','accepted') AND it.item_id IN ({pv})", list(index_v)):
            groups.setdefault(r["name"], []).append(index_v[r["item_id"]])
        tag_names = sorted(({"name": n, "count": len(set(m))} for n, m in groups.items() if 2 <= len(set(m)) <= MAX_TAG_GROUP),
                           key=lambda t: (-t["count"], t["name"]))
        if use_tags:
            allowed = {t.lower() for t in link_tags} if link_tags else None
            tagged = [[a, b, name] for a, b, name in tag_edges(groups)
                      if (allowed is None or name in allowed) and not gone(a, b, "tag", name)]

    manual: list[list] = []
    if cards:
        manual = [[index_v[r["src"]], index_v[r["dst"]]] for r in c.execute(
            f"SELECT src, dst FROM links WHERE src IN ({pv}) AND dst IN ({pv})", list(index_v) * 2)]
        manual = [list(e) for e in dict.fromkeys(map(tuple, manual)) if e[0] != e[1]]

    names = {r["id"]: r["name"] for r in c.execute("SELECT id, name FROM clusters")}
    return {
        "nodes": nodes,
        "similar": sim,
        "tagged": tagged,
        "tag_names": tag_names,
        "manual": manual,
        "time": [[a, b] for m in videos.values() for a, b in zip(m, m[1:])],
        "clusters": [{"id": i, "name": names[i]} for i in sorted({n["cluster"] for n in nodes if n["cluster"] in names})],
        "models": bool(sem is not None and sem.ready()),
        "vectors": have_vectors,
        "truncated": truncated,
    }
