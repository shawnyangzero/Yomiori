/* 写论文 · 论文文件夹：接入、修改、移出。 */
(function (PR) {
  "use strict";
  const W = PR.write, t = PR.t, esc = PR.esc;

  W.editProject = function (old) {
    const box = PR.el("dialog", { class: "confirm wr-dialog wide", "aria-label": t("论文文件夹") }, '<div class="cf-title">' + (old ? t("修改论文文件夹") : t("接入论文文件夹")) + "</div>" +
      '<label class="field"><span>' + t("文件夹在哪台电脑上") + '</span><select class="input" name="source">' + W.sources.map((s) => '<option value="' + esc(s.id) + '"' + (s.online ? "" : " disabled") + ">" + esc(s.name) + (s.online ? "" : t("（没连上）")) + "</option>").join("") + "</select></label>" +
      '<label class="field"><span>' + t("文件夹路径") + '</span><span class="wr-inline"><input class="input" name="root" spellcheck="false"><button class="btn line" data-scan>' + t("查找") + "</button></span></label>" +
      '<p class="hint" data-allow></p><div data-found></div><p class="wr-error" role="alert"></p><div class="cf-acts"><button class="btn sm" data-no>' + t("取消") + '</button><button class="btn sm accent" data-ok disabled>' + t("保存") + "</button></div>");
    const $ = (s) => box.querySelector(s), source = $('[name="source"]'), root = $('[name="root"]'), fail = (e) => { $(".wr-error").textContent = e ? e.message : ""; };
    const other = W.sources.find((s) => s.id && s.online);
    source.value = old ? old.source : other ? other.id : ""; root.value = old ? old.root : "";
    const allow = () => { const s = W.sources.find((x) => x.id === source.value); $("[data-allow]").textContent = s && s.allow.length ? t("只能选这里面的：{list}", { list: s.allow.join(" · ") }) : ""; };
    source.onchange = allow; allow();
    async function scan() {
      fail();
      try {
        const r = await PR.api("/api/writing/scan", { method: "POST", body: { source: source.value, root: root.value.trim() } });
        const mains = r.files.filter((f) => f.main).sort((a, b) => b.mtime - a.mtime);
        root.value = r.root;
        const doc = (p) => old && old.docs.find((d) => d.path === p), locked = (p) => old && old.locked && p in old.locked;
        $("[data-found]").innerHTML = '<label class="field"><span>' + t("论文名字") + '</span><input class="input" name="name" maxlength="120" value="' + esc(old ? old.name : "") + '"></label>' +
          (mains.length ? '<table class="wr-mains"><thead><tr><th>' + t("能单独编译的 .tex（新的在前）") + "</th><th>" + t("怎么用") + "</th><th>" + t("显示的名字") + "</th><th>" + t("编译时当作在") + "</th></tr></thead><tbody>" + mains.map((f) => {
            const d = doc(f.path), use = d ? "doc" : locked(f.path) ? "locked" : "", dir = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ".";
            return '<tr data-path="' + esc(f.path) + '"><td><code>' + esc(f.path) + '</code><span class="hint">' + esc(new Date(f.mtime * 1000).toLocaleString(document.documentElement.lang)) + '</span></td><td><select class="input">' +
              [["", t("不用")], ["doc", t("底稿，能改")], ["locked", t("脚本生成的，只看")]].map(([v, n]) => '<option value="' + v + '"' + (v === use ? " selected" : "") + ">" + n + "</option>").join("") +
              '</select></td><td><input class="input" data-name value="' + esc(d ? d.name : "") + '"></td><td><input class="input" data-dir spellcheck="false" value="' + esc(d ? d.build_dir : dir) + '"></td></tr>';
          }).join("") + "</tbody></table>" : '<p class="hint">' + t("这个文件夹里没有能单独编译的 .tex（要有 \\documentclass）") + "</p>");
        $("[data-ok]").disabled = !mains.length;
      } catch (e) { fail(e); }
    }
    async function save() {
      const rows = [...box.querySelectorAll("tr[data-path]")], use = (v) => rows.filter((r) => r.querySelector("select").value === v);
      const docs = use("doc").map((r) => ({ path: r.dataset.path, name: r.querySelector("[data-name]").value.trim(), build_dir: r.querySelector("[data-dir]").value.trim() }));
      const locked = Object.fromEntries(use("locked").map((r) => [r.dataset.path, (old && old.locked && old.locked[r.dataset.path]) || t("这个文件由脚本生成，在这里只能看")]));
      try {
        const p = await PR.api("/api/writing/project", { method: "POST", body: { id: old ? old.id : "", source: source.value, root: root.value.trim(), name: $('[name="name"]').value, docs, locked } });
        close(); await W.start(p.id);
      } catch (e) { fail(e); }
    }
    const close = () => { box.close(); box.remove(); };
    box.addEventListener("cancel", close);
    box.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter" && e.target === root) { e.preventDefault(); scan(); } });
    box.addEventListener("click", (e) => { if (e.target.closest("[data-no]")) close(); else if (e.target.closest("[data-scan]")) scan(); else if (e.target.closest("[data-ok]")) save(); });
    document.body.append(box); box.showModal(); root.focus();
    if (old) scan();
  };

  PR.$("#projectMenu").innerHTML = PR.icon("folder");
  PR.$("#projectMenu").onclick = (e) => PR.menu(e.currentTarget, [
    { label: PR.t("接入论文文件夹"), icon: "plus", fn: () => W.editProject(null) },
    ...(W.project ? [{ label: PR.t("修改这篇的设置"), icon: "gear", fn: () => W.editProject(W.project) }, { label: PR.t("从这里移出这篇"), icon: "x", fn: remove }] : []),
  ]);
  async function remove() {
    if (!await PR.confirm({ title: PR.t("从这里移出“{name}”？", { name: W.project.name }), body: PR.t("只是不再显示。论文文件夹里的文件不动，旧版也留着。"), ok: PR.t("移出") })) return;
    try { await PR.api("/api/writing/project", { method: "POST", body: { id: W.project.id, remove: true } }); await W.start(); } catch (err) { PR.toast(PR.esc(err.message)); }
  }
})(window.PR);
