/* 写论文 · 问 AI：旁边聊，或者让它直接给改法。样子和阅读页的“问 AI”一样，对话按论文存。
   发出去的有：编辑器里的稿子、参考文献、引用的选段和截图；只发给选中的那个模型。 */
(function (PR) {
  "use strict";
  const W = PR.write, t = PR.t, esc = PR.esc, $ = PR.$;
  const panel = () => $("#chatpanel");
  const st = { loaded: null, threads: [], cur: null, models: [], model: "", def: "", chatOptions: {}, catalog: null, limits: null, refs: [], draft: "", listOpen: false, menuOpen: false, scopeOpen: false, scope: PR.ls.get("yomiori-write-scope", "paper") };
  const streams = new Map();
  let seq = 0;
  Object.defineProperty(st, "streaming", { get: () => streams.get(thread()) || null });
  PR.canChat = () => true;
  PR.imageUrl = (name) => "/api/writing/media?" + new URLSearchParams({ project: W.project.id, name });
  const images = PR.createChatImages(st, panel, render, focus);
  const thread = () => st.threads.find((x) => x.id === st.cur) || null;
  const modelOf = (id) => st.models.find((m) => m.id === id) || st.models[0] || { label: t("模型") };
  const usable = (id) => st.models.some((m) => m.id === id && m.ready !== false);
  function focus() { const input = $("#chatInput"); if (input) input.focus(); }

  const SCOPES = {
    paper: [t("只看这篇稿子"), t("不翻文献库")],
    cited: [t("也查引用的文献"), t("在这篇论文引用、库里又有的那些里找原文")],
    library: [t("也查整个文献库"), t("找能支持或反对这句话的文献")],
  };
  const scopeBody = () => st.scope === "library" ? {} : st.scope === "cited" ? { papers: W.citedPapers() } : null;

  /* 编辑器里选中的那段 */
  function selection() {
    const cm = W.cm, quote = cm && W.path ? cm.getSelection("\n") : "";
    return quote.trim() ? { path: W.path, line: cm.getCursor("from").line + 1, end: cm.getCursor("to").line + 1, quote } : null;
  }
  const refName = (r) => (r.path ? r.path.split("/").pop() : "") + " · " + (r.end > r.line ? t("第 {a}–{b} 行", { a: r.line, b: r.end }) : t("第 {n} 行", { n: r.line })) + " · " + r.quote.trim().replace(/\s+/g, " ").slice(0, 26) + (r.quote.trim().length > 26 ? "…" : "");
  function addRef(r) { if (r && !st.refs.some((x) => x.path === r.path && x.quote === r.quote)) st.refs.push(r); }

  async function load() {
    const project = W.project.id;
    if (st.loaded === project) return;
    const d = await PR.api("/api/writing/threads?" + new URLSearchParams({ project }));
    if (project !== W.project.id) return;
    st.threads = d.threads; st.models = d.models || []; st.def = d.default; st.limits = d.limits || null;
    if (!usable(st.model)) st.model = st.def;
    if (!st.catalog) st.catalog = (await PR.api("/api/engines").catch(() => ({}))).models || {};
    if (st.threads.length) use(st.threads[0].id);
    st.loaded = project;
  }
  function use(id) {
    st.cur = id; st.listOpen = false;
    const x = thread();
    if (x && usable(x.model)) st.model = x.model;
    st.chatOptions = { ...((x && x.chat_options) || {}) };
  }

  /* ---------- 画面 ---------- */
  function head() {
    const x = thread(), others = [...streams.keys()].filter((s) => s !== x).length;
    const rows = st.threads.map((y) => '<div class="ch-thread' + (y.id === st.cur ? " on" : "") + '" data-t="' + esc(y.id) + '"><div class="tt">' + esc(y.title) + '</div><div class="tm">' + (streams.has(y) ? '<span class="spin"></span> ' + t("回答中") + " · " : "") + t("{n} 问", { n: Math.round(y.messages.length / 2) }) + " · " + esc(PR.shortTime(y.updated)) + '</div><button class="tx" data-c="rename" title="' + t("改名") + '">' + PR.icon("edit", "sm") + '</button><button class="tx" data-c="del" title="' + t("删除") + '">' + PR.icon("trash", "sm") + "</button></div>").join("");
    return '<div class="ch-head"><button class="ch-title" data-c="list" title="' + t("全部对话") + '">' + PR.icon("menu", "sm") + "<span>" + esc(x ? x.title : t("新对话")) + "</span>" + (others ? '<span class="ch-run"><span class="spin"></span>' + others + "</span>" : "") + PR.icon("chevron", "sm") + '</button><span class="grow"></span><button class="btn icon" data-c="new" title="' + t("新对话") + '">' + PR.icon("plus", "sm") + "</button></div>" +
      (st.listOpen ? '<div class="ch-list">' + (rows || '<div class="hint" style="padding:10px 12px">' + t("还没有对话。") + "</div>") + "</div>" : "");
  }
  const editsOf = (m) => m.edits = m.edits && m.editsFor === m.content ? m.edits : (m.editsFor = m.content, W.splitEdits(m.content).map((p, i) => ({ ...p, applied: !!((m.edits || [])[i] || {}).applied })));
  const refLinks = (m) => (html) => {  // 回答里的 [1] 点开库里那段原文
    if (!m.sources || !m.sources.length) return html;
    const box = document.createElement("div"); box.innerHTML = html;
    const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), leaves = [];
    while (walk.nextNode()) if (!walk.currentNode.parentElement.closest("a, code, pre, .katex")) leaves.push(walk.currentNode);
    for (const leaf of leaves) if (/\[\d+\]/.test(leaf.data)) leaf.replaceWith(...leaf.data.split(/(\[\d+\])/).map((part) => {
      const n = /^\[(\d+)\]$/.exec(part), s = n && m.sources[n[1] - 1];
      return s ? PR.el("a", { href: sourceUrl(s), target: "_blank", rel: "noopener" }, part) : part;
    }));
    return box.innerHTML;
  };
  const sourceUrl = (s) => "/read/" + encodeURIComponent(s.paper) + (/^orig-\d+$/.test(s.anchor) ? "#" + s.anchor : "#b-" + encodeURIComponent(s.anchor));
  function body(m) {
    if (!m.content) return '<p class="thinking"><i></i><i></i><i></i></p>';
    const parts = editsOf(m), link = refLinks(m), ready = parts.filter((p) => p.old != null).length;
    return parts.map((p, i) => p.old != null ? W.editHtml(p, i) : p.writing ? '<p class="hint"><span class="spin"></span> ' + t("正在写改法…") + "</p>" : link(PR.mdBlocks(p.text, { cite: false, xref: false }))).join("") +
      (ready > 1 ? '<button class="btn sm line" data-c="all">' + t("能放的都放进去") + "</button>" : "");
  }
  function message(m, i) {
    if (m.role === "user") return '<div class="cm user"><div class="bubble">' + esc(m.content).replace(/\n/g, "<br>") + "</div>" + images.html(m.images || [], false) + (m.refs || []).filter((r) => r.quote).map((r, k) => '<button class="cm-ctx" data-c="go" data-m="' + i + '" data-i="' + k + '">' + PR.icon("link", "sm") + "<span>" + esc(refName(refOf(r))) + "</span></button>").join("") + "</div>";
    const live = st.streaming && st.streaming.msg === m, src = m.sources && m.sources.length;
    return '<div class="cm ai' + (m.error ? " err" : "") + '" data-m="' + i + '"><div class="who"><span class="av">' + PR.icon("sparkle", "sm") + "</span>" + esc(m.model || "AI") + (live ? ' <span class="spin"></span>' : "") + '</div><div class="body">' + (m.error ? esc(m.error) : body(m)) + "</div>" +
      (src ? '<details class="cm-sources"><summary>' + t("参考原文（{n} 段）", { n: src }) + "</summary><ol>" + m.sources.map((s) => '<li><a href="' + esc(sourceUrl(s)) + '" target="_blank" rel="noopener">' + esc(s.title) + "</a><br>" + esc(s.text) + "</li>").join("") + "</ol></details>" : "") +
      (!live && !m.error ? '<div class="acts"><button data-c="copy">' + PR.icon("copy", "sm") + t("复制") + "</button>" + (m.usage && m.usage.calls ? '<span class="cm-usage">' + PR.fmtTokens(m.usage.input + m.usage.output) + " token</span>" : "") + "</div>" : "") + "</div>";
  }
  /* 存下来的引用只有 anchor（文件:行）和开头一段 */
  function refOf(r) { const m = /^(.*):(\d+)$/.exec(r.anchor || ""); return r.path ? r : { path: m ? m[1] : "", line: m ? +m[2] : 0, end: 0, quote: r.quote }; }
  function empty() {
    const tips = st.refs.length || selection() ? [t("把这段改得更顺，意思不变"), t("把这段缩短三分之一"), t("检查这段的语法和用词"), t("这段的说法有没有依据？缺哪篇文献？")] : [t("通读一遍，指出最该改的五处"), t("摘要和结论说的是不是同一件事？"), t("检查全文的语法错误，逐处给出改法")];
    return '<div class="ch-empty">' + PR.logo("hero") + "<b>" + t("边写边问") + "</b><p>" + t("在左边选中一段，或在 PDF 上框一块，说要怎么改；也可以粘贴截图。改法先给你看，点了才放进稿子。") + '</p><div class="chips">' + tips.map((q) => '<button data-c="suggest">' + esc(q) + "</button>").join("") + "</div></div>";
  }
  function compose() {
    const m = modelOf(st.model), busy = !!st.streaming;
    const menu = st.menuOpen ? '<div class="ch-menu">' + st.models.map((x) => '<button data-c="model" data-id="' + esc(x.id) + '" class="' + (x.id === st.model ? "on" : "") + '"' + (x.ready === false ? " disabled" : "") + "><b>" + esc(x.label) + (x.id === st.model ? '<span class="ch-model-check">✓</span>' : "") + "</b><small>" + esc(x.ready === false ? x.hint : [x.source, x.id === st.def ? t("默认") : ""].filter(Boolean).join(" · ")) + "</small></button>").join("") + PR.chatEffort.section(st, m) + "</div>" : "";
    const scope = st.scopeOpen ? '<div class="ch-menu">' + Object.entries(SCOPES).map(([k, [name, hint]]) => '<button data-c="scope-pick" data-id="' + k + '" class="' + (k === st.scope ? "on" : "") + '"><b>' + name + "</b><small>" + hint + "</small></button>").join("") + "</div>" : "";
    const pick = selection(), has = pick && st.refs.some((r) => r.quote === pick.quote);
    return '<div class="ch-compose" data-drop-file="" data-drop-quote="">' + (st.refs.length ? '<div class="ch-chips">' + st.refs.map((r, i) => '<span class="chip-ctx">' + PR.icon("link", "sm") + "<span>" + esc(refName(r)) + '</span><button data-c="unref" data-i="' + i + '" title="' + t("不带这段") + '">×</button></span>').join("") + "</div>" : "") +
      images.html(st.images, true) + (st.imageError ? '<div class="ch-attach-status" role="alert">' + esc(st.imageError) + "</div>" : "") +
      '<textarea id="chatInput" rows="1" aria-label="' + t("提问，可粘贴图片") + '" placeholder="' + (st.refs.length ? t("要怎么改？也可以只是问") : t("输入问题，或粘贴截图…")) + '">' + esc(st.draft) + "</textarea>" +
      '<div class="ch-bar"><button class="ch-model" data-c="menu" title="' + t("换模型和思考强度") + '"' + (busy ? " disabled" : "") + ">" + esc(m.label) + PR.chatEffort.suffix(st, m) + PR.icon("chevron", "sm") + '</button><button class="ch-pill' + (st.scope === "paper" ? "" : " on") + '" data-c="scope"' + (busy ? " disabled" : "") + ">" + SCOPES[st.scope][0] + "</button>" +
      (pick && !has ? '<button class="ch-pill" data-c="add">' + t("引用选中的") + "</button>" : "") + menu + scope + '<span class="grow"></span>' +
      (busy ? '<button class="ch-send stop" data-c="stop" title="' + t("停止") + '">' + PR.icon("stop", "sm") + "</button>" : '<button class="ch-send" data-c="send" title="' + t("发送（Enter）；换行用 Shift+Enter") + '">' + PR.icon("arrowUp", "sm") + "</button>") +
      '</div></div><p class="wr-ai-note">' + t("提问时会把稿子发给 {model}，不会上网搜索。", { model: esc(m.label) }) + "</p>";
  }
  const shown = () => !$("#pane-ai").hidden;
  function render(keep) {
    if (!shown() || !W.project) return;
    const old = $("#chatList"), top = old ? old.scrollTop : 0, input = $("#chatInput"), active = document.activeElement === input, x = thread();
    if (input) st.draft = input.value;
    panel().innerHTML = '<div class="ch-main">' + head() + '<div class="ch-scroll" id="chatList">' + (st.loaded !== W.project.id ? '<p class="hint" style="padding:20px">' + t("加载中…") + "</p>" : x && x.messages.length ? x.messages.map(message).join("") : empty()) + "</div>" + compose() + "</div>";
    const list = $("#chatList"); list.scrollTop = keep === true ? top : list.scrollHeight;
    PR.autosize($("#chatInput")); if (active) focus();
  }
  const live = PR.throttle(() => {
    const node = st.streaming && $("#chatList .cm.ai:last-child .body"); if (!node) return;
    node.innerHTML = body(st.streaming.msg);
    const list = $("#chatList"); if (list.scrollHeight - list.scrollTop - list.clientHeight < 160) list.scrollTop = list.scrollHeight;
  }, 80);
  /* 稿子一改，各处改法能不能放也跟着变：只换那几张卡片 */
  const cards = PR.debounce(() => {
    const x = thread(); if (!shown() || !x) return;
    PR.$$("#chatList .wr-edit-card").forEach((card) => { const m = x.messages[card.closest("[data-m]").dataset.m], i = +card.dataset.edit; if (m) card.outerHTML = W.editHtml(editsOf(m)[i], i); });
  }, 250);

  /* ---------- 发送 ---------- */
  async function send(text) {
    text = (text || "").trim();
    if (st.streaming || st.imageLoading || st.loaded !== W.project.id) return;
    if (!text && !st.images.length) return;
    if (!text) text = t("看看截图里的这一处怎么改。");
    if (streams.size >= 4) { PR.toast(t("最多同时 {n} 个回答，等一个答完再问", { n: 4 })); return; }
    let x = thread();
    if (!x) { x = { id: "local-" + ++seq, local: true, title: text.slice(0, 22), messages: [] }; st.threads.unshift(x); st.cur = x.id; }
    const picked = st.refs.length ? null : selection(); if (picked) addRef(picked);
    const refs = st.refs, pics = st.images.map((i) => i.data), project = W.project.id, ctrl = new AbortController();
    const msg = { role: "assistant", content: "", model: modelOf(st.model).label };
    x.messages.push({ role: "user", content: text, refs, images: pics }, msg);
    Object.assign(x, { model: st.model, chat_options: { ...st.chatOptions }, updated: PR.nowIso() });
    streams.set(x, { ctrl, msg });
    st.refs = []; st.draft = ""; images.reset(); if ($("#chatInput")) $("#chatInput").value = "";
    st.listOpen = st.menuOpen = st.scopeOpen = false; render();
    try {
      const res = await fetch("/api/writing/chat", { method: "POST", signal: ctrl.signal, headers: { "Content-Type": "application/json", "X-Token": PR.token || "" },
        body: JSON.stringify({ project, doc: W.doc.path, path: W.path, source: W.cm.getValue("\n"), thread: x.local ? null : x.id, text, refs, images: pics, model: st.model, answer_style: "standard", chat_options: x.chat_options, library_scope: scopeBody() }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "HTTP " + res.status);
      const reader = res.body.getReader(), dec = new TextDecoder();
      for (let buf = "";;) {
        const { value, done } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        for (let i; (i = buf.indexOf("\n")) >= 0;) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.thread && ev.thread !== x.id) { if (st.cur === x.id) st.cur = ev.thread; x.id = ev.thread; delete x.local; }
          if (ev.sources) msg.sources = ev.sources;
          if (ev.model) msg.model = ev.model;
          if (ev.t) { msg.content += ev.t; if (thread() === x) live(); }
          if (ev.usage) msg.usage = ev.usage;
          if (ev.error) msg.error = ev.error;
        }
      }
    } catch (e) { if (e.name === "AbortError") msg.content += "\n\n" + t("（已停止）"); else msg.error = t("没能回答：{msg}", { msg: e.message }); }
    streams.delete(x);
    if (project !== W.project.id) return;
    if (msg.error && thread() === x) { st.refs = refs; st.images = pics.map((data) => ({ data })); if (!$("#chatInput")?.value) { st.draft = text; if ($("#chatInput")) $("#chatInput").value = text; } }
    if (thread() !== x && !ctrl.signal.aborted) PR.toast(t("「{title}」答好了", { title: esc(x.title) }), { label: t("查看"), fn: () => { use(x.id); W.showPane("ai"); } }, 6000);
    render(thread() !== x);
  }

  /* ---------- 事件 ---------- */
  panel().addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });  // 点按钮不丢编辑器里的选区
  panel().addEventListener("click", async (e) => {
    const b = e.target.closest("[data-c],[data-e]"), row = e.target.closest(".ch-thread[data-t]"), x = thread();
    if (!b) { if (row) { use(row.dataset.t); render(); } else if ((st.menuOpen || st.scopeOpen) && !e.target.closest(".ch-menu")) { st.menuOpen = st.scopeOpen = false; render(true); } return; }
    const card = b.closest(".cm[data-m]"), m = card && x && x.messages[card.dataset.m];
    if (b.dataset.e) { try { await W.editAction(b.dataset.e, editsOf(m)[b.dataset.i]); } catch (err) { PR.toast(esc(err.message)); } return cards(); }
    const c = b.dataset.c, y = row && st.threads.find((z) => z.id === row.dataset.t);
    if (c === "list") { st.listOpen = !st.listOpen; render(true); }
    else if (c === "new") { st.cur = null; st.listOpen = false; st.chatOptions = {}; render(); focus(); }
    else if (c === "menu") { st.menuOpen = !st.menuOpen; st.scopeOpen = false; render(true); }
    else if (c === "scope") { st.scopeOpen = !st.scopeOpen; st.menuOpen = false; render(true); }
    else if (c === "scope-pick") { st.scope = b.dataset.id; PR.ls.set("yomiori-write-scope", st.scope); st.scopeOpen = false; render(true); }
    else if (c === "model") { st.model = b.dataset.id; st.chatOptions = {}; st.menuOpen = false; render(true); }
    else if (c === "effort-level") { const now = modelOf(st.model); st.chatOptions.reasoning_effort = b.dataset.effort === PR.chatEffort.fallback(st, now) && !now.reasoning_effort ? "" : b.dataset.effort; render(true); }
    else if (c === "add") { addRef(selection()); render(true); focus(); }
    else if (c === "unref") { st.refs.splice(+b.dataset.i, 1); render(true); }
    else if (c === "unimage") { st.images.splice(+b.dataset.i, 1); render(true); }
    else if (c === "send") send($("#chatInput").value);
    else if (c === "stop") st.streaming && st.streaming.ctrl.abort();
    else if (c === "suggest") send(b.textContent);
    else if (c === "copy") navigator.clipboard.writeText(m.content).then(() => PR.toast(t("已复制")));
    else if (c === "go") { const r = refOf(x.messages[b.dataset.m].refs[b.dataset.i]); if (await W.openFile(r.path)) { const at = W.findText(W.cm.getValue("\n"), r.quote)[0]; if (at) W.selectText(...at); else W.goTo(r.line); } }
    else if (c === "all") { W.cm.operation(() => editsOf(m).forEach((p) => { if (p.old != null) W.editAction("apply", p); })); cards(); }
    else if ((c === "rename" || c === "del") && streams.has(y)) PR.toast(t("请先停止当前回答，再修改对话"));
    else if (c === "rename") {
      const title = await PR.promptText({ title: t("对话改名"), value: y.title, ok: t("改名"), at: row });
      if (title) { y.title = title; if (!y.local) await PR.api("/api/writing/thread", { method: "POST", body: { project: W.project.id, thread: y.id, title } }); render(true); }
    } else if (c === "del") {
      if (!await PR.confirm({ title: t("删除这个对话？"), body: t("「{title}」。已经放进稿子的改动不受影响。", { title: esc(y.title) }), ok: t("删除"), danger: true, at: row })) return;
      if (!y.local) await PR.api("/api/writing/thread", { method: "POST", body: { project: W.project.id, thread: y.id, remove: true } });
      st.threads = st.threads.filter((z) => z !== y); if (st.cur === y.id) st.cur = null; render(true);
    }
  });
  panel().addEventListener("keydown", (e) => { if (e.target.id === "chatInput" && e.key === "Enter" && !e.shiftKey && !e.isComposing && !e.ctrlKey && !e.metaKey) { e.preventDefault(); send(e.target.value); } });
  panel().addEventListener("input", (e) => { if (e.target.id === "chatInput") PR.autosize(e.target); });

  /* 选中稿子里的一段，旁边出现“问 AI” */
  const float = PR.el("button", { class: "wr-ask btn sm accent", type: "button", hidden: "" }, PR.icon("sparkle", "sm") + t("问 AI"));
  float.onmousedown = (e) => e.preventDefault();
  float.onclick = () => { float.hidden = true; W.ai.attach({ ref: selection() }); };
  const track = PR.debounce(() => {
    const cm = W.cm, r = selection();
    float.hidden = !r || !cm.hasFocus();
    if (!float.hidden) {
      const at = cm.cursorCoords(cm.getCursor("head"), "window"), box = $("#code").getBoundingClientRect(), y = at.bottom - box.top + 6;
      if (y < 0 || at.top > box.bottom) float.hidden = true;
      else float.style.cssText = "left:" + Math.max(4, Math.min(box.width - 90, at.left - box.left)) + "px;top:" + Math.min(box.height - 40, y) + "px";
    }
    if (shown() && document.activeElement !== $("#chatInput")) { cards(); const add = $('[data-c="add"]'); if (!!add !== !!(r && !st.refs.some((x) => x.quote === r.quote)) && !st.menuOpen && !st.scopeOpen) render(true); }
  }, 180);

  /* 在设置里加了模型、换了默认模型：不用刷新就能选到 */
  PR.on("settings-saved", async () => {
    if (!st.loaded) return;
    const d = await PR.api("/api/writing/threads?" + new URLSearchParams({ project: st.loaded })).catch(() => null);
    if (!d) return;
    st.models = d.models || []; st.def = d.default; st.limits = d.limits || null;
    if (!usable(st.model)) st.model = st.def;
    if (shown()) render(true);
  });

  W.ai = {
    selection,
    async show() { render(); try { await load(); } catch (e) { PR.toast(esc(e.message)); } render(); },
    async attach({ ref, image, words }) {
      W.showPane("ai"); await load().catch((e) => PR.toast(esc(e.message)));
      if (image) { st.images = st.images.concat({ data: image }).slice(-4); if (ref) ref.words = words; }
      addRef(ref); render(true); focus();
    },
    changed: cards,
    reset() { st.loaded = null; st.threads = []; st.cur = null; st.refs = []; st.draft = ""; images.reset(); const i = $("#chatInput"); if (i) i.value = ""; for (const s of streams.values()) s.ctrl.abort(); if (shown()) setTimeout(() => W.ai.show()); },
    setup(cm) { $("#code").append(float); cm.on("cursorActivity", track); cm.on("blur", () => setTimeout(track, 100)); cm.on("scroll", () => { float.hidden = true; }); },
  };
})(window.PR);
