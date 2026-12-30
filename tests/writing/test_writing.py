"""写论文：保存防覆盖、旧版、合并、换行符、找文件、引用对应、编译报错定位、连接程序。  python -m unittest tests.writing.test_writing"""
import base64
import gzip
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from yomiori.library.library import Library
from yomiori.library.store import write_json_atomic
from yomiori.chat import chat
from yomiori.writing import assistant, bibmatch, bibtex, compiler, sources, synctex, textmerge
from yomiori.writing.folder import Folder, digest
from yomiori.writing.projects import Writing
from yomiori.writing.relay import Relay

BIB = r"""@article{casado2013,author={Casado, Jorge and Santamar{\'\i}a, Rafael},title={The effect of {US} holidays: when the cat's away\ldots},year={2013},doi={10.1111/j.1467-629X.2011.00460.x}}
@string{jf = "Journal of Finance"}
@article{lou2012,
  author = {Lou, Dong},
  title = "A flow-based explanation for {R}eturn predictability",
  journal = jf # " Series",
  year = 2012, doi={10.1093/rfs/hhs103}
}
@misc{hkex, author={{Hong Kong Exchanges and Clearing}}, title={Trading calendar}, year={2023}}
"""
TEX = "\\documentclass{article}\n\\begin{document}\nOne \\citep[see][p.~2]{lou2012, casado2013}. % \\cite{no}\n\nTwo.\n\\includegraphics[width=1cm]{fig1}\n\\input{tab}\n\\bibliography{refs}\n\\end{document}\n"


class App:
    def __init__(self, root):
        self.lib = Library(root)


class WritingCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.paper = self.root / "paper folder"
        for name, data in {"draft/work.tex": TEX, "paper/refs.bib": BIB, "paper/tab.tex": "table\n", "paper/main.tex": TEX}.items():
            (self.paper / name).parent.mkdir(parents=True, exist_ok=True)
            (self.paper / name).write_bytes(data.encode())
        (self.paper / "paper/fig1.pdf").write_bytes(b"%PDF-")
        self.app = App(self.root / "library")
        self.w = Writing(self.app, self.root / "writing")
        self.pid = self.w.save_project({"root": str(self.paper), "docs": [{"path": "draft/work.tex", "build_dir": "paper"}],
                                        "locked": {"paper/main.tex": "由脚本生成"}})["id"]
        self.work = self.paper / "draft/work.tex"

    def add_paper(self, pid, *, front="", pdf=True, **meta):
        folder = self.app.lib.root / pid
        (folder / "extract").mkdir(parents=True)
        write_json_atomic(folder / "paper.json", {"meta": meta})
        write_json_atomic(folder / "item.json", {})
        if pdf:
            (folder / "source.pdf").write_bytes(b"%PDF-1.4")
        (folder / "extract/page-001.txt").write_text(front, encoding="utf-8")


