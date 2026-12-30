/* 写论文 · 页面：选论文和文件、打开、保存、盯着文件有没有在别处改过。 */
(function (PR) {
  "use strict";
  const W = PR.write, t = PR.t, esc = PR.esc, $ = PR.$;
  const LAST = "yomiori-write-last", api = (name, q) => PR.api("/api/writing/" + name + "?" + new URLSearchParams(q));
  let clean = 0, files = [], opening = 0, opened = 0, saving = null, outside = "", offline = "";
  W.path = ""; W.sha = ""; W.readonly = false; W.doc = null; W.project = null; W.sources = [];

  W.dirty = () => !!W.path && !W.readonly && !W.cm.isClean(clean);
  const draftKey = () => "yomiori-write-draft:" + W.project.id + ":" + W.path;
  const keepDraft = PR.debounce(() => { if (W.dirty()) PR.ls.set(draftKey(), { text: W.cm.getValue(), base: W.sha, at: PR.nowIso() }); else if (W.path) PR.ls.del(draftKey()); }, 600);

  function status() {
    const dirty = W.dirty();
    $("#saveState").textContent = saving ? t("正在保存…") : offline ? offline : W.readonly ? t("只能看") : dirty ? t("有没保存的改动") : W.path ? t("已保存") : "";
    $("#saveState").className = offline || outside ? "bad" : dirty ? "dirty" : "";
    $("#saveBtn").disabled = !dirty || !!saving;
    document.title = (dirty ? "● " : "") + (W.path ? W.path.split("/").pop() + " · " : "") + t("写论文") + " · Yomiori";
    const bar = $("#changed");
    bar.hidden = !outside;
    if (outside) bar.innerHTML = "<span>" + t("这个文件刚在别处改过，你这边还有没保存的改动。") + '</span><button class="btn sm line">' + t("看两边的差别") + "</button>";
  }
  function saved(sha) { W.sha = sha; clean = W.cm.changeGeneration(true); outside = ""; PR.ls.del(draftKey()); status(); W.preview.stale(); }

  W.showPane = function (name) {
    PR.$$(".wr-tabs [data-pane]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.pane === name)));
    PR.$$(".wr-pane").forEach((p) => { p.hidden = p.id !== "pane-" + name; });
    if (name === "history" && W.path) W.loadHistory();
    if (name === "ai") W.ai.show();
  };

  /* 这篇用到的文件，再加上脚本生成的那些 */
  W.fileList = () => [...new Set([...(files.includes(W.path) ? [] : [W.path]), ...files, ...Object.keys((W.project && W.project.locked) || {})])];
  W.drawFiles = function (list) {
    if (list) files = list;
    const names = W.fileList();
    $("#files").innerHTML = names.map((p) => '<button data-path="' + esc(p) + '" title="' + esc(p) + '"' + (p === W.path ? ' aria-current="true"' : "") + ">" + esc(p.split("/").pop()) + "</button>").join("");
  };

  /* 换文件前：有没保存的改动先问 */
  async function leave() {
    if (!W.dirty()) return true;
    const pick = await PR.confirm({ title: t("{name} 还有没保存的改动", { name: W.path.split("/").pop() }), body: t("不保存的话，下次打开这个文件时还能接着改。"), ok: t("保存"), alt: t("先不保存") });
    if (pick === "alt") { keepDraft.flush(); return true; }
    return pick ? W.save() : false;
  }

  W.openFile = async function (path, line) {
    if (path === W.path) { if (line) W.goTo(line); return true; }
    if (W.path && !await leave()) return false;
    const turn = ++opening, project = W.project;
    let got;
    try { got = await api("file", { project: project.id, path }); } catch (e) { PR.toast(esc(e.message), null, 8000); return false; }
    if (turn !== opening || project !== W.project) return false;
    opened = turn; W.path = path; W.sha = got.sha; W.readonly = got.readonly; outside = "";
    const doc = window.CodeMirror.Doc(got.text, "stex");
    W.cm.swapDoc(doc);
    W.cm.setOption("readOnly", got.readonly);
    clean = W.cm.changeGeneration(true);
    $("#locked").hidden = !got.note; $("#locked").textContent = got.note;
    PR.ls.set(LAST, { project: project.id, doc: W.doc.path, path });
    W.drawFiles(); status(); W.preview.issues(); W.preview.stale();
    if (!$("#pane-history").hidden) W.loadHistory();
    if (line) W.goTo(line); else W.cm.focus();
    const draft = PR.ls.get(draftKey(), null);
    if (draft && !got.readonly && draft.text !== got.text) {
      const pick = await PR.confirm({ title: t("上次有没保存的改动"), body: t("{when}在这个文件里改过，没有保存。要接着改吗？", { when: PR.relTime(draft.at) }), ok: t("接着改"), alt: t("丢掉") });
      if (pick === true) {
        W.sha = draft.base; W.replaceText(draft.text); status();  // 底子还按当时那份算：文件变过的话，保存时会提示
      } else if (pick === "alt") PR.ls.del(draftKey());
    } else PR.ls.del(draftKey());
    return true;
  };

  W.save = function () {
    if (!W.dirty()) return Promise.resolve(true);
    return saving = saving || (async () => {
      const project = W.project.id, path = W.path;
      let text = W.cm.getValue(), base = W.sha, generation = W.cm.changeGeneration(true);
      status();
      try {
        for (;;) {
          const r = await PR.api("/api/writing/save", { method: "POST", body: { project, path, text, base } });
          offline = "";
          if (path !== W.path || project !== W.project.id) return true;
          if (!r.conflict) {
            W.sha = r.sha; clean = generation; outside = "";
            keepDraft.flush(); W.preview.stale(); W.compiler && W.compile(true);
            if (!$("#pane-history").hidden) W.loadHistory();
            return true;
          }
          const pick = await W.askConflict(r);
          if (pick === "mine") { base = r.sha; continue; }  // 以刚看到的那份为底再存；又变了会再问
          if (pick === "merge") { W.replaceText(r.merged); W.sha = r.sha; outside = ""; keepDraft.flush(); PR.toast(t("两边的改动都在编辑器里了，看过没问题再按保存"), null, 8000); }
          else if (pick === "theirs") { W.replaceText(r.text); saved(r.sha); }
          else outside = r.sha;
          return false;
        }
      } catch (e) { PR.toast(t("没有保存：{error}", { error: esc(e.message) }), null, 8000); return false; }
      finally { saving = null; status(); }
    })();
  };

  /* 每几秒看一眼文件：没改动就直接换成新的，有改动就提示 */
  async function watch() {
    if (document.hidden || saving || W.compiling || document.querySelector("dialog[open]")) return;
    if (!W.path) {  // 打开时电脑没连上：连回来就补上
      if (!W.doc || opened === opening) return;
      const { project, doc } = W, turn = opening;
      try { await api("stat", { project: project.id, path: doc.path }); } catch (e) { return; }
      if (turn === opening && doc === W.doc && !W.path && await W.openFile(doc.path)) { await W.preview.load(); W.loadRefs(); W.autoCompile(); }
      return;
    }
    if (W.refsMissing()) W.loadRefs();
    const { path, project, sha } = W;
    try {
      const now = (await api("stat", { project: project.id, path })).files[path];
      if (path !== W.path || sha !== W.sha || saving) return;
      offline = now ? "" : t("文件不在了，可能被移走或改名");
      if (now && now.sha !== sha) {
        if (W.dirty()) outside = now.sha;
        else {
          const got = await api("file", { project: project.id, path });
          if (path === W.path && sha === W.sha && !W.dirty() && !saving) { W.replaceText(got.text); saved(got.sha); PR.toast(t("文件在别处改过，已换成最新的")); W.loadRefs(); }
        }
      } else if (now) outside = "";
    } catch (e) { offline = t("连不上底稿所在的文件夹"); }
    status();
  }

  async function openDoc(project, doc, path) {
    if (W.path && !await leave()) { pickDoc(); return; }
    if (W.project !== project) W.ai.reset();
    W.path = ""; W.sha = ""; W.project = project; W.doc = doc; files = [doc.path];
    pickDoc(); W.clearRefs();
    if (!await W.openFile(path || doc.path) && path) await W.openFile(doc.path);
    await W.preview.load();
    W.loadRefs(); W.autoCompile();
  }
  function pickDoc() {
    $("#docPick").innerHTML = W.projects.map((p) => '<optgroup label="' + esc(p.name) + '">' + p.docs.map((d) => '<option value="' + esc(JSON.stringify([p.id, d.path, ""])) + '"' + (W.project === p && W.doc === d ? " selected" : "") + ">" + esc(d.name) + "</option>").join("") + "</optgroup>").join("");
  }
  $("#docPick").onchange = (e) => { const [id, doc, path] = JSON.parse(e.target.value), p = W.projects.find((x) => x.id === id); openDoc(p, p.docs.find((d) => d.path === doc), path); };

  W.start = async function (want) {
    const state = await PR.api("/api/writing/state");
    PR.token = state.token; W.projects = state.projects; W.sources = state.sources; W.compiler = state.compiler;
    const last = PR.ls.get(LAST, {}), p = W.projects.find((x) => x.id === (want || last.project)) || W.projects[0];
    $("#wr").hidden = !p; $("#empty").hidden = !!p; $("#docPick").hidden = !p;
    for (const id of ["#saveBtn", "#compileBtn"]) $(id).hidden = !p;
    if (!p) {
      W.project = null; W.path = ""; status();
      $("#empty").innerHTML = "<h2>" + t("在这里改论文的 LaTeX") + "</h2><p>" + t("底稿还在你自己的文件夹里，这里直接改那一份。引用能点开库里的 PDF，编译报错会指到那一行。") + '</p><button class="btn accent">' + t("接入论文文件夹") + "</button>";
      $("#empty button").onclick = () => W.editProject(null);
      return;
    }
    if (!W.cm) { W.setupEditor($("#code")); W.ai.setup(W.cm); W.cm.on("change", () => { status(); keepDraft(); W.ai.changed(); }); }
    const doc = p.docs.find((d) => d.path === last.doc) || p.docs[0];
    await openDoc(p, doc, p.id === last.project && doc.path === last.doc ? last.path : "");
  };

  $("#files").addEventListener("click", (e) => { const b = e.target.closest("[data-path]"); if (b) W.openFile(b.dataset.path); });
  PR.$$(".wr-tabs [data-pane]").forEach((b) => { b.onclick = () => W.showPane(b.dataset.pane); });
  $("#saveBtn").onclick = () => W.save();
  $("#compileBtn").onclick = () => W.compile(false);
  $("#changed").addEventListener("click", (e) => { if (e.target.closest("button")) W.save(); });
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || document.querySelector("dialog[open]")) return;
    if (e.key.toLowerCase() === "s") { e.preventDefault(); W.save(); }
    else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); W.compile(false); }
  }, true);

  /* 左右宽度 */
  const wr = $("#wr"), setSplit = (v) => { const p = Math.max(25, Math.min(75, v)); wr.style.setProperty("--left", p + "%"); PR.ls.set("yomiori-write-split", p); };
  setSplit(PR.ls.get("yomiori-write-split", 52));
  $("#split").addEventListener("pointerdown", (e) => {
    e.preventDefault(); e.target.setPointerCapture(e.pointerId);
    const move = (m) => { const r = wr.getBoundingClientRect(); setSplit((m.clientX - r.left) / r.width * 100); };
    e.target.addEventListener("pointermove", move);
    e.target.addEventListener("pointerup", () => { e.target.removeEventListener("pointermove", move); W.cm.refresh(); }, { once: true });
  });
  $("#split").addEventListener("keydown", (e) => { const d = { ArrowLeft: -2, ArrowRight: 2 }[e.key]; if (d) { e.preventDefault(); setSplit(PR.ls.get("yomiori-write-split", 52) + d); W.cm.refresh(); } });

  /* 桌面版标签页关掉之前会来问；没保存就让它留着。草稿总归记着 */
  const flushPrefs = PR.flushPrefs;
  PR.flushPrefs = () => { if (W.path) keepDraft.flush(); return flushPrefs(); };
  PR.flushProgress = async () => !W.dirty();
  window.addEventListener("pagehide", () => { if (W.path) keepDraft.flush(); });
  if (window.parent === window) window.addEventListener("beforeunload", (e) => { if (W.dirty()) e.preventDefault(); });
  document.addEventListener("visibilitychange", watch);
  setInterval(watch, 4000);
  setInterval(() => { if (!document.hidden && W.path) W.autoCompile(); }, 15000);  // 表格、图被脚本重新生成了，PDF 也跟着更新
  W.start().catch((e) => PR.toast(esc(e.message), null, 10000));
})(window.PR);
