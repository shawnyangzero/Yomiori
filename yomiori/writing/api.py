"""“写论文”页的接口。"""
from __future__ import annotations

from urllib.parse import parse_qs

from ..app import config
from ..chat import chat, chat_models, chat_store
from . import assistant
from .projects import Writing

PREFIX = "/api/writing/"


def create(app) -> Writing:
    return Writing(app, config.HOME / "writing")


def get(handler, path: str, query: str):
    writing, name = handler.app.writing, path[len(PREFIX):]
    raw = parse_qs(query)
    q = {k: v[0] for k, v in raw.items()}
    pid, file = q.get("project", ""), q.get("path", "")
    if name == "state":
        return handler._json(200, {**writing.state(), "token": handler.app.token})
    if name == "connector":  # 放论文的电脑来取活；和写操作一样要令牌
        if handler.headers.get("X-Token") != handler.app.token:
            return handler._json(403, {"error": "bad token"})
        return handler._json(200, writing.relay.poll(q.get("name", "?")[:80], raw.get("allow", [])))
    if name == "file":
        return handler._json(200, writing.open(pid, file))
    if name == "stat":
        return handler._json(200, writing.stat(pid, raw.get("path", [])))
    if name == "outline":
        return handler._json(200, {k: v for k, v in writing.outline(pid, file).items() if k != "texts"})
    if name == "history":
        return handler._json(200, writing.history(pid, file))
    if name == "version":
        return handler._json(200, writing.version(pid, file, q.get("id", "")))
    if name == "build":
        return handler._json(200, writing.builder(pid, file).state())
    if name == "threads":
        return handler._json(200, {"threads": chat_store.threads(assistant.workspace(writing, pid)), **chat_models.listing(config.load())})
    if name == "media":
        ws, image = assistant.workspace(writing, pid), q.get("name", "")
        found = chat.image_paths(ws, [{"images": [image]}])
        return handler._file(found[0] if found else None, cache=True)
    if name == "page":
        return handler._file(writing.builder(pid, file).page(int(q.get("n", "1")), int(q.get("w", "1200"))), cache=True)
    if name == "pdf":
        pdf = writing.builder(pid, file).pdf
        return handler._file(pdf if pdf.is_file() else None, ctype="application/pdf")
    return handler._json(404, {"error": "not found"})


def post(app, path: str, body: dict):
    writing, name = app.writing, path[len(PREFIX):]
    pid, file = str(body.get("project") or ""), str(body.get("path") or "")
    if name == "connector":
        return writing.relay.reply(str(body.get("name") or "?")[:80], body)
    if name == "scan":
        return writing.scan(str(body.get("source") or ""), str(body.get("root") or ""))
    if name == "project":
        return writing.remove_project(str(body.get("id"))) if body.get("remove") else writing.save_project(body)
    if name == "save":
        return writing.save(pid, file, str(body["text"]), str(body.get("base") or ""))
    if name == "compile":
        return writing.compile(pid, file)
    if name == "locate":
        return writing.builder(pid, file).locate(int(body.get("page") or 0), list(body.get("box") or [])[:4])
    if name == "thread":
        ws, thread = assistant.workspace(writing, pid), str(body.get("thread") or "")
        chat_store.delete(ws, thread) if body.get("remove") else chat_store.rename(ws, thread, str(body.get("title") or ""))
        return {"ok": True}
    if name == "link":
        return writing.link(pid, str(body.get("key") or ""), str(body.get("target") or ""))
    return None


def ask(handler, body: dict):
    """问 AI：流式回答，和阅读页同一个格式。"""
    from ..server.chat_handler import handle
    writing, pid = handler.app.writing, str(body.get("project") or "")
    refs = [r for r in body.get("refs") or [] if isinstance(r, dict)][:12]
    body = {**body, "refs": [{**r, "anchor": f"{r.get('path', '')}:{r.get('line', '')}"} for r in refs]}
    return handle(handler, assistant.workspace(writing, pid), body,
                  lambda messages, found: assistant.prompt(writing, pid, body, messages, found))