class SaveTest(WritingCase):
    def test_save_then_change_back_is_byte_identical(self):
        before = self.work.read_bytes()
        opened = self.w.open(self.pid, "draft/work.tex")
        one = self.w.save(self.pid, "draft/work.tex", opened["text"].replace("Two.", "Two!"), opened["sha"])
        self.assertIn(b"Two!", self.work.read_bytes())
        self.w.save(self.pid, "draft/work.tex", opened["text"], one["sha"])
        self.assertEqual(self.work.read_bytes(), before)
        kinds = [v["kind"] for v in self.w.history(self.pid, "draft/work.tex")["versions"]]
        self.assertEqual(kinds, ["saved", "saved", "disk"])
        self.assertEqual([p.name for p in self.work.parent.iterdir()], ["work.tex"])

    def test_outside_change_is_never_overwritten(self):
        opened = self.w.open(self.pid, "draft/work.tex")
        self.work.write_bytes(TEX.replace("One", "Uno").encode())
        mine = opened["text"].replace("Two.", "Two!")
        got = self.w.save(self.pid, "draft/work.tex", mine, opened["sha"])
        self.assertTrue(got["conflict"])
        self.assertIn(b"Uno", self.work.read_bytes())
        self.assertNotIn(b"Two!", self.work.read_bytes())
        self.assertIn("Uno", got["merged"])
        self.assertIn("Two!", got["merged"])
        # 用户选了用自己的：以冲突里看到的那一份为底再存，别人的那份在旧版里
        self.assertIn("sha", self.w.save(self.pid, "draft/work.tex", mine, got["sha"]))
        versions = self.w.history(self.pid, "draft/work.tex")["versions"]
        other = next(v for v in versions if v["sha"] == got["sha"])
        self.assertIn("Uno", self.w.version(self.pid, "draft/work.tex", other["id"])["text"])

    def test_change_between_check_and_write_is_caught(self):
        opened = self.w.open(self.pid, "draft/work.tex")
        real = self.w.relay.call

        def race(source, op, **args):
            if op == "write":
                self.work.write_bytes(b"someone else\n")
            return real(source, op, **args)
        with mock.patch.object(self.w.relay, "call", race):
            got = self.w.save(self.pid, "draft/work.tex", "mine\n", opened["sha"])
        self.assertTrue(got["conflict"])
        self.assertEqual(self.work.read_bytes(), b"someone else\n")

    def test_generated_files_can_be_edited_with_a_warning(self):
        project = self.w.project(self.pid)
        self.w.save_project({**project, "locked": {"paper/main.tex": "由 make.py 生成，在这里只能看"}})
        opened = self.w.open(self.pid, "paper/main.tex")
        self.assertFalse(opened["readonly"])
        self.assertTrue(opened["note"].startswith("由 make.py 生成。可以改"))
        self.w.save(self.pid, "paper/main.tex", "x\n", opened["sha"])
        self.assertEqual((self.paper / "paper/main.tex").read_text(), "x\n")
        self.assertEqual([v["kind"] for v in self.w.history(self.pid, "paper/main.tex")["versions"]], ["saved", "disk"])
        self.assertEqual(self.w.open(self.pid, "draft/work.tex")["note"], "")

    def test_outside_paths_are_refused(self):
        for path in ("../secret.tex", "/etc/x.tex", "C:/x.tex", "paper/fig1.pdf"):
            with self.assertRaises(ValueError):
                self.w.open(self.pid, path)
        with self.assertRaises(ValueError):
            Folder([str(self.paper / "draft")]).read(str(self.paper / "paper"), ["refs.bib"])
        with self.assertRaises(ValueError):
            Folder().write(str(self.paper), "paper/fig1.pdf", "", "")

    def test_newlines_survive(self):
        self.assertEqual(textmerge.encode("a\nB\nc\n", b"a\r\nb\r\nc\r\n"), b"a\r\nB\r\nc\r\n")
        mixed = b"a\r\nb\nc\r\nd\r\n"
        self.assertEqual(textmerge.encode(textmerge.decode(mixed), mixed), mixed)
        self.assertEqual(textmerge.encode("a\nb\nnew\nc\nd\n", mixed), b"a\r\nb\nnew\r\nc\r\nd\r\n")

    def test_merge(self):
        base = "1\n2\n3\n4\n5"
        self.assertEqual(textmerge.merge(base, "1\nx\n3\n4\n5", "1\n2\n3\n4\ny\nz"), "1\nx\n3\n4\ny\nz")
        self.assertIsNone(textmerge.merge(base, "1\nx\n3\n4\n5", "1\ny\n3\n4\n5"))
        self.assertEqual(textmerge.merge(base, "1\nx\n3\n4\n5", "1\nx\n3\n4\n5"), "1\nx\n3\n4\n5")


