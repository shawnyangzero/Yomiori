/* 写论文 · 旧版和冲突：两边的差别给用户看，由用户选留哪份。 */
(function (PR) {
  "use strict";
  const W = PR.write, t = PR.t, esc = PR.esc;

  /* LaTeX 一段是一长行：前后一样的部分省略，只突出改动的字 */
  function pair(a, b) {
    let i = 0, j = 0;
    const max = Math.min(a.length, b.length);
    while (i < max && a[i] === b[i]) i++;
    while (j < max - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    const cut = (s) => {
      const head = s.slice(0, i), tail = s.slice(s.length - j);
      return esc(head.length > 70 ? "…" + head.slice(-60) : head) + "<mark>" + esc(s.slice(i, s.length - j)) + "</mark>" + esc(tail.length > 70 ? tail.slice(0, 60) + "…" : tail);
    };
    return [cut(a), cut(b)];
  }
  W.diffHtml = function (rows) {
    let html = "";
    const short = (s) => esc(s.length > 160 ? s.slice(0, 150) + "…" : s) || "&nbsp;";
    for (let i = 0; i < rows.length;) {
      if (rows[i].t === "@") { html += '<div class="at">' + t("第 {n} 行", { n: rows[i].line }) + "</div>"; i++; continue; }
      if (rows[i].t === " ") { html += '<div class="same">' + short(rows[i].text) + "</div>"; i++; continue; }
      const old = [], now = [];
      while (rows[i] && rows[i].t === "-") old.push(rows[i++].text);
      while (rows[i] && rows[i].t === "+") now.push(rows[i++].text);
      const both = old.length === now.length ? old.map((o, k) => pair(o, now[k])) : null;
      html += old.map((o, k) => '<div class="del">' + (both ? both[k][0] : esc(o)) + "</div>").join("") + now.map((n, k) => '<div class="add">' + (both ? both[k][1] : esc(n)) + "</div>").join("");
    }
    return '<div class="wr-diff">' + (html || '<p class="hint">' + t("没有差别") + "</p>") + "</div>";
  };

  function dialog(title, body, buttons) {
    return new Promise((done) => {
      const box = PR.el("dialog", { class: "confirm wr-dialog wide", "aria-label": title }, '<div class="cf-title">' + esc(title) + "</div>" + body +
        '<div class="cf-acts">' + buttons.map(([id, label, cls]) => '<button class="btn sm ' + (cls || "") + '" data-do="' + id + '">' + esc(label) + "</button>").join("") + "</div>");
      const close = (v) => { box.close(); box.remove(); done(v); };
      box.addEventListener("cancel", (e) => { e.preventDefault(); close(""); });
      box.addEventListener("keydown", (e) => e.stopPropagation());
      box.addEventListener("click", (e) => { const b = e.target.closest("[data-do]"); if (b) close(b.dataset.do); });
      document.body.append(box); box.showModal(); box.querySelector('[data-do=""]').focus();
    });
  }

  /* 返回 merge / mine / theirs，空表示先不动 */
  W.askConflict = function (c) {
    const both = c.mine ? '<div class="wr-two"><section><h4>' + t("别处的改动") + "</h4>" + W.diffHtml(c.theirs) + "</section><section><h4>" + t("你的改动") + "</h4>" + W.diffHtml(c.mine) + "</section></div>"
      : "<h4>" + t("文件里的（红）和你的（绿）") + "</h4>" + W.diffHtml(c.diff);
    const clash = c.merged == null ? t("两边改到了同一处，不能自动合并。") : t("两边改的不是同一处，可以都留下。");
    return dialog(t("这个文件在别处改过，还没有保存"), '<p class="cf-body">' + esc(t("你打开之后，文件夹里的 {name} 又被别的程序改了。", { name: W.path }) + clash + t("不管选哪个，另一份都在“旧版”里。")) + "</p>" + both, [
      ["", t("先不动")], ["theirs", t("用文件里的，放弃我的"), "line"], ["mine", t("用我的盖掉"), "line"], ...(c.merged == null ? [] : [["merge", t("两边都留下"), "accent"]]),
    ]);
  };

  const KIND = { disk: t("文件夹里的"), saved: t("在这里保存的"), mine: t("冲突时没存进去的") };
  W.loadHistory = async function () {
    const host = PR.$("#pane-history"), path = W.path;
    try {
      const { versions } = await PR.api("/api/writing/history?" + new URLSearchParams({ project: W.project.id, path }));
      if (path !== W.path) return;
      host.innerHTML = '<p class="wr-hint">' + esc(t("{name} 的旧版，新的在前。点开看差别，也可以换回去。", { name: path })) + '</p><ul class="wr-versions">' + versions.map((v) => {
        const at = new Date(v.at);
        return '<li><button data-id="' + esc(v.id) + '"><time>' + esc(at.toLocaleString(document.documentElement.lang)) + "</time><span>" + KIND[v.kind] + "</span>" + (v.sha === W.sha ? '<span class="pill reading">' + t("现在这份") + "</span>" : "") + "</button></li>";
      }).join("") + "</ul>";
    } catch (e) { host.innerHTML = '<p class="wr-hint">' + esc(e.message) + "</p>"; }
  };
  PR.$("#pane-history").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-id]"); if (!b) return;
    try {
      const v = await PR.api("/api/writing/version?" + new URLSearchParams({ project: W.project.id, path: W.path, id: b.dataset.id }));
      const pick = await dialog(b.querySelector("time").textContent, '<p class="cf-body">' + esc(t("红的是现在文件里的，绿的是这份旧版的。")) + "</p>" + W.diffHtml(v.diff), [["", t("关闭")], ...(W.readonly ? [] : [["use", t("换成这一份"), "accent"]])]);
      if (pick) { W.replaceText(v.text); PR.toast(t("已换成旧版，看过没问题再按保存；按 Ctrl+Z 可以退回")); }
    } catch (err) { PR.toast(esc(err.message)); }
  });
})(window.PR);
