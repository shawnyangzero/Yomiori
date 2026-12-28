"""把读写请求交给放论文的那台电脑：连接程序来取，做完交回（见 connector.py）。"""
from __future__ import annotations

import queue
import threading
import time
import uuid

from ..app.i18n import tr
from .folder import Folder

HOLD = 25      # 没有活时连接程序每次等多久
ONLINE = 40    # 多久没来就算断开
TIMEOUT = 45


def explain(code: str) -> str:
    return {
        "NO_FOLDER": tr("找不到这个文件夹"),
        "NOT_ALLOWED": tr("这个位置或文件类型不允许读写"),
        "TOO_LARGE": tr("文件太大"),
        "MISSING": tr("文件不在了，可能被移走或改名"),
        "BUSY": tr("文件正被别的程序占用，请稍后再存"),
    }.get(code, code)


class _Agent:
    def __init__(self, name: str):
        self.name, self.allow, self.seen = name, [], 0.0
        self.jobs: queue.Queue = queue.Queue()
        self.waiting: dict[str, dict] = {}


class Relay:
    def __init__(self):
        self.agents: dict[str, _Agent] = {}
        self.lock = threading.Lock()
        self.local = Folder()

    def _agent(self, name: str) -> _Agent:
        with self.lock:
            return self.agents.setdefault(name, _Agent(name))

    def sources(self) -> list[dict]:
        now = time.monotonic()
        with self.lock:
            return [{"id": "", "name": tr("Yomiori 所在的电脑"), "online": True, "allow": []}] + [
                {"id": a.name, "name": a.name, "online": now - a.seen < ONLINE, "allow": a.allow} for a in self.agents.values()]

    def poll(self, name: str, allow: list[str], hold: float = HOLD) -> dict:
        agent = self._agent(name)
        agent.allow, agent.seen = allow, time.monotonic()
        end = time.monotonic() + hold
        while (left := end - time.monotonic()) > 0:
            try:
                job = agent.jobs.get(timeout=left)
            except queue.Empty:
                break
            if job["id"] in agent.waiting:  # 等的人已经放弃的不再做，避免过后突然写文件
                agent.seen = time.monotonic()
                return {k: job[k] for k in ("id", "op", "args")}
        agent.seen = time.monotonic()
        return {}

    def reply(self, name: str, body: dict) -> dict:
        agent = self._agent(name)
        agent.seen = time.monotonic()
        job = agent.waiting.get(str(body.get("id")))
        if job:
            job["reply"] = body
            job["done"].set()
        return {"ok": bool(job)}

    def call(self, source: str, op: str, **args) -> dict:
        if not source:
            try:
                return self.local.run(op, args)
            except ValueError as e:
                raise ValueError(explain(str(e))) from None
        agent = self.agents.get(source)
        if not agent or time.monotonic() - agent.seen > ONLINE:
            raise ValueError(tr("连不上放论文的电脑“{name}”，请确认它开着、连接程序在运行", name=source))
        job = {"id": uuid.uuid4().hex, "op": op, "args": args, "done": threading.Event()}
        agent.waiting[job["id"]] = job
        agent.jobs.put(job)
        try:
            if not job["done"].wait(TIMEOUT):
                raise ValueError(tr("放论文的电脑“{name}”没有回应，请稍后再试", name=source))
        finally:
            agent.waiting.pop(job["id"], None)
        if "error" in job["reply"]:
            raise ValueError(explain(str(job["reply"]["error"])))
        return job["reply"]["result"]