class SourceTest(WritingCase):
    def test_collect_places_draft_in_build_dir(self):
        got = self.w._collect(self.pid, "draft/work.tex")
        self.assertEqual(got["main"], "paper/work.tex")
        self.assertEqual({k: f["path"] for k, f in got["files"].items()}, {
            "paper/work.tex": "draft/work.tex", "paper/fig1.pdf": "paper/fig1.pdf", "paper/tab.tex": "paper/tab.tex", "paper/refs.bib": "paper/refs.bib"})
        self.assertEqual(got["missing"], [])
        (self.paper / "paper/tab.tex").unlink()
        self.assertEqual(self.w._collect(self.pid, "draft/work.tex")["missing"], [{"path": "draft/work.tex", "line": 7, "name": "tab.tex"}])

    def test_citations_skip_comments_and_keep_lines(self):
        self.assertEqual(sources.cited(TEX), [("lou2012", 3), ("casado2013", 3)])

    def test_bib(self):
        entries = {e["key"]: e for e in bibtex.parse(BIB)}
        self.assertEqual(list(entries), ["casado2013", "lou2012", "hkex"])
        self.assertEqual(entries["lou2012"]["line"], 3)
        self.assertEqual(entries["lou2012"]["fields"]["year"], "2012")
        self.assertEqual(bibtex.surnames(entries["casado2013"]["fields"]["author"]), ["Casado", "Santamaría"])
        self.assertEqual(bibtex.label(entries["lou2012"])["title"], "A flow-based explanation for Return predictability")
        self.assertEqual(bibtex.surnames(entries["hkex"]["fields"]["author"]), ["Hong Kong Exchanges and Clearing"])


class MatchTest(WritingCase):
    TITLE = "A flow-based explanation for return predictability"

    def status(self, key="lou2012"):
        return next(r for r in self.w.outline(self.pid, "draft/work.tex")["refs"] if r["key"] == key)

    def test_missing(self):
        self.add_paper("other1", title_en="Something else entirely", doi="10.1/x")
        got = self.status()
        self.assertEqual((got["status"], got["target"], got["url"]), ("missing", "", "https://doi.org/10.1093/rfs/hhs103"))
        self.assertEqual(got["used"], [{"path": "draft/work.tex", "line": 3}])

    def test_doi_title_and_pdf_agree(self):
        self.add_paper("lou1", title_en=self.TITLE, doi="10.1093/RFS/hhs103", authors=["Dong Lou"], year=2012, front="A Flow-Based Explana-\ntion for Return Predictability")
        self.assertEqual((self.status()["status"], self.status()["target"]), ("ok", "lou1"))

    def test_wrong_pdf_under_right_card_is_not_opened(self):
        self.add_paper("lou1", title_en=self.TITLE, doi="10.1093/rfs/hhs103", year=2012, front="A completely different article")
        self.assertEqual((self.status()["status"], self.status()["target"]), ("check", ""))

    def test_same_doi_other_title_needs_a_look(self):
        self.add_paper("lou1", title_en="Unrelated card", doi="10.1093/rfs/hhs103", front="Unrelated card")
        self.assertEqual(self.status()["status"], "check")

    def test_title_alone_is_not_enough(self):
        self.add_paper("lou1", title_en=self.TITLE, front=self.TITLE)
        self.assertEqual(self.status()["status"], "check")
        self.add_paper("lou2", title_en=self.TITLE, authors=["Dong Lou"], year=2011, front=self.TITLE)
        self.assertEqual((self.status()["status"], self.status()["target"]), ("ok", "lou2"))

    def test_other_version_with_its_own_doi_needs_a_look(self):
        self.add_paper("wpaper1", title_en=self.TITLE, doi="10.2139/ssrn.1", authors=["Dong Lou"], year=2012, front=self.TITLE)
        self.assertEqual(self.status()["status"], "check")
        self.w.link(self.pid, "lou2012", "wpaper1")
        self.assertEqual((self.status()["status"], self.status()["target"]), ("ok", "wpaper1"))
        self.w.link(self.pid, "lou2012", "")
        self.assertEqual(self.status()["status"], "check")

    def test_card_without_pdf(self):
        self.add_paper("lou1", title_en=self.TITLE, doi="10.1093/rfs/hhs103", year=2012, pdf=False)
        self.assertEqual(self.status()["status"], "nopdf")

    def test_ssrn_number(self):
        entry = bibtex.parse("@misc{y,title={T},howpublished={SSRN 7248259},year={2026}}")[0]
        self.assertEqual(bibmatch._ids(entry)[0], {"10.2139/ssrn.7248259"})


