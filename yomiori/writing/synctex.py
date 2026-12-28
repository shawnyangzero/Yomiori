"""PDF 上的一块 → 源码里的哪几行。读 tectonic --synctex 留下的位置记录，不另装 synctex 命令。"""
from __future__ import annotations

import gzip
import re
from collections import Counter
from pathlib import Path

SP = 72.27 / 72 * 65536  # 1 个 PDF 点合多少 sp
_NODE = re.compile(r"^([\[(hvxkgr$])(\d+),(\d+)(?:,\d+)?:(-?\d+),(-?\d+)(?::(-?\d+),(-?\d+),(-?\d+))?")


def lines_in(path: Path, number: int, box: tuple[float, float, float, float]) -> tuple[Counter, tuple[str, int] | None]:
    """box 是 PDF 点（原点左上）→ ({(输入文件, 行号): 落在里面的记录数}, 包住它的最小的盒子在哪一行)。
    插图里面没有记录，要靠外面那个盒子。"""
    x0, y0, x1, y1 = (v * SP for v in box)
    inputs, found, page, around, size = {}, Counter(), 0, None, 0
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    with gzip.open(path, "rt", encoding="utf-8", errors="replace") as stream:
        for line in stream:
            head = line[0]
            if head == "I" and line.startswith("Input:"):
                tag, name = line[6:].rstrip("\n").split(":", 1)
                inputs[int(tag)] = name
            elif head == "{":
                page = int(line[1:])
            elif head == "}":
                if page == number:  # 后面还可能有 Input，但这一页用到的都已经出现过
                    break
            elif page == number and (m := _NODE.match(line)):
                kind, tag, row, x, y = m[1], int(m[2]), int(m[3]), int(m[4]), int(m[5])
                if kind in "[v" or not row:
                    continue
                if kind in "(h":  # 盒子：看中心；比框大得多的是外层容器，不算
                    w, h, d = int(m[6]), int(m[7]), int(m[8])
                    if x <= cx <= x + w and y - h <= cy <= y + d and (around is None or w * (h + d) < size):
                        around, size = (inputs.get(tag, ""), row), w * (h + d)
                    if not w or h + d > (y1 - y0) * 1.3 or w > (x1 - x0) * 1.3:
                        continue
                    x, y = x + w / 2, y + (d - h) / 2
                else:
                    y -= 2.5 * SP  # 记录在基线上，往上挪一点算到字的中间
                if x0 <= x <= x1 and y0 <= y <= y1:
                    found[(inputs.get(tag, ""), row)] += 1
    return found, around
