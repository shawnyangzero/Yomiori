"""换行符还原、两份改动的合并。按行比较；LaTeX 一段通常就是一行。"""
from __future__ import annotations

import difflib


def decode(data: bytes) -> str:
    """编辑器里统一用 \\n；不是 UTF-8 的文件不让改，免得存坏。"""
    return data.decode("utf-8").replace("\r\n", "\n").replace("\r", "\n")


def encode(text: str, original: bytes) -> bytes:
    """没改的行照原来的换行符写回去，新的行用文件里最常见的那种。"""
    old = original.decode("utf-8")
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    if "\r" not in old:
        return text.encode("utf-8")
    if old.count("\r\n") == old.count("\n") and old.count("\r") == old.count("\n"):
        return text.replace("\n", "\r\n").encode("utf-8")
    before = old.replace("\r\n", "\n\0").replace("\r", "\n\1").split("\n")  # 每行开头记着上一行的换行符
    ends = [{"\0": "\r\n", "\1": "\r"}.get(line[:1], "\n") for line in before[1:]] + [""]
    plain = decode(original).split("\n")
    common = max(("\r\n", "\n", "\r"), key=ends.count)
    lines = text.split("\n")
    out = [common] * (len(lines) - 1) + [""]
    for tag, i, i2, j, _ in difflib.SequenceMatcher(None, plain, lines, autojunk=False).get_opcodes():
        if tag == "equal":
            for k in range(i2 - i):
                if ends[i + k] and j + k < len(lines) - 1:
                    out[j + k] = ends[i + k]
    return "".join(line + end for line, end in zip(lines, out)).encode("utf-8")


def _changes(base: list[str], other: list[str]) -> list[tuple[int, int, list[str]]]:
    ops = difflib.SequenceMatcher(None, base, other, autojunk=False).get_opcodes()
    return [(i, i2, other[j:j2]) for tag, i, i2, j, j2 in ops if tag != "equal"]


def merge(base: str, mine: str, theirs: str) -> str | None:
    """两边改的地方不挨着就合到一起；改到同一处返回 None，由用户选。"""
    b = base.split("\n")
    a_changes, t_changes = _changes(b, mine.split("\n")), _changes(b, theirs.split("\n"))
    merged = list(a_changes)
    for change in t_changes:
        if change in a_changes:
            continue
        i, i2, _ = change
        if any(i <= y2 and y <= i2 for y, y2, _ in a_changes):
            return None
        merged.append(change)
    out, at = [], 0
    for i, i2, new in sorted(merged, key=lambda c: (c[0], c[1])):
        out += b[at:i] + new
        at = i2
    return "\n".join(out + b[at:])


def diff(old: str, new: str, context: int = 1) -> list[dict]:
    """给界面显示的逐行对照：- 只在 old，+ 只在 new，空 是两边都有。"""
    a, b, rows = old.split("\n"), new.split("\n"), []
    for group in difflib.SequenceMatcher(None, a, b, autojunk=False).get_grouped_opcodes(context):
        rows.append({"t": "@", "line": group[0][3] + 1})
        for tag, i, i2, j, j2 in group:
            if tag == "equal":
                rows += [{"t": " ", "text": line} for line in a[i:i2]]
            else:
                rows += [{"t": "-", "text": line} for line in a[i:i2]]
                rows += [{"t": "+", "text": line} for line in b[j:j2]]
    return rows
