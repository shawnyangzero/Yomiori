"""论文文件夹的读写。底稿只有论文文件夹里那一份，这里负责安全地读它、改它。

只用标准库：论文在另一台电脑上时，连接程序（connector.py）在那台电脑上跑的也是这个文件。
只碰允许的文件夹、只认写论文用得到的文件类型；写之前核对文件还是不是编辑器打开时的那一份。
"""
from __future__ import annotations

import base64
import hashlib
import os
import threading
import time
from pathlib import Path

EDITABLE = {".tex", ".bib"}
READABLE = EDITABLE | {".bst", ".cls", ".sty", ".bbl", ".pdf", ".png", ".jpg", ".jpeg", ".eps", ".txt", ".dat", ".csv", ".tikz"}
SKIP_DIRS = {"node_modules", "__pycache__", "site-packages"}
MAX_FILE = 40 * 1024 * 1024
MAX_SCAN = 400


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class Folder:
    def __init__(self, allowed: list[str] | None = None):
        """allowed 为空表示不限文件夹（Yomiori 和论文在同一台电脑上时）。"""
        self.allowed = [Path(p).resolve() for p in allowed or []]
        self.lock = threading.Lock()

    def _root(self, root: str) -> Path:
        path = Path(root)
        if not path.is_absolute() or not path.is_dir():
            raise ValueError("NO_FOLDER")
        path = path.resolve()
        if self.allowed and not any(path == a or path.is_relative_to(a) for a in self.allowed):
            raise ValueError("NOT_ALLOWED")
        return path

    def _path(self, root: str, rel: str, kinds: set[str]) -> Path:
        base = self._root(root)
        path = (base / rel).resolve()
        if not path.is_relative_to(base) or path.suffix.lower() not in kinds:
            raise ValueError("NOT_ALLOWED")
        return path

    def scan(self, root: str) -> dict:
        """文件夹里的 .tex / .bib，标出哪些能单独编译。"""
        base, found = self._root(root), []
        for here, dirs, names in os.walk(base):
            depth = len(Path(here).relative_to(base).parts)
            dirs[:] = sorted(d for d in dirs if depth < 4 and not d.startswith(".") and d not in SKIP_DIRS)
            for name in sorted(names):
                path = Path(here) / name
                if path.suffix.lower() not in EDITABLE:
                    continue
                try:
                    stat = path.stat()
                    with path.open("rb") as f:
                        head = f.read(8192)
                except OSError:
                    continue
                found.append({"path": path.relative_to(base).as_posix(), "size": stat.st_size, "mtime": stat.st_mtime,
                              "main": path.suffix.lower() == ".tex" and b"\\documentclass" in head})
                if len(found) >= MAX_SCAN:
                    return {"root": str(base), "files": found, "more": True}
        return {"root": str(base), "files": found, "more": False}

    def stat(self, root: str, paths: list[str]) -> dict:
        out = {}
        for rel in paths:
            try:
                path = self._path(root, rel, READABLE)
                out[rel] = {"sha": digest(path.read_bytes()), "mtime": path.stat().st_mtime}
            except FileNotFoundError:
                out[rel] = None
        return out

    def read(self, root: str, paths: list[str], have: str = "") -> dict:
        """读 paths 里第一个存在的文件。内容和 have（sha256）一样就不再传一遍。"""
        for rel in paths:
            path = self._path(root, rel, READABLE)
            if not path.is_file():
                continue
            stat = path.stat()
            if stat.st_size > MAX_FILE:
                raise ValueError("TOO_LARGE")
            data = path.read_bytes()
            sha = digest(data)
            out = {"path": path.relative_to(self._root(root)).as_posix(), "sha": sha, "mtime": stat.st_mtime, "size": len(data)}
            if sha != have:
                out["data"] = base64.b64encode(data).decode("ascii")
            return out
        return {"missing": True}

    def write(self, root: str, path: str, data: str, expect: str) -> dict:
        """文件内容还是 expect 这一份才写；不是就原样返回现在的内容，由用户决定。"""
        target = self._path(root, path, EDITABLE)
        new = base64.b64decode(data)
        with self.lock:
            if not target.is_file():
                raise ValueError("MISSING")
            tmp = target.with_name(f".{target.name}.{os.getpid()}.yomiori-tmp")
            try:
                with tmp.open("wb") as f:
                    f.write(new)
                    f.flush()
                    os.fsync(f.fileno())
                for attempt in range(20):
                    # 临时文件先写好，最后一步才核对，核对和替换之间几乎不留空档
                    current = target.read_bytes()
                    if digest(current) != expect:
                        return {"conflict": True, "sha": digest(current), "mtime": target.stat().st_mtime,
                                "data": base64.b64encode(current).decode("ascii")}
                    try:
                        os.replace(tmp, target)
                        break
                    except PermissionError:  # Windows：别的程序正开着这个文件，稍等再核对一遍
                        if attempt == 19:
                            raise ValueError("BUSY") from None
                        time.sleep(0.05 * (attempt + 1))
            finally:
                tmp.unlink(missing_ok=True)
            return {"sha": digest(new), "mtime": target.stat().st_mtime}

    OPS = ("scan", "stat", "read", "write")

    def run(self, op: str, args: dict) -> dict:
        if op not in self.OPS:
            raise ValueError("NOT_ALLOWED")
        return getattr(self, op)(**args)
