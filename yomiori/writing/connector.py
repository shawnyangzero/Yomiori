"""论文文件夹连接程序：Yomiori 装在另一台电脑（服务器）上时，在放论文的这台电脑上运行。

  python -m yomiori.writing.connector --server http://127.0.0.1:8765 --allow E:\\Papers

它主动去问 Yomiori 有没有要读写的文件，自己不开端口；只读写 --allow 指定的文件夹。
只用标准库，断线会自动重连。
"""
from __future__ import annotations

import argparse
import http.client
import json
import socket
import sys
import time
from urllib.parse import quote, urlsplit

from .folder import Folder

VERSION = 1


class Connector:
    def __init__(self, server: str, allowed: list[str], name: str = ""):
        self.address = urlsplit(server)
        self.folder = Folder(allowed)
        self.name = name or socket.gethostname()
        self.token = ""

    def _call(self, method: str, path: str, body: dict | None = None, timeout: float = 60) -> dict:
        conn = http.client.HTTPConnection(self.address.hostname, self.address.port or 80, timeout=timeout)
        try:
            data = None if body is None else json.dumps(body).encode("utf-8")
            conn.request(method, path, data, {"X-Token": self.token, "Content-Type": "application/json"})
            response = conn.getresponse()
            raw = response.read()
            if response.status == 403:  # 服务重启过，令牌换了
                self.token = ""
            if response.status != 200:
                raise OSError(f"HTTP {response.status}")
            return json.loads(raw)
        finally:
            conn.close()

    def step(self) -> bool:
        """问一次、做完、交回结果。没有活时 Yomiori 过一会儿返回空的。"""
        if not self.token:
            self.token = self._call("GET", "/api/writing/state")["token"]
        where = "&allow=".join([""] + [quote(str(p)) for p in self.folder.allowed])
        job = self._call("GET", f"/api/writing/connector?name={quote(self.name)}&v={VERSION}{where}")
        if not job.get("id"):
            return False
        try:
            reply = {"id": job["id"], "result": self.folder.run(job["op"], job["args"])}
        except (ValueError, OSError, TypeError) as e:
            reply = {"id": job["id"], "error": str(e) if isinstance(e, ValueError) else f"{type(e).__name__}: {e}"}
        self._call("POST", "/api/writing/connector", {**reply, "name": self.name})
        return True

    def run(self):
        wait = 1
        while True:
            try:
                self.step()
                wait = 1
            except (OSError, ValueError, KeyError, http.client.HTTPException):
                time.sleep(wait)
                wait = min(wait * 2, 15)


def main():
    p = argparse.ArgumentParser(description="Yomiori connector for LaTeX folders on this computer")
    p.add_argument("--server", default="http://127.0.0.1:8765")
    p.add_argument("--allow", action="append", required=True, help="folder Yomiori may read and edit (repeatable)")
    p.add_argument("--name", default="")
    a = p.parse_args()
    lock = socket.socket()  # 同一台电脑只跑一个
    if sys.platform == "win32":
        lock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    try:
        lock.bind(("127.0.0.1", 8768))
    except OSError:
        sys.exit("connector already running")
    Connector(a.server, a.allow, a.name).run()


if __name__ == "__main__":
    main()