class CompileTest(WritingCase):
    def test_errors_point_to_the_draft(self):
        got = self.w._collect(self.pid, "draft/work.tex")
        log = "! Undefined control sequence.\nl.5 Two\\foo\n           .\nLaTeX Warning: Citation `casado2013' on page 1 undefined on input line 3.\n"
        wide = "warning: work.tex:3: Overfull \\hbox (12.5pt too wide) in paragraph\n"

        def where(output):
            return [(r["level"], r["path"], r["line"]) for r in compiler.issues(output, log, got)]
        self.assertEqual(where(wide), [("warning", "draft/work.tex", 3), ("info", "draft/work.tex", 3)])
        # 中途停下的那一遍还没读到参考文献，不报“参考文献里没有”
        self.assertEqual(where("error: work.tex:5: Undefined control sequence\nerror: the XeTeX engine had an unrecoverable error\n" + wide),
                         [("error", "draft/work.tex", 5), ("info", "draft/work.tex", 3)])

    def test_only_missing_files_are_worth_a_second_run(self):
        for text, runs in (("error: work.tex:5: Undefined control sequence", 1), ("error: article.cls:113: ! LaTeX Error: File `size10.clo' not found.", 2),
                           ("error: work.tex:5: Font T1/x=y not loadable: Metric (TFM) file not found", 2), ("error: something else", 2)):
            done = mock.Mock(returncode=1, stdout=("note: using only cached resource files\n" + text).encode())
            with mock.patch.object(compiler, "tectonic", lambda: "tectonic"), mock.patch.object(compiler.subprocess, "run", return_value=done) as run:
                compiler._run(Path("."), "work.tex", Path("."))
            self.assertEqual(run.call_count, runs, text)

    def test_failed_build_keeps_last_pdf(self):
        def fake(folder, main, out):
            self.assertTrue((folder / "refs.bib").is_file())
            (out / "work.pdf").write_bytes(b"%PDF-good")
            return 0, ""
        with mock.patch.object(compiler, "tectonic", lambda: "tectonic"), mock.patch.object(compiler, "pdf_pages", lambda p: [{"links": []}]):
            with mock.patch.object(compiler, "_run", fake):
                first = self.w.compile(self.pid, "draft/work.tex")
            with mock.patch.object(compiler, "_run", lambda *a: (1, "error: work.tex:2: bad")):
                second = self.w.compile(self.pid, "draft/work.tex")
        self.assertTrue(first["ok"])
        self.assertFalse(second["ok"])
        self.assertEqual(second["pdf"], first["pdf"])
        self.assertEqual(self.w.builder(self.pid, "draft/work.tex").pdf.read_bytes(), b"%PDF-good")
        self.assertFalse(list(self.paper.rglob("*.log")))


class PlaceTest(unittest.TestCase):
    """PDF 上的框 → 源码的行。"""
    SAVED = {"root": "", "files": {"main.tex": {"path": "paper/main.tex", "text": "\\title{Buyers Going Away}\n\\begin{document}\nTrading volume drops when buyers leave.\n\n\\includegraphics{fig1.pdf}\n$x=y$\n"}}}

    def spot(self, hits, words, around=None):
        root = str(Path("/build/src").resolve())
        name = lambda line: (f"{root}/main.tex", line)  # noqa: E731
        return compiler._spot({**self.SAVED, "root": root}, {name(k): v for k, v in hits.items()}, around and name(around), words)

    def test_records_inside_the_box(self):
        with tempfile.TemporaryDirectory() as folder:
            places = Path(folder) / "places.gz"
            # 1 单位 = 1/65536 pt；页面有 72.27pt 的边距
            places.write_bytes(gzip.compress(b"SyncTeX Version:1\nInput:1:/b/main.tex\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n{1\n"
                                             b"(1,3:6553600,6553600:13107200,655360,0\nx1,3:7864320,6553600\n)\n(1,9:6553600,32768000:13107200,655360,0\nx1,9:7864320,32768000\n)\n}1\nPostamble:\n"))
            found, _ = synctex.lines_in(places, 1, (90, 85, 320, 105))
            self.assertEqual({k for k in found}, {("/b/main.tex", 3)})
            self.assertFalse(synctex.lines_in(places, 2, (0, 0, 600, 800))[0])

    def test_text_agrees_with_the_line(self):
        self.assertEqual(self.spot({3: 9}, "Trading volume drops when buyers"), ("main.tex", 3, 3))

    def test_title_set_elsewhere_is_found_by_its_words(self):
        self.assertEqual(self.spot({2: 5}, "Buyers Going Away"), ("main.tex", 1, 1))

    def test_figure_uses_the_box_around_it(self):
        self.assertEqual(self.spot({}, "", around=5), ("main.tex", 5, 5))

    def test_nothing_there(self):
        self.assertIsNone(self.spot({}, "Casado holidays effect"))
        self.assertIsNone(self.spot({4: 3}, ""))  # 空行


