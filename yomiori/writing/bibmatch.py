"""参考文献和库里论文的对应。只有编号、题目、作者、年份和 PDF 正文互相对得上才算找到；
有疑问就标出来让用户看，不替用户猜一篇打开。"""
from __future__ import annotations

import re
import unicodedata

from ..app.i18n import tr
from ..library.citations import _arxiv, _doi, _words
from . import bibtex


def squash(text: str) -> str:
    """只留字母数字、去掉重音，换行断词和连字符不影响比较。"""
    text = unicodedata.normalize("NFKD", str(text or "")).casefold()
    return "".join(c for c in text if c.isalnum())


def _ids(entry: dict) -> tuple[set, set]:
    f = entry["fields"]
    text = " ".join(bibtex.plain(f.get(k, "")) for k in ("doi", "url", "howpublished", "note", "journal"))
    arxiv = _arxiv(text)
    if "arxiv" in f.get("archiveprefix", "").lower() or re.fullmatch(r"\d{4}\.\d{4,5}(v\d+)?", f.get("eprint", "").strip()):
        arxiv |= _arxiv("arxiv:" + f.get("eprint", "").strip())
    dois = _doi(text)
    for number in re.findall(r"SSRN\s*(?:No\.?|:)?\s*(\d{6,8})", text, re.I):
        dois.add("10.2139/ssrn." + number)
    return dois, arxiv


def _similar(a: str, b: str) -> float:
    x, y = set(_words(a).split()), set(_words(b).split())
    return len(x & y) / len(x | y) if x and y else 0.0


def _front(ws) -> str:
    text = ""
    for n in (1, 2, 3):
        try:
            text += (ws.root / "extract" / f"page-{n:03d}.txt").read_text(encoding="utf-8", errors="replace")
        except OSError:
            pass
    return squash(text)


def _has_pdf(ws) -> bool:
    try:
        return ws.source_pdf.is_file()
    except ValueError:
        return False


def _compare(entry: dict, paper: dict) -> dict | None:
    """这条文献和这篇论文哪些对得上。编号和题目都不沾边就返回 None。"""
    f = entry["fields"]
    dois, arxivs = _ids(entry)
    title = bibtex.plain(f.get("title", ""))
    p_dois, p_arxivs = _doi(paper.get("doi")), _arxiv(f"arxiv:{paper.get('arxiv')}")
    same_id = bool(dois & p_dois or arxivs & p_arxivs)
    other_id = bool(dois and p_dois and not dois & p_dois) or bool(arxivs and p_arxivs and not arxivs & p_arxivs)
    titles = [paper.get("title_en") or "", paper.get("display_title") or "", paper.get("title_zh") or ""]
    same_title = any(squash(title) == squash(t) for t in titles if t) if title else False
    near = max((_similar(title, t) for t in titles), default=0)
    if not same_id and not same_title and near < 0.6:
        return None
    names, theirs = bibtex.surnames(f.get("author", "")), squash(paper.get("authors"))
    same_author = bool(names and theirs and squash(names[0]) in theirs)
    years = re.findall(r"\d{4}", f.get("year", "")), re.findall(r"\d{4}", str(paper.get("year") or ""))
    gap = abs(int(years[0][0]) - int(years[1][0])) if years[0] and years[1] else None
    good, bad = [], []
    (good if same_id else bad if other_id else []).append(tr("编号"))
    (good if same_title or near >= 0.9 else bad).append(tr("题目"))
    if theirs and names:
        (good if same_author else bad).append(tr("作者"))
    if gap is not None:
        (good if gap <= 1 else bad).append(tr("年份"))
    title_ok = same_title or near >= 0.9
    # 有编号时编号和题目都要对；没有编号时题目、第一作者、年份三样都要对
    sure = title_ok and not other_id and (same_id or (same_author and gap is not None and gap <= 1))
    return {"sure": sure, "good": good, "bad": bad, "same_id": same_id, "near": 1.0 if same_title else near}


def match(entry: dict, papers: list[dict], lib, manual: str | None = None) -> dict:
    """状态：ok 能跳｜nopdf 库里有条目但没有 PDF｜check 有相近的，要用户看一眼｜missing 库里没有。"""
    out = {**bibtex.label(entry), "status": "missing", "target": "", "good": [], "bad": [], "candidates": []}
    dois, arxivs = _ids(entry)
    out["url"] = ("https://doi.org/" + sorted(dois)[0]) if dois else ("https://arxiv.org/abs/" + sorted(arxivs)[0]) if arxivs else ""
    by_id = {p["id"]: p for p in papers}

    def brief(p):
        return {"id": p["id"], "title": p.get("display_title") or p.get("title_en") or p.get("title_zh") or p["id"],
                "authors": p.get("authors", ""), "year": str(p.get("year") or ""), "venue": p.get("venue", "")}

    if manual and manual in by_id:
        out.update(status="ok" if _has_pdf(lib.ws(manual)) else "nopdf", target=manual, manual=True, good=[tr("你指定的")], paper=brief(by_id[manual]))
        return out
    found = []
    for p in papers:
        got = _compare(entry, p)
        if got:
            ws = lib.ws(p["id"])
            found.append({**got, "paper": p, "ws": ws, "pdf": bool(ws) and _has_pdf(ws)})
    found.sort(key=lambda c: (c["sure"], c["pdf"], c["same_id"], c["near"]), reverse=True)
    if not found:
        return out
    best = found[0]
    out.update(good=list(best["good"]), bad=list(best["bad"]), paper=brief(best["paper"]), candidates=[brief(c["paper"]) for c in found[:5]])
    if not best["sure"]:
        out["status"] = "check"
        return out
    out["target"] = best["paper"]["id"]
    if not best["pdf"]:
        out["status"] = "nopdf"
        return out
    # 条目对上了，再看 PDF 里是不是真印着这个题目：条目可能挂错了 PDF
    front = _front(best["ws"])
    title = squash(bibtex.plain(entry["fields"].get("title", "")))
    if front and title and title not in front:
        out.update(status="check", target="")
        out["bad"].append(tr("PDF 前几页没找到这个题目"))
        return out
    if front:
        out["good"].append(tr("PDF 首页题目"))
    out["status"] = "ok"
    return out
