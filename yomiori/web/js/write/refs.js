/* 写论文 · 参考文献：每条对应库里哪一篇、为什么这么认，点一下打开 PDF。 */
(function (PR) {
  "use strict";
  const W = PR.write, t = PR.t, esc = PR.esc;
  const NAMES = { ok: t("能打开"), nopdf: t("库里没有 PDF"), check: t("要你看一眼"), missing: t("库里没有"), undefined: t(".bib 里没有") };
  let refs = new Map(), outline = null, asking = false;

  W.refStatus = (key) => outline ? (refs.get(key) || { status: "undefined" }).status : "wait";
  W.refHint = function (key) {
    const r = refs.get(key);
    if (!outline) return "";
    if (!r) return t("参考文献里没有 {key}", { key });
    const head = [r.authors, r.year].filter(Boolean).join(" ") + "\n" + r.title + "\n";
    return head + (r.status === "ok" ? t("点一下打开库里的 PDF") : NAMES[r.status]);
  };

  /* 真的点一个链接：桌面版的标签栏会接住它，在新标签页里打开；浏览器里就是普通的新标签页 */
  function visit(url) {
    const a = PR.el("a", { href: url, target: "_blank", rel: "noopener" });
    document.body.append(a); a.click(); a.remove();
  }
  W.openRef = function (key) {
    const r = refs.get(key);
    if (r && r.status === "ok") return visit("/read/" + encodeURIComponent(r.target));
    W.showPane("refs");
    const row = PR.$('#pane-refs [data-key="' + CSS.escape(key) + '"]');
    if (row) { row.scrollIntoView({ block: "center" }); row.classList.add("flash"); setTimeout(() => row.classList.remove("flash"), 1600); }
  };

  function row(r) {
    const used = r.used.length ? r.used.map((u) => '<button class="linkish" data-go="' + esc(u.path) + '" data-line="' + u.line + '">' + t("第 {n} 行", { n: u.line }) + "</button>").join(" ") : t("正文没有引用");
    const why = [r.good && r.good.length ? t("对得上：{list}", { list: r.good.join(" · ") }) : "", r.bad && r.bad.length ? t("对不上：{list}", { list: r.bad.join(" · ") }) : ""].filter(Boolean).join("　");
    const cand = r.status === "check" && r.paper ? '<div class="wr-cand">' + t("库里相近的：") + esc([r.paper.title, r.paper.authors, r.paper.year].filter(Boolean).join(" · ")) + "</div>" : "";
    const acts = [
      r.status === "ok" ? '<button class="btn sm line" data-open="' + esc(r.key) + '">' + t("打开 PDF") + "</button>" : "",
      r.status === "nopdf" && r.target ? '<button class="btn sm line" data-visit="/read/' + esc(r.target) + '">' + t("打开条目") + "</button>" : "",
      r.status === "check" && r.paper ? '<button class="btn sm line" data-visit="/read/' + esc(r.paper.id) + '">' + t("打开看看") + '</button><button class="btn sm line" data-link="' + esc(r.key) + '" data-to="' + esc(r.paper.id) + '">' + t("就是这篇") + "</button>" : "",
      r.manual ? '<button class="btn sm" data-link="' + esc(r.key) + '" data-to="">' + t("恢复自动匹配") + "</button>" : r.status === "undefined" ? "" : '<button class="btn sm" data-pick="' + esc(r.key) + '">' + t("自己选一篇") + "</button>",
      r.url && r.status !== "ok" ? '<a class="btn sm" target="_blank" rel="noopener" href="' + esc(r.url) + '">' + t("出版社页面") + "</a>" : "",
    ].join("");
    return '<li data-key="' + esc(r.key) + '"><div class="wr-ref-head"><span class="pill wr-st ' + r.status + '">' + NAMES[r.status] + "</span><code>" + esc(r.key) + "</code><span>" + esc([r.authors, r.year].filter(Boolean).join(" ")) + "</span></div>" +
      (r.title ? '<div class="wr-ref-title">' + esc(r.title) + "</div>" : "") + cand + '<div class="hint">' + (why ? esc(why) + "　" : "") + used + '</div><div class="wr-acts">' + acts + "</div></li>";
  }

  const ORDER = ["undefined", "check", "nopdf", "missing", "ok"];
  function draw() {
    const all = [...outline.undefined.map((u) => ({ ...u, status: "undefined" })), ...outline.refs];
    const count = (s) => all.filter((r) => r.status === s).length;
    const n = PR.$("#refCount"); n.hidden = !all.length; n.textContent = count("ok") + "/" + all.length;
    all.sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
    PR.$("#pane-refs").innerHTML = '<div class="wr-sum">' + ORDER.filter(count).map((s) => '<span class="pill wr-st ' + s + '">' + NAMES[s] + " " + count(s) + "</span>").join(" ") +
      '<span class="grow"></span><button class="btn sm" id="refReload">' + t("重新核对") + '</button></div><ul class="wr-refs">' + all.map(row).join("") + "</ul>";
  }

  W.loadRefs = async function () {
    const project = W.project.id, doc = W.doc.path;
    asking = true;
    try {
      const data = await PR.api("/api/writing/outline?" + new URLSearchParams({ project, path: doc }));
      if (project !== W.project.id || doc !== W.doc.path) return;
      outline = data; refs = new Map(data.refs.map((r) => [r.key, r]));
      draw(); W.drawFiles(data.files); W.preview.links();
      W.cm.setOption("mode", W.cm.getOption("mode"));  // 状态有了，重新上色
    } catch (e) { PR.$("#pane-refs").innerHTML = '<p class="hint">' + esc(e.message) + "</p>"; }
    finally { asking = false; }
  };
  W.refsMissing = () => !outline && !asking;  // 上次没核对成（多半是电脑刚好没连上）
  W.citedPapers = () => outline ? [...new Set(outline.refs.filter((r) => r.used.length && r.status === "ok").map((r) => r.target))] : [];
  W.clearRefs = () => { outline = null; refs = new Map(); PR.$("#pane-refs").innerHTML = '<p class="hint"><span class="spin"></span> ' + t("正在和文献库核对…") + "</p>"; };

  async function link(key, target) {
    try { await PR.api("/api/writing/link", { method: "POST", body: { project: W.project.id, key, target } }); await W.loadRefs(); }
    catch (e) { PR.toast(esc(e.message)); }
  }

  async function pick(key) {
    const items = (await PR.api("/api/library")).items;
    const box = PR.el("dialog", { class: "confirm wr-dialog", "aria-label": t("自己选一篇") }, '<div class="cf-title">' + t("“{key}”对应库里哪一篇？", { key: esc(key) }) + '</div><input class="input" type="search" placeholder="' + t("搜题目、作者") + '"><ul class="wr-pick"></ul><div class="cf-acts"><button class="btn sm" data-no>' + t("取消") + "</button></div>");
    const input = box.querySelector("input"), list = box.querySelector("ul");
    const show = () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      list.innerHTML = items.filter((i) => words.length && words.every((w) => [i.title_en, i.title_zh, i.display_title, i.authors, i.year].join(" ").toLowerCase().includes(w))).slice(0, 30)
        .map((i) => '<li><button data-id="' + esc(i.id) + '">' + esc(PR.titles(i).main) + '<span class="hint">' + esc([i.authors, i.year, i.venue].filter(Boolean).join(" · ")) + "</span></button></li>").join("");
    };
    input.addEventListener("input", show);
    const close = () => { box.close(); box.remove(); };
    box.addEventListener("cancel", close);
    box.addEventListener("click", (e) => {
      const b = e.target.closest("[data-id]");
      if (b) { close(); link(key, b.dataset.id); } else if (e.target.closest("[data-no]")) close();
    });
    document.body.append(box); box.showModal(); input.value = (refs.get(key) || {}).title?.split(/\s+/).slice(0, 3).join(" ") || ""; show(); input.select();
  }

  PR.$("#pane-refs").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const d = b.dataset;
    if (d.open) W.openRef(d.open);
    else if (d.visit) visit(d.visit);
    else if (d.go) W.openFile(d.go, +d.line);
    else if (d.link) link(d.link, d.to);
    else if (d.pick) pick(d.pick).catch((err) => PR.toast(esc(err.message)));
    else if (b.id === "refReload") { W.clearRefs(); W.loadRefs(); }
  });
})(window.PR);