class AssistantTest(WritingCase):
    def ask(self, messages, found=None, **body):
        return assistant.prompt(self.w, self.pid, {"doc": "draft/work.tex", "path": "draft/work.tex", "source": "unsaved words", **body}, messages, found)

    def test_uses_the_text_in_the_editor(self):
        got = self.ask([{"role": "user", "content": "shorter"}], refs=[{"path": "draft/work.tex", "line": 3, "quote": "this part", "words": "seen words"}])
        self.assertIn("unsaved words", got)
        self.assertNotIn(self.work.read_text(encoding="utf-8").strip(), got)
        self.assertIn("table", got)          # \\input 进来的文件也给
        self.assertIn("casado2013", got)
        self.assertIn("this part", got)
        self.assertIn("seen words", got)
        self.assertTrue(got.endswith("shorter"))

    def test_screenshot_without_place_must_be_located_first(self):
        self.assertIn("没有标出位置", self.ask([{"role": "user", "content": "fix", "images": ["a"]}], images=["data"]))
        past = [{"role": "user", "content": "fix", "images": ["a"]}, {"role": "assistant", "content": "ok"}, {"role": "user", "content": "next"}]
        self.assertIn("这次没有附图", self.ask(past))

    def test_no_library_passage(self):
        self.assertIn("没有找到相关段落", self.ask([{"role": "user", "content": "q"}], found={"sources": []}))

    def test_draft_gets_no_web_or_file_tools(self):
        with mock.patch.object(chat.netcheck, "problem", lambda cfg: None), mock.patch.object(chat.engines, "claude_path", lambda c: "claude"), \
                mock.patch.object(chat, "_stream_once", return_value=iter(["hi"])) as claude, mock.patch.object(chat.engines, "run", return_value="hi") as other:
            for engine in ("claude", "codex"):
                self.assertEqual(list(chat.stream({"engine": engine, engine: {"command": engine}}, "p", self.root, threading.Event(), private=True)), ["hi"])
        args = claude.call_args[0][0]
        self.assertEqual(args[args.index("--tools") + 1], "")
        self.assertNotIn("--allowedTools", args)
        for tool in ("WebSearch", "WebFetch", "Read"):
            self.assertIn(tool, args[args.index("--disallowedTools") + 1].split(","))
        self.assertTrue(other.call_args[0][0]["codex"]["lean"])


class RelayTest(WritingCase):
    def test_other_computer(self):
        relay, folder = Relay(), Folder([str(self.paper)])
        with self.assertRaises(ValueError):
            relay.call("pc", "scan", root=str(self.paper))
        relay.poll("pc", [str(self.paper)], hold=0.01)

        def work():
            for _ in range(2):
                job = relay.poll("pc", [str(self.paper)], hold=5)
                try:
                    relay.reply("pc", {"id": job["id"], "result": folder.run(job["op"], job["args"])})
                except ValueError as e:
                    relay.reply("pc", {"id": job["id"], "error": str(e)})
        thread = threading.Thread(target=work)
        thread.start()
        got = relay.call("pc", "read", root=str(self.paper), paths=["draft/work.tex"])
        self.assertEqual(digest(base64.b64decode(got["data"])), got["sha"])
        with self.assertRaises(ValueError):
            relay.call("pc", "scan", root=str(self.root))
        thread.join()

    def test_abandoned_write_is_not_run_later(self):
        relay = Relay()
        relay.poll("pc", [], hold=0.01)
        with mock.patch("yomiori.writing.relay.TIMEOUT", 0.05), self.assertRaises(ValueError):
            relay.call("pc", "write", root="x", path="a.tex", data="", expect="")
        self.assertEqual(relay.poll("pc", [], hold=0.05), {})


if __name__ == "__main__":
    unittest.main()
