/* 写论文 · 编译结果：PDF 页面（里面的引用能点）和问题列表。 */
(function (PR) {
  "use strict";
  const W = PR.write, t = PR.t, esc = PR.esc, $ = PR.$;
  let build = {}, zoom = PR.ls.get("yomiori-write-zoom", 1);
  const query = (extra) => new URLSearchParams({ project: W.project.id, path: W.doc.path, ...extra });

  function draw() {
    const host = $("#pages"), top = host.scrollTop, ready = !!build.pdf;
    $("#pdfLink").hidden = $("#snipBtn").hidden = !ready;
    if (ready) $("#pdfLink").href = "/api/writing/pdf?" + query({ v: build.pdf });
    if (!ready) { host.innerHTML = '<p class="wr-hint">' + (W.compiler ? t("还没编译过。按“编译”生成 PDF。") : t("Yomiori 所在的电脑上没有找到 tectonic，装好后才能编译")) + "</p>"; return; }
    const width = [800, 1200, 1600, 2000, 2400].find((w) => w >= host.clientWidth * zoom * devicePixelRatio) || 2400;
    host.innerHTML = build.pages.map((p, i) => '<div class="wr-page" data-n="' + (i + 1) + '" style="width:' + zoom * 100 + "%;aspect-ratio:" + p.w + "/" + p.h + '"><img loading="lazy" alt="' + t("第 {n} 页", { n: i + 1 }) + '" src="/api/writing/page?' + esc(query({ n: i + 1, w: width, v: build.pdf }).toString()) + '"></div>').join("");
    host.scrollTop = top;
    W.preview.links();
  }

  function stale() {
    const old = build.pdf && W.sha && build.sources && build.sources[W.path] && build.sources[W.path] !== W.sha;
    $("#pdfNote").textContent = !build.pdf ? "" : (build.ok ? t("{when}编译，{n} 页", { when: PR.relTime(build.pdf_at), n: build.pages.length }) : t("这次没编译成功，显示的是{when}的 PDF", { when: PR.relTime(build.pdf_at) })) + (old ? t("；之后底稿改过") : "");
  }

  function issues() {
    const list = build.issues || [], bad = list.filter((i) => i.level !== "info").length;
    const n = $("#issueCount"); n.hidden = !bad; n.textContent = bad; n.classList.toggle("error", list.some((i) => i.level === "error"));
    const NAMES = { error: t("错误"), warning: t("提醒"), info: t("排版") };
    $("#pane-issues").innerHTML = !build.at ? '<p class="wr-hint">' + t("还没编译过。按“编译”生成 PDF。") + "</p>" :
      (list.length ? '<ul class="wr-issues">' + list.map((i) => '<li class="' + i.level + '"><button data-path="' + esc(i.path) + '" data-line="' + i.line + '"' + (i.path ? "" : " disabled") + '><span class="pill">' + NAMES[i.level] + "</span><span>" + esc(i.text) + '</span><span class="hint">' + (i.path ? esc(i.path) + (i.line ? " · " + t("第 {n} 行", { n: i.line }) : "") : "") + "</span></button></li>").join("") + "</ul>" : '<p class="wr-hint">' + t("没有问题。") + "</p>") +
      '<details><summary>' + t("编译记录") + "</summary><pre>" + esc(build.log || "") + "</pre></details>";
    W.markIssues(list);
  }

  W.preview = {
    issues: () => W.markIssues(build.issues || []),
    stale,
    show(state) { build = state || {}; draw(); stale(); issues(); },
    async load() { this.show(await PR.api("/api/writing/build?" + query({})).catch(() => ({}))); },
    /* 引用有了核对结果后再画可点的框 */
    links() {
      if (!build.pdf) return;
      PR.$$("#pages .wr-page").forEach((el, i) => {
        el.querySelectorAll("a").forEach((a) => a.remove());
        for (const l of build.pages[i].links) {
          const a = PR.el("a", { href: l.url || "#", class: l.key ? "cite cite-" + W.refStatus(l.key) : "", title: l.key ? W.refHint(l.key) : null, target: l.url ? "_blank" : null, rel: l.url ? "noopener" : null, "data-key": l.key, "data-page": l.page });
          const [x, y, w, h] = l.box; a.style.cssText = "left:" + x * 100 + "%;top:" + y * 100 + "%;width:" + w * 100 + "%;height:" + h * 100 + "%";
          el.append(a);
        }
      });
    },
  };

  $("#pages").addEventListener("click", (e) => {
    const a = e.target.closest("a"); if (!a || a.target) return;
    e.preventDefault();
    if (a.dataset.key) W.openRef(a.dataset.key);
    else if (a.dataset.page) $('#pages [data-n="' + a.dataset.page + '"]').scrollIntoView({ block: "start" });
  });
  $("#pane-issues").addEventListener("click", (e) => { const b = e.target.closest("[data-path]"); if (b && b.dataset.path) W.openFile(b.dataset.path, +b.dataset.line); });
  const setZoom = (d) => { zoom = Math.max(.5, Math.min(2.5, Math.round((zoom + d) * 10) / 10)); PR.ls.set("yomiori-write-zoom", zoom); draw(); };
  $("#zoomOut").onclick = () => setZoom(-.1);
  $("#zoomIn").onclick = () => setZoom(.1);

  /* quiet：自动编译，不换右边的页、不跳光标、不弹提示；没编译成在“问题”上看得到 */
  let again = false, tried = "";
  W.compile = async function (quiet) {
    if (!W.doc) return;
    if (W.compiling) { if (quiet) again = true; else await W.save(); return; }
    const btn = $("#compileBtn"), project = W.project.id, path = W.doc.path;
    W.compiling = true; btn.disabled = true; btn.innerHTML = '<span class="spin"></span> ' + t("正在编译…");
    try {
      if (!quiet && W.dirty() && !await W.save()) return;
      again = false;
      const state = await PR.api("/api/writing/compile", { method: "POST", body: { project, path } });
      if (project !== W.project.id || path !== W.doc.path) return;
      W.preview.show(state);
      if (quiet) return void W.loadRefs();
      W.showPane(state.ok ? "pdf" : "issues");
      if (state.ok) PR.toast(t("编译好了，用了 {n} 秒", { n: state.seconds }));
      else { const first = state.issues.find((i) => i.level === "error" && i.path && i.line); if (first) await W.openFile(first.path, first.line); }
      W.loadRefs();
    } catch (e) { if (!quiet) PR.toast(esc(e.message), null, 8000); }
    finally {
      W.compiling = false; btn.disabled = false; btn.textContent = t("编译");
      if (again) { again = false; W.compile(true); }
    }
  };

  /* PDF 用到的文件有一个和编译时不一样，就在后台重新编译；同一份内容只自动试一次 */
  W.autoCompile = async function () {
    if (!W.compiler || !W.doc || W.compiling) return;
    const project = W.project.id, path = W.doc.path, sources = build.sources || {};
    const names = [...new Set([path, ...Object.keys(sources)])], q = new URLSearchParams({ project });
    names.forEach((name) => q.append("path", name));
    const now = await PR.api("/api/writing/stat?" + q).then((r) => r.files, () => null);
    if (!now || !now[path] || W.compiling || !W.doc || project !== W.project.id || path !== W.doc.path) return;
    const sha = (name) => now[name] ? now[name].sha : "", seen = JSON.stringify([project, path, names.map(sha)]);
    if (seen === tried || names.every((name) => sources[name] === sha(name))) return;
    tried = seen;
    return W.compile(true);
  };
})(window.PR);
