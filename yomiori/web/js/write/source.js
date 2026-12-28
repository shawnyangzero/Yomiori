/* 写论文 · 源码编辑：语法高亮、查找替换、撤销，引用的键能点。 */
(function (PR) {
  "use strict";
  const W = PR.write = PR.write || {};
  const CITE = /\\[A-Za-z]*cite[A-Za-z]*\*?\s*(?:\[[^\]]*\]\s*)*\{/, OPEN = new RegExp(CITE.source + "[^{}]*$");

  /* 一行里引用键的位置。引用可以跨行，所以要看前面几行有没有没写完的 \cite{ */
  W.keysIn = function (line, before, bib) {
    const out = [];
    if (bib) {
      const m = /^(\s*@[A-Za-z]+\s*[{(]\s*)([^\s,{}()]+)/.exec(line);
      if (m && !/^\s*@(string|comment|preamble)/i.test(line)) out.push({ from: m[1].length, to: m[0].length, key: m[2] });
      return out;
    }
    const code = line.replace(/(^|[^\\])%.*$/, (m, a) => a + " ".repeat(m.length - a.length));
    let at = 0, inside = OPEN.test(before || "");
    while (at < code.length) {
      if (!inside) {
        const m = CITE.exec(code.slice(at));
        if (!m) break;
        at += m.index + m[0].length;
      }
      const end = code.indexOf("}", at), stop = end < 0 ? code.length : end;
      for (const m of code.slice(at, stop).matchAll(/[^\s,]+/g)) out.push({ from: at + m.index, to: at + m.index + m[0].length, key: m[0] });
      if (end < 0) break;
      at = end + 1; inside = false;
    }
    return out;
  };

  function keysAt(doc, n) {
    const before = [];
    for (let i = Math.max(0, n - 4); i < n; i++) before.push(doc.getLine(i).replace(/(^|[^\\])%.*$/, "$1"));
    return W.keysIn(doc.getLine(n) || "", before.join("\n"), W.path.endsWith(".bib"));
  }

  const overlay = {
    token(stream) {
      if (!stream.citeKeys) stream.citeKeys = keysAt(stream.lineOracle.doc, stream.lineOracle.line);
      const next = stream.citeKeys.find((k) => k.to > stream.pos);
      if (!next) { stream.skipToEnd(); return null; }
      if (stream.pos < next.from) { stream.pos = next.from; return null; }
      stream.pos = next.to;
      return "citekey cite-" + W.refStatus(next.key);
    },
  };

  W.setupEditor = function (host) {
    const t = PR.t;
    const cm = W.cm = window.CodeMirror(host, {
      mode: "stex", lineNumbers: true, lineWrapping: true, matchBrackets: true, styleActiveLine: true, undoDepth: 2000,
      spellcheck: false, gutters: ["CodeMirror-linenumbers", "wr-marks"],
      extraKeys: {
        "Ctrl-F": "findPersistent", "Cmd-F": "findPersistent", "Ctrl-H": "replace", "Cmd-Alt-F": "replace", "F3": "findNext", "Shift-F3": "findPrev", "Alt-G": "jumpToLine",
        "Tab": (c) => c.somethingSelected() ? c.indentSelection("add") : c.replaceSelection("  "),
      },
      phrases: {
        "Search:": t("查找："), "(Use /re/ syntax for regexp search)": t("回车找下一个；用 /…/ 写正则"), "With:": t("换成："), "Replace?": t("替换这一处？"),
        "Yes": t("替换"), "No": t("跳过"), "All": t("全部替换"), "Stop": t("停止"), "Replace all:": t("全部替换："), "Replace:": t("替换："),
        "Replace with:": t("换成："), "Jump to line:": t("跳到第几行："), "(Use line:column or scroll% syntax)": "",
      },
    });
    cm.addOverlay(overlay);
    const keyAt = (e) => {
      const pos = cm.coordsChar({ left: e.clientX, top: e.clientY }, "window");
      return (keysAt(cm.getDoc(), pos.line).find((k) => pos.ch >= k.from && pos.ch <= k.to) || {}).key;
    };
    let down = null;
    host.addEventListener("mousedown", (e) => { down = e.button === 0 && e.target.closest(".cm-citekey") ? { x: e.clientX, y: e.clientY } : null; });
    host.addEventListener("click", (e) => {
      if (!down || !e.target.closest(".cm-citekey") || Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y) > 4 || e.detail > 1 || cm.somethingSelected()) return;
      const key = keyAt(e);
      if (key) W.openRef(key);
    });
    host.addEventListener("mouseover", (e) => {
      const span = e.target.closest(".cm-citekey");
      if (span && !span.title) { const key = keyAt(e); if (key) span.title = W.refHint(key); }
    });
    return cm;
  };

  /* 换成另一份文字，只动不一样的那一段：光标、滚动位置和撤销记录都留着 */
  W.replaceText = function (text) {
    const cm = W.cm, old = cm.getValue();
    if (old === text) return;
    let a = 0, b = 0;
    const max = Math.min(old.length, text.length);
    while (a < max && old[a] === text[a]) a++;
    while (b < max - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++;
    cm.operation(() => cm.replaceRange(text.slice(a, text.length - b), cm.posFromIndex(a), cm.posFromIndex(old.length - b)));
  };

  W.goTo = function (line) {
    const cm = W.cm, n = Math.max(0, Math.min(line - 1, cm.lineCount() - 1));
    cm.setCursor(n, 0);
    cm.scrollIntoView({ line: n, ch: 0 }, cm.getScrollInfo().clientHeight / 3);
    cm.focus();
    const mark = cm.addLineClass(n, "background", "wr-flash");
    setTimeout(() => cm.removeLineClass(mark, "background", "wr-flash"), 1600);
  };

  W.markIssues = function (issues) {
    W.cm.clearGutter("wr-marks");
    for (const i of issues) {
      if (i.path !== W.path || !i.line || i.level === "info" || i.line > W.cm.lineCount()) continue;
      W.cm.setGutterMarker(i.line - 1, "wr-marks", PR.el("span", { class: "wr-mark " + i.level, title: i.text }));
    }
  };
})(window.PR);
