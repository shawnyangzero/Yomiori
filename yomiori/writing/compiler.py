"""编译：把用到的文件放进数据目录里的工作文件夹，跑 tectonic，读出问题和 PDF 里的引用位置。

论文文件夹里不写任何东西；编译失败时上一次成功的 PDF 还在。
"""
from __future__ import annotations

import base64
import io
import os
import re
import shutil
import subprocess
import threading
import time
from contextlib import closing
from pathlib import Path

from ..app.i18n import tr
from ..library.store import now_iso, read_json, write_json_atomic
from . import sources, synctex

TIMEOUT = 240
_LINE = re.compile(r"^(error|warning): (?:(.+?):(\d+): )?(.*)$")


def tectonic() -> str | None:
    return shutil.which("tectonic")


def _run(folder: Path, main: str, out: Path) -> tuple[int, str]:
    """先只用已经下载过的宏包（快，也不联网）；缺了再允许下载。"""
    text = ""
    for extra in (["--only-cached"], []):
        cmd = [tectonic(), "--untrusted", "--keep-logs", "--synctex", "--color", "never", "--outdir", str(out), *extra, main]
        try:
            done = subprocess.run(cmd, cwd=folder, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=TIMEOUT,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except subprocess.TimeoutExpired:
            return 1, text + "\nerror: " + tr("编译超过 {n} 秒，已停止", n=TIMEOUT)
        text = done.stdout.decode("utf-8", errors="replace")
        # 本机没有的宏包、字体才值得联网再编一次；已经指到某一行、又跟文件无关的，是底稿写错了
        wrong = [m[4] for line in text.splitlines() if (m := _LINE.match(line.strip())) and m[1] == "error" and m[2]]
        if done.returncode == 0 or wrong and not any(re.search(r"file|font|metric|found", w, re.I) for w in wrong):
            break
    return done.returncode, text


def _find(texts: dict[str, str], pattern: str) -> tuple[str, int]:
    for path, text in texts.items():
        if path.endswith(".tex") and (m := re.search(pattern, sources.uncomment(text))):
            return path, text.count("\n", 0, m.start()) + 1
    return "", 0


def issues(output: str, log: str, got: dict) -> list[dict]:
    """编译输出 → [{level, path, line, text}]，位置换回论文文件夹里的文件和行号。"""
    real = {place: f["path"] for place, f in got["files"].items()}
    base = os.path.dirname(got["main"])

    def where(name: str) -> str:
        place = os.path.normpath(os.path.join(base, name)).replace("\\", "/")
        return real.get(place) or real.get(place + ".tex") or ""

    out, seen, boxes = [], set(), []

    def add(level, path, line, text):
        if (path, line, text) not in seen:
            seen.add((path, line, text))
            out.append({"level": level, "path": path, "line": line, "text": text})

    for m in got["missing"]:
        add("error", m["path"], m["line"], tr("找不到文件 {name}", name=m["name"]))
    # LaTeX 把长行折成 79 列，先接回去
    joined = re.sub(r"(?m)^(.{79})\n", r"\1", log)
    context = re.findall(r"(?m)^! (.+)\n(?:(?!^!).*\n)*?l\.(\d+) ?(.*)$", joined)
    for line in output.splitlines():
        m = _LINE.match(line.strip())
        if not m:
            continue
        level, name, number, text = m[1], m[2] or "", int(m[3] or 0), m[4]
        path = where(name) if name else ""
        if level == "error":
            if not text.strip() or re.match(r"halted on potentially-recoverable|something bad happened inside|the \w+ engine had an unrecoverable", text):
                continue
            hint = next((c[2].strip() for c in context if int(c[1]) == number and c[2].strip()), "")
            add("error", path, number, text + (f"  ⟵ {hint[-60:]}" if hint else ""))
        elif re.search(r"(Over|Under)full \\[hv]box", text):
            boxes.append({"path": path, "line": number, "text": text})
    stopped = re.search(r"(?m)^error: ", output)  # 中途停下的那一遍还没读到参考文献，这时说“没有”是假的
    for kind, key in () if stopped else dict.fromkeys(re.findall(r"(Citation|Reference) [`'‘]([^'’]+)['’] (?:on page \S+ )?undefined", joined)):
        path, line = _find(got["texts"], r"\\[A-Za-z]*(?:cite|ref)[A-Za-z]*\*?\s*(?:\[[^\]]*\]\s*)*\{[^{}]*" + re.escape(key))
        add("warning", path, line, tr("参考文献里没有 {key}", key=key) if kind == "Citation" else tr("没有定义的标签 {key}", key=key))
    wide = {}
    for b in boxes:  # 超出 5pt 的才看得出来
        size = re.search(r"Overfull \\hbox \(([\d.]+)pt", b["text"])
        if size and float(size[1]) >= 5:
            wide[(b["path"], b["line"])] = float(size[1])
    for (path, line), size in wide.items():
        add("info", path, line, tr("这一行超出版心 {n} pt", n=round(size, 1)))
    return sorted(out, key=lambda i: ("error", "warning", "info").index(i["level"]))


def pdf_pages(pdf: Path) -> list[dict]:
    """每页大小和可点的位置：文献引用带键，其余（图表、章节）带目标页。坐标按页宽高归一化，原点左上。"""
    import pypdf
    reader = pypdf.PdfReader(str(pdf))
    names, pages = reader.named_destinations, []
    number = {}
    for page in reader.pages:
        x0, y0, x1, y1 = (float(v) for v in page.mediabox)
        w, h, links = x1 - x0, y1 - y0, []
        for ref in page.get("/Annots") or []:
            a = ref.get_object()
            action = a.get("/A") or {}
            dest = a.get("/Dest") or (action.get("/D") if action.get("/S") == "/GoTo" else None)
            url = str(action.get("/URI") or "")
            if a.get("/Subtype") != "/Link" or not (url or isinstance(dest, (str, bytes))):
                continue
            l, b, r, t = (float(v) for v in a["/Rect"])
            link = {"box": [round((min(l, r) - x0) / w, 5), round((y1 - max(b, t)) / h, 5), round(abs(r - l) / w, 5), round(abs(t - b) / h, 5)]}
            dest = dest.decode("latin-1") if isinstance(dest, bytes) else str(dest or "")
            if dest.startswith("cite."):
                link["key"] = dest[5:]
            elif url:
                link["url"] = url
            elif dest in names:
                if dest not in number:
                    number[dest] = reader.get_destination_page_number(names[dest])
                link["page"] = number[dest] + 1
            else:
                continue
            links.append(link)
        pages.append({"w": round(w, 1), "h": round(h, 1), "links": links})
    return pages


def _spot(saved: dict, hits: dict, around: tuple | None, words: str) -> tuple[str, int, int] | None:
    """位置记录 → (文件, 第一行, 最后一行)。字和那几行对不上时（标题、作者是在别处排出来的）改按字找。"""
    rows = {place: f["text"].replace("\r", "").split("\n") for place, f in saved["files"].items()}

    def mine(name: str) -> str:
        try:
            place = Path(os.path.normpath(name)).relative_to(saved["root"]).as_posix()
        except ValueError:
            return ""
        return place if place in rows else ""

    wanted = {w.lower() for w in re.findall(r"[^\W\d_]{4,}", words)}

    def match(text: str) -> float:
        text = text.lower()
        return sum(w in text for w in wanted) / len(wanted) if wanted else 0

    by_file: dict[str, dict[int, int]] = {}
    for (name, line), n in hits.items():
        if place := mine(name):
            by_file.setdefault(place, {})[line] = n
    found = None
    if by_file:
        place, counts = max(by_file.items(), key=lambda kv: sum(kv[1].values()))
        total = sum(counts.values())
        # 换页、浮动体会留下零星的别处行号；空行是段落的结尾
        keep = [n for n, c in counts.items() if c >= total * .02 and n <= len(rows[place]) and rows[place][n - 1].strip()]
        if keep:
            found = place, min(keep), max(keep)
            if len(wanted) < 3 or match("\n".join(rows[place][found[1] - 1:found[2]])) >= .5:
                return found
    if len(wanted) >= 2:
        best = max(((match(row), place, n) for place, lines in rows.items() for n, row in enumerate(lines, 1)), default=(0, "", 0))
        if best[0] >= .6:
            return best[1], best[2], best[2]
    if found:
        return found  # 公式排出来的字和源码本来就不像
    if not hits and around and (place := mine(around[0])) and around[1] <= len(rows[place]) and rows[place][around[1] - 1].strip():
        return place, around[1], around[1]
    return None


class Builder:
    """一份底稿的编译目录：src/ 用到的文件，out/ 这次的输出，good/ 最近一次成功的 PDF。"""

    def __init__(self, root: Path):
        self.root = root
        self.lock = threading.Lock()

    @property
    def pdf(self) -> Path:
        return self.root / "good" / "paper.pdf"

    def cached(self, path: str) -> tuple[str, Path]:
        """上次取来的这个文件，内容没变就不用再从另一台电脑传一遍。"""
        entry = (read_json(self.root / "files.json", {}) or {}).get(path) or {}
        return entry.get("sha", ""), self.root / "src" / entry.get("place", "-")

    def state(self) -> dict:
        return read_json(self.root / "build.json", {}) or {}

    def build(self, got: dict) -> dict:
        with self.lock:
            return self._build(got)

    def _build(self, got: dict) -> dict:
        if not tectonic():
            raise ValueError(tr("Yomiori 所在的电脑上没有找到 tectonic，装好后才能编译"))
        if not got["files"]:
            raise ValueError(tr("文件不在了，可能被移走或改名"))
        started, src, out = time.monotonic(), self.root / "src", self.root / "out"
        for old in (src, out):
            shutil.rmtree(old, ignore_errors=True)
            old.mkdir(parents=True)
        for place, f in got["files"].items():
            target = src / place
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(f["bytes"])
        write_json_atomic(self.root / "files.json", {f["path"]: {"sha": f["sha"], "place": place} for place, f in got["files"].items()})
        main = src / got["main"]
        code, output = _run(main.parent, main.name, out)
        log_file = out / (main.stem + ".log")
        log = log_file.read_text(encoding="utf-8", errors="replace") if log_file.is_file() else ""
        made = out / (main.stem + ".pdf")
        ok = code == 0 and made.is_file()
        found = issues(output, log, got)
        if not ok and not any(i["level"] == "error" for i in found):
            found.insert(0, {"level": "error", "path": "", "line": 0, "text": (output.strip().splitlines() or [tr("编译失败")])[-1]})
        previous = self.state()
        state = {"ok": ok, "at": now_iso(), "seconds": round(time.monotonic() - started, 1), "issues": found,
                 "log": output[-20000:], "sources": {f["path"]: f["sha"] for f in got["files"].values()},
                 "pages": previous.get("pages") or [], "pdf": previous.get("pdf") or "", "pdf_at": previous.get("pdf_at") or ""}
        if ok:
            pages = pdf_pages(made)
            good = self.root / "good"
            shutil.rmtree(good, ignore_errors=True)  # 旧的页面图一起删掉
            good.mkdir(parents=True)
            os.replace(made, self.pdf)
            places = out / (main.stem + ".synctex.gz")
            if places.is_file():  # 位置记录和当时的源码一起留着：之后底稿改了、或者下一次没编译成，也对得上这份 PDF
                os.replace(places, good / "places.gz")
                write_json_atomic(good / "source.json", {"root": str(src.resolve()), "files": {
                    place: {"path": f["path"], "text": f["bytes"].decode("utf-8", errors="replace")}
                    for place, f in got["files"].items() if place.endswith((".tex", ".tikz"))}})
            state.update(pages=pages, pdf=format(time.time_ns(), "x"), pdf_at=state["at"])
        shutil.rmtree(out, ignore_errors=True)
        write_json_atomic(self.root / "build.json", state)
        return state

    def locate(self, number: int, box: list[float]) -> dict:
        """PDF 上框的一块（按页宽高归一化）：那块的图、里面的字、对应源码的哪几行。对不上时 path 为空。"""
        from ..pdf.pdfwork import open_pdf
        x, y, w, h = (min(1.0, max(0.0, float(v))) for v in box)
        with self.lock:
            if not self.pdf.is_file():
                raise ValueError(tr("还没有编译出 PDF"))
            with open_pdf(self.pdf) as doc:
                if not 1 <= number <= len(doc):
                    raise ValueError(tr("没有这一页"))
                with closing(doc[number - 1]) as page:
                    pw, ph = page.get_size()
                    x1, y1 = min(pw, (x + w) * pw), min(ph, (y + h) * ph)
                    x, y = x * pw, y * ph
                    if x1 - x < 2 or y1 - y < 2:
                        raise ValueError(tr("框得太小了"))
                    with closing(page.get_textpage()) as text:
                        words = text.get_text_bounded(left=x, right=x1, bottom=ph - y1, top=ph - y).strip()
                    scale = min(200 / 72, 1800 / (x1 - x), 1800 / (y1 - y))
                    with closing(page.render(scale=scale, crop=(x, ph - y1, pw - x1, y))) as bitmap:
                        image = bitmap.to_pil().convert("RGB")
            saved = read_json(self.root / "good" / "source.json", None)
            hits, around = synctex.lines_in(self.root / "good" / "places.gz", number, (x, y, x1, y1)) if saved else ({}, None)
        raw = io.BytesIO()
        image.save(raw, "PNG")
        out = {"image": "data:image/png;base64," + base64.b64encode(raw.getvalue()).decode("ascii"), "words": words, "path": "", "line": 0, "end": 0, "text": ""}
        if saved and (spot := _spot(saved, hits, around, words)):
            place, first, last = spot
            file = saved["files"][place]
            out.update(path=file["path"], line=first, end=last, text="\n".join(file["text"].replace("\r", "").split("\n")[first - 1:last]))
        return out

    def page(self, number: int, width: int) -> Path | None:
        """PDF 某一页的图，第一次看到时才画。"""
        from ..pdf.pdfwork import open_pdf
        width = max(400, min(int(width), 2400))
        target = self.root / "good" / f"page-{number:03d}-{width}.webp"
        if target.is_file():
            return target
        with self.lock:
            if not self.pdf.is_file():
                return None
            with open_pdf(self.pdf) as doc:
                if not 1 <= number <= len(doc):
                    return None
                with closing(doc[number - 1]) as page, closing(page.render(scale=width / page.get_width())) as bitmap:
                    image = bitmap.to_pil().convert("RGB")
            tmp = target.with_suffix(f".{threading.get_ident()}.tmp")
            image.save(tmp, "WEBP", quality=88, method=4)
            os.replace(tmp, target)
        return target
