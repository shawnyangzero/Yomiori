"""接入的论文文件夹：打开、保存（带冲突检查和旧版）、编译、引用对应。

登记在数据目录 writing/projects.json；每篇论文的旧版和编译结果在 writing/<论文 id>/。
"""
from __future__ import annotations

import base64
import hashlib
import posixpath
import re
import threading
import time
import uuid
from pathlib import Path

from ..app.i18n import tr
from ..library.store import read_json, write_json_atomic
from . import bibmatch, bibtex, compiler, sources, textmerge
from .folder import digest
from .relay import Relay

KEEP = 400  # 每个文件留多少份旧版


def _generated_note(origin: str) -> str:
    """脚本生成的文件照样能改，只提醒一句。以前登记的说明末尾带着“在这里只能看”，去掉。"""
    origin = re.sub(r"(，在这里只能看|，在這裡只能看| and is read-only here)$", "", origin.strip()) or tr("这个文件由脚本生成")
    return tr("{origin}。可以改，但重新跑脚本会盖掉你的改动；在这里保存过的都留在“旧版”里。", origin=origin)


class Writing:
    def __init__(self, app, home: Path):
        self.app = app
        self.home = Path(home)
        self.relay = Relay()
        self.lock = threading.RLock()
        self.builders: dict[tuple, compiler.Builder] = {}

    # ---------- 登记 ----------
    @property
    def path(self) -> Path:
        return self.home / "projects.json"

    def projects(self) -> list[dict]:
        return (read_json(self.path, {}) or {}).get("projects", [])

    def project(self, pid: str) -> dict:
        found = next((p for p in self.projects() if p["id"] == pid), None)
        if not found:
            raise ValueError(tr("没有这篇论文"))
        return found

    def _update(self, change) -> None:
        with self.lock:
            projects = self.projects()
            change(projects)
            self.home.mkdir(parents=True, exist_ok=True)
            write_json_atomic(self.path, {"projects": projects})

    def state(self) -> dict:
        return {"projects": self.projects(), "sources": self.relay.sources(), "compiler": bool(compiler.tectonic())}

    def scan(self, source: str, root: str) -> dict:
        return self.relay.call(source, "scan", root=root)

    @staticmethod
    def _rel(path: str) -> str:
        path = posixpath.normpath(str(path or "").replace("\\", "/"))
        if path.startswith(("/", "..")) or ":" in path:
            raise ValueError(tr("这个位置或文件类型不允许读写"))
        return path

    def save_project(self, body: dict) -> dict:
        """新加或改一篇。docs：[{path 底稿, name, build_dir 编译时当作在哪个文件夹}]；locked：{脚本生成的文件: 说明}。"""
        source, root = str(body.get("source") or ""), str(body.get("root") or "").strip()
        have = {f["path"] for f in self.scan(source, root)["files"]}
        docs = []
        for doc in body.get("docs") or []:
            path = self._rel(doc.get("path"))
            if path not in have:
                raise ValueError(tr("找不到文件 {name}", name=path))
            docs.append({"path": path, "name": str(doc.get("name") or posixpath.basename(path))[:80],
                         "build_dir": self._rel(doc.get("build_dir") or posixpath.dirname(path) or ".")})
        if not docs:
            raise ValueError(tr("请选一个要编译的 .tex"))
        locked = {self._rel(k): str(v or "")[:200] for k, v in (body.get("locked") or {}).items()}
        name = str(body.get("name") or "").strip()[:120] or re.split(r"[\\/]", root.rstrip("\\/"))[-1]
        fields = {"name": name, "source": source, "root": root, "docs": docs, "locked": locked}
        pid = str(body.get("id") or "") or uuid.uuid4().hex[:12]

        def change(projects):
            old = next((p for p in projects if p["id"] == pid), None)
            if old:
                old.update(fields)
            else:
                projects.append({"id": pid, **fields, "links": {}})
        self._update(change)
        return self.project(pid)

    def remove_project(self, pid: str) -> dict:
        """只从名单里去掉。论文文件夹不动，旧版也留着。"""
        self.project(pid)
        self._update(lambda projects: projects.__setitem__(slice(None), [p for p in projects if p["id"] != pid]))
        return {"ok": True}

    # ---------- 旧版 ----------
    def _history(self, pid: str, path: str) -> Path:
        key = hashlib.sha256(path.encode("utf-8")).hexdigest()[:10]
        return self.home / pid / "history" / f"{posixpath.basename(path)}-{key}"

    def _versions(self, pid: str, path: str) -> list[dict]:
        """新的在前。文件名：毫秒时间-来历-sha256。"""
        out = []
        try:
            names = sorted((p.name for p in self._history(pid, path).iterdir()), reverse=True)
        except FileNotFoundError:
            return out
        for name in names:
            m = re.fullmatch(r"(\d{13,})-(disk|saved|mine)-([0-9a-f]{64})", name)
            if m:
                out.append({"id": name, "at": int(m[1]), "kind": m[2], "sha": m[3]})
        return out

    def _keep(self, pid: str, path: str, data: bytes, kind: str) -> str:
        """存一份。disk 文件夹里看到的，saved 在这里保存的，mine 冲突时还没存进去的改动。"""
        sha = digest(data)
        with self.lock:
            versions = self._versions(pid, path)
            if kind == "mine":
                if any(v["sha"] == sha for v in versions):
                    return sha
            elif (last := next((v for v in versions if v["kind"] != "mine"), None)) and last["sha"] == sha:
                return sha
            folder = self._history(pid, path)
            folder.mkdir(parents=True, exist_ok=True)
            stamp = max(time.time_ns() // 1_000_000, (versions[0]["at"] + 1) if versions else 0)
            tmp = folder / f".{uuid.uuid4().hex}.tmp"
            tmp.write_bytes(data)
            tmp.replace(folder / f"{stamp}-{kind}-{sha}")
            for old in versions[KEEP - 1:]:
                (folder / old["id"]).unlink(missing_ok=True)
        return sha

    def _version_bytes(self, pid: str, path: str, *, name: str = "", sha: str = "") -> bytes | None:
        for v in self._versions(pid, path):
            if v["id"] == name or (sha and v["sha"] == sha):
                return (self._history(pid, path) / v["id"]).read_bytes()
        return None

    def history(self, pid: str, path: str) -> dict:
        self.project(pid)
        return {"versions": self._versions(pid, path)}

    def version(self, pid: str, path: str, name: str) -> dict:
        project = self.project(pid)
        data = self._version_bytes(pid, path, name=name)
        if data is None:
            raise ValueError(tr("这份旧版不在了"))
        now = self._read(project, path)["bytes"]
        text = textmerge.decode(data)
        return {"text": text, "diff": textmerge.diff(textmerge.decode(now), text)}

    # ---------- 读写 ----------
    def _fetch(self, project: dict, paths: list[str], have: str = "") -> dict | None:
        got = self.relay.call(project["source"], "read", root=project["root"], paths=paths, have=have)
        if got.get("missing"):
            return None
        if "data" in got:
            got["bytes"] = base64.b64decode(got.pop("data"))
        return got

    def _read(self, project: dict, path: str) -> dict:
        got = self._fetch(project, [self._rel(path)])
        if not got:
            raise ValueError(tr("找不到文件 {name}", name=path))
        return got

    def open(self, pid: str, path: str) -> dict:
        project = self.project(pid)
        path = self._rel(path)
        if not path.lower().endswith((".tex", ".bib")):
            raise ValueError(tr("这里只能打开 .tex 和 .bib"))
        got = self._read(project, path)
        origin, readonly = project.get("locked", {}).get(path), False
        note = "" if origin is None else _generated_note(origin)
        try:
            text = textmerge.decode(got["bytes"])
        except UnicodeDecodeError:
            text, note, readonly = got["bytes"].decode("utf-8", errors="replace"), tr("文件不是 UTF-8 编码，只能看"), True
        self._keep(pid, path, got["bytes"], "disk")
        return {"path": path, "text": text, "sha": got["sha"], "mtime": got["mtime"], "readonly": readonly, "note": note}

    def stat(self, pid: str, paths: list[str]) -> dict:
        project = self.project(pid)
        return {"files": self.relay.call(project["source"], "stat", root=project["root"], paths=[self._rel(p) for p in paths])}

    def _conflict(self, pid: str, path: str, mine: bytes, base_sha: str, theirs: bytes) -> dict:
        self._keep(pid, path, theirs, "disk")
        self._keep(pid, path, mine, "mine")
        base = self._version_bytes(pid, path, sha=base_sha)
        a, b = textmerge.decode(mine), textmerge.decode(theirs)
        out = {"conflict": True, "sha": digest(theirs), "text": b, "merged": None, "diff": textmerge.diff(b, a)}
        if base is not None:  # 知道原来那一份，就能分清两边各改了什么
            old = textmerge.decode(base)
            out.update(merged=textmerge.merge(old, a, b), mine=textmerge.diff(old, a), theirs=textmerge.diff(old, b))
        return out

    def save(self, pid: str, path: str, text: str, base: str) -> dict:
        """base 是编辑器打开（或上次保存）时那一份的 sha256。文件已经不是那一份就不写，返回两边的差别。"""
        project = self.project(pid)
        path = self._rel(path)
        current = self._read(project, path)
        data = textmerge.encode(text, current["bytes"])
        if digest(data) == current["sha"]:  # 已经是这个内容（包括上次写成了、回话却断了）
            return {"sha": current["sha"], "mtime": current["mtime"], "same": True}
        if current["sha"] != base:
            return self._conflict(pid, path, data, base, current["bytes"])
        self._keep(pid, path, current["bytes"], "disk")  # 先留旧版，再写
        result = self.relay.call(project["source"], "write", root=project["root"], path=path,
                                 data=base64.b64encode(data).decode("ascii"), expect=base)
        if result.get("conflict"):
            return self._conflict(pid, path, data, base, base64.b64decode(result["data"]))
        self._keep(pid, path, data, "saved")
        return {"sha": result["sha"], "mtime": result["mtime"]}

    # ---------- 编译 ----------
    def _doc(self, project: dict, path: str) -> dict:
        doc = next((d for d in project["docs"] if d["path"] == path), None)
        if not doc:
            raise ValueError(tr("请选一个要编译的 .tex"))
        return doc

    def builder(self, pid: str, path: str) -> compiler.Builder:
        self._doc(self.project(pid), path)
        with self.lock:
            key = hashlib.sha256(path.encode("utf-8")).hexdigest()[:10]
            return self.builders.setdefault((pid, path), compiler.Builder(self.home / pid / "build" / key))

    def _collect(self, pid: str, path: str, *, text_only: bool = False) -> dict:
        project = self.project(pid)
        doc, builder = self._doc(project, path), self.builder(pid, path)

        def read(paths):
            if text_only and not paths[0].lower().endswith((".tex", ".bib")):
                return None
            sha, cached = builder.cached(paths[0])
            got = self._fetch(project, paths, sha)
            if got and "bytes" not in got:
                try:
                    data = cached.read_bytes()
                except OSError:
                    data = b""
                got = {**got, "bytes": data} if digest(data) == got["sha"] else self._fetch(project, paths)
            return got
        return sources.collect(read, doc["path"], doc["build_dir"])

    def compile(self, pid: str, path: str) -> dict:
        return self.builder(pid, path).build(self._collect(pid, path))

    # ---------- 引用 ----------
    def outline(self, pid: str, path: str) -> dict:
        """这份底稿用到的 .tex / .bib，以及每条参考文献在库里的对应。"""
        project, got = self.project(pid), self._collect(pid, path, text_only=True)
        used: dict[str, list] = {}
        for name, text in got["texts"].items():
            if name.endswith(".tex"):
                for key, line in sources.cited(text):
                    used.setdefault(key, []).append({"path": name, "line": line})
        lib = self.app.lib
        papers = [p for p in lib.list() if not p.get("load_error")]
        refs, seen = [], set()
        for name, text in got["texts"].items():
            if name.endswith(".bib"):
                for entry in bibtex.parse(text):
                    if entry["key"] not in seen:
                        seen.add(entry["key"])
                        row = bibmatch.match(entry, papers, lib, project.get("links", {}).get(entry["key"]))
                        refs.append({**row, "bib": name, "used": used.get(entry["key"], [])})
        undefined = [{"key": k, "used": v} for k, v in used.items() if k not in seen and k != "*"]
        return {"files": sorted(got["texts"], key=lambda p: (p != path, p.endswith(".bib"), p)), "refs": refs, "undefined": undefined, "texts": got["texts"]}

    def link(self, pid: str, key: str, target: str) -> dict:
        """用户指定某条文献对应库里哪一篇；target 为空表示恢复自动匹配。"""
        if target and not self.app.lib.ws(target):
            raise ValueError(tr("目标论文不在文献库中"))

        def change(projects):
            links = next(p for p in projects if p["id"] == pid).setdefault("links", {})
            links.pop(key, None)
            if target:
                links[key] = target
        self.project(pid)
        self._update(change)
        return {"ok": True}
