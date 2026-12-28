"""一份 .tex 用到哪些文件：\\input 的正文、参考文献、图、本地样式。"""
from __future__ import annotations

import posixpath
import re

GRAPHICS = (".pdf", ".png", ".jpg", ".jpeg", ".eps")
_USES = re.compile(
    r"\\(?P<cmd>input|include|subfile|includegraphics|bibliography|addbibresource|bibliographystyle|documentclass|usepackage|RequirePackage)"
    r"\s*\*?\s*(?:\[[^\]]*\]\s*)*\{(?P<arg>[^{}]*)\}")
_CITES = re.compile(r"\\(?:[A-Za-z]*cite[A-Za-z]*)\s*\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}]*)\}")


def uncomment(text: str) -> str:
    """去掉注释，行号和列不变。"""
    return re.sub(r"(?<!\\)((?:\\\\)*)%[^\n]*", r"\1", text)


def cited(text: str) -> list[tuple[str, int]]:
    """正文引用的键和所在行。"""
    text, out = uncomment(text), []
    for m in _CITES.finditer(text):
        for k in re.finditer(r"[^\s,]+", m[1]):
            out.append((k[0], text.count("\n", 0, m.start(1) + k.start()) + 1))
    return out


def uses(text: str) -> list[dict]:
    """[{names: 按顺序试的文件名, line, need: 找不到算不算问题}]"""
    text, out = uncomment(text), []
    for m in _USES.finditer(text):
        cmd, line = m["cmd"], text.count("\n", 0, m.start()) + 1
        args = [a.strip() for a in m["arg"].split(",")] if cmd not in ("input", "include", "subfile", "includegraphics") else [m["arg"].strip()]
        for arg in filter(None, args):
            if "\\" in arg or "#" in arg:
                continue
            ext = posixpath.splitext(arg)[1].lower()
            if cmd in ("input", "include", "subfile"):
                names, need = [arg if ext in (".tex", ".tikz", ".bbl", ".txt") else arg + ".tex"], True
            elif cmd == "includegraphics":
                names, need = ([arg] if ext in GRAPHICS else [arg + e for e in GRAPHICS]), True
            elif cmd in ("bibliography", "addbibresource"):
                names, need = [arg if ext == ".bib" else arg + ".bib"], True
            else:  # 本地有就带上，没有就是 TeX 自带的
                names, need = [arg + {"bibliographystyle": ".bst", "documentclass": ".cls"}.get(cmd, ".sty")], False
            out.append({"names": names, "line": line, "need": need})
    return out


def collect(read, main: str, build_dir: str) -> dict:
    """从主文件出发找齐所有文件。

    read(paths) 返回 {path, sha, bytes} 或 None。返回 files（编译时的位置 → 文件）、missing、texts（.tex/.bib 的内容）。
    主文件可以放在别的文件夹：编译时当作它就在 build_dir 里。
    """
    first = read([main])
    if not first:
        return {"files": {}, "missing": [{"path": main, "line": 0, "name": main}], "texts": {}, "main": ""}
    place = posixpath.normpath(posixpath.join(build_dir, posixpath.basename(main)))
    files, missing, texts, todo, seen = {place: first}, [], {}, [(place, first)], set()
    while todo:
        _, item = todo.pop(0)
        if not item["path"].lower().endswith((".tex", ".bib", ".cls", ".sty")):
            continue
        text = item["bytes"].decode("utf-8", errors="replace").replace("\r\n", "\n")
        if item["path"].lower().endswith((".tex", ".bib")):
            texts[item["path"]] = text
        if item["path"].lower().endswith(".bib"):
            continue
        for use in uses(text):
            names = [posixpath.normpath(posixpath.join(build_dir, n)) for n in use["names"]]
            if tuple(names) in seen or any(n in files or n.startswith("..") or n.startswith("/") for n in names):
                continue
            seen.add(tuple(names))
            got = read(names)
            if got:
                files[got["path"]] = got
                todo.append((got["path"], got))
            elif use["need"]:
                missing.append({"path": item["path"], "line": use["line"], "name": use["names"][0]})
    return {"files": files, "missing": missing, "texts": texts, "main": place}
