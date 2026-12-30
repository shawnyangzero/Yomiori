/* 写论文 · AI 的改法：从回答里取出对照块，在稿子里找到原文，标出改了哪些字，点了才换进编辑器。 */
(function (PR) {
  "use strict";
  const W = PR.write, t = PR.t, esc = PR.esc;
  const BLOCK = /^<{7} ?(.*)\n([\s\S]*?)\n?={7}\n([\s\S]*?)\n?>{7}.*$/gm;

  /* 回答 → [{text} | {path, old, now}]；还没写完的块先不露出来 */
  W.splitEdits = function (content) {
    const out = [], src = content.replace(/\r/g, "").replace(/^```\w*\n(?=<{7})/gm, "").replace(/^(>{7}.*)\n```$/gm, "$1");
    let at = 0;
    for (const m of src.matchAll(BLOCK)) {
      out.push({ text: src.slice(at, m.index) }, { path: m[1].trim(), old: m[2], now: m[3] });
      at = m.index + m[0].length;
    }
    const rest = src.slice(at), open = rest.search(/^<{7}/m);
    out.push({ text: open < 0 ? rest : rest.slice(0, open) });
    if (open >= 0) out.push({ writing: true });
    return out;
  };

  /* 原文在稿子里的位置：先一字不差地找，找不到再不计较空格和换行 */
  W.findText = function (text, old) {
    const out = [];
    if (!old.trim()) return out;
    for (let i = text.indexOf(old); i >= 0; i = text.indexOf(old, i + old.length)) out.push([i, i + old.length]);
    if (out.length) return out;
    const loose = new RegExp(old.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "g");
    for (const m of text.matchAll(loose)) out.push([m.index, m.index + m[0].length]);
    return out;
  };

  /* 按词标出删去和加上的 */
  W.wordDiff = function (a, b) {
    const cut = (s) => s.match(/\s+|\\?[\p{L}\p{N}]+|[^\s]/gu) || [];
    const x = cut(a), y = cut(b);
    let i = 0, j = 0;
    while (i < x.length && i < y.length && x[i] === y[i]) i++;
    while (j < Math.min(x.length, y.length) - i && x[x.length - 1 - j] === y[y.length - 1 - j]) j++;
    const p = x.slice(i, x.length - j), q = y.slice(i, y.length - j), out = [["same", x.slice(0, i).join("")]];
    const add = (kind, s) => { const last = out[out.length - 1]; if (last[0] === kind) last[1] += s; else out.push([kind, s]); };
    if (p.length * q.length > 4e6) { add("del", p.join("")); add("add", q.join("")); }
    else {
      const w = q.length + 1, len = new Uint16Array((p.length + 1) * w);
      for (let r = p.length - 1; r >= 0; r--) for (let c = q.length - 1; c >= 0; c--) len[r * w + c] = p[r] === q[c] ? len[(r + 1) * w + c + 1] + 1 : Math.max(len[(r + 1) * w + c], len[r * w + c + 1]);
      for (let r = 0, c = 0; r < p.length || c < q.length;) {
        if (r < p.length && c < q.length && p[r] === q[c]) { add("same", p[r]); r++; c++; }
        else if (r < p.length && (c >= q.length || len[(r + 1) * w + c] >= len[r * w + c + 1])) add("del", p[r++]);
        else add("add", q[c++]);
      }
    }
    add("same", x.slice(x.length - j).join(""));
    return out.map(([kind, s]) => s && (kind === "same" ? esc(s) : "<" + (kind === "del" ? "del" : "ins") + ">" + esc(s) + "</" + (kind === "del" ? "del" : "ins") + ">")).join("");
  };

  const fileOf = (edit) => W.fileList().find((p) => p === edit.path) || W.fileList().find((p) => p.split("/").pop() === edit.path.split("/").pop()) || (edit.path ? "" : W.path);

  /* 现在能不能放进去 */
  function look(edit) {
    const path = fileOf(edit);
    if (!path) return { state: "nofile" };
    if (path !== W.path) return { state: "other", path };
    const text = W.cm.getValue("\n"), at = W.findText(text, edit.old), done = edit.now.trim() ? W.findText(text, edit.now) : [];
    // 只加字的改法：换好以后原文还能在新文字里找到，不能再放一遍
    const inside = done.length && at.every(([a, b]) => done.some(([c, d]) => a >= c && b <= d));
    if (edit.applied && inside || !at.length && done.length) return { state: "done", path, at: done };
    if (at.length > 1) {
      const from = W.cm.indexFromPos(W.cm.getCursor("from")), to = W.cm.indexFromPos(W.cm.getCursor("to")), near = at.filter(([a, b]) => from !== to && a < to && b > from);
      if (near.length === 1) return { state: "ready", path, at: near };
      return { state: "many", path, at };
    }
    return { state: at.length ? "ready" : W.cm.somethingSelected() ? "picked" : "lost", path, at };
  }

  W.editHtml = function (edit, i) {
    const s = W.readonly && fileOf(edit) === W.path ? { state: "locked", path: W.path } : look(edit), b = (act, label, cls) => '<button class="btn sm ' + (cls || "line") + '" data-e="' + act + '" data-i="' + i + '">' + label + "</button>";
    const note = { done: t("已放进编辑器，按 Ctrl+Z 可以退回"), many: t("这句在稿子里有 {n} 处一样的：在左边选中要改的那一处", { n: (s.at || []).length }), lost: t("稿子里找不到这段原文，可能已经改过：在左边选中要换掉的地方"), picked: t("稿子里找不到这段原文，可以换掉你在左边选中的那段"), nofile: t("这篇论文里没有文件 {name}", { name: esc(edit.path) }), locked: t("文件不是 UTF-8 编码，只能看") }[s.state] || "";
    const acts = { ready: b("apply", t("改进稿子"), "accent") + b("show", t("看位置")), done: b("show", t("看位置")), many: b("show", t("看位置")), other: b("open", t("打开 {name} 再改", { name: esc((s.path || "").split("/").pop()) }), "accent"), picked: b("replace", t("换掉选中的这段"), "accent") }[s.state] || "";
    return '<div class="wr-edit-card ' + s.state + '" data-edit="' + i + '"><div class="wr-edit-text">' + W.wordDiff(edit.old, edit.now) + '</div><div class="wr-edit-acts">' + acts + b("copy", t("复制新文"), " ") + (note ? '<span class="hint">' + note + "</span>" : "") + "</div></div>";
  };

  function select(from, to) {
    const cm = W.cm, a = cm.posFromIndex(from), b = cm.posFromIndex(to);
    cm.setSelection(a, b);
    cm.scrollIntoView({ from: a, to: b }, cm.getScrollInfo().clientHeight / 4);
  }
  W.selectText = select;

  W.editAction = async function (act, edit) {
    if (act === "copy") return navigator.clipboard.writeText(edit.now).then(() => PR.toast(t("已复制")));
    if (act === "open") return W.openFile(fileOf(edit));
    const cm = W.cm, s = look(edit);
    if (act === "show") {
      const n = edit.seen = s.at && s.at.length ? ((edit.seen ?? -1) + 1) % s.at.length : 0;
      if (s.at && s.at.length) select(...s.at[n]);
      return;
    }
    if (W.readonly) return;
    if (act === "replace" && s.state === "picked") { edit.applied = true; cm.replaceSelection(edit.now, "around"); }
    if (act === "apply" && s.state === "ready") {
      const [from, to] = s.at[0];
      edit.applied = true;
      cm.replaceRange(edit.now, cm.posFromIndex(from), cm.posFromIndex(to));
      select(from, from + edit.now.length);
    }
  };
})(window.PR);
