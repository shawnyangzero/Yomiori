/* 写论文 · 在 PDF 上框一块：查到对应的源码，连图一起交给 AI。双击 PDF 跳到那一行源码。 */
(function (PR) {
  "use strict";
  const W = PR.write, t = PR.t, esc = PR.esc, $ = PR.$, host = $("#pages"), btn = $("#snipBtn");
  let on = false, drag = null;
  const set = (v) => { on = v; btn.setAttribute("aria-pressed", String(v)); btn.classList.toggle("on", v); host.classList.toggle("snip", v); if (!v && drag) { drag.box.remove(); drag = null; } };
  btn.onclick = () => { set(!on); if (on) PR.toast(t("在 PDF 上拖一个框，按 Esc 取消"), null, 2500); };
  document.addEventListener("keydown", (e) => { if (on && e.key === "Escape") set(false); });

  const locate = (page, box) => PR.api("/api/writing/locate", { method: "POST", body: { project: W.project.id, path: W.doc.path, page, box } });

  /* 编译以后稿子可能改过：拿当时那几行的文字，到现在的稿子里找 */
  async function place(got) {
    if (!got.path || !await W.openFile(got.path)) return null;
    const text = W.cm.getValue("\n"), at = W.findText(text, got.text);
    if (at.length === 1) return at[0];
    const near = at.map((r) => [Math.abs(W.cm.posFromIndex(r[0]).line + 1 - got.line), r]).sort((a, b) => a[0] - b[0]);
    return near.length ? near[0][1] : null;
  }

  host.addEventListener("pointerdown", (e) => {
    const page = on && e.button === 0 && e.target.closest(".wr-page");
    if (!page) return;
    e.preventDefault();
    drag = { page, x: e.clientX, y: e.clientY, box: PR.el("div", { class: "wr-snip" }) };
    page.append(drag.box); page.setPointerCapture(e.pointerId);
  });
  const rect = (e) => {
    const r = drag.page.getBoundingClientRect(), cut = (v) => Math.max(0, Math.min(1, v));
    const x0 = cut((drag.x - r.left) / r.width), x1 = cut((e.clientX - r.left) / r.width), y0 = cut((drag.y - r.top) / r.height), y1 = cut((e.clientY - r.top) / r.height);
    return [Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)];
  };
  host.addEventListener("pointermove", (e) => { if (drag) { const [x, y, w, h] = rect(e); drag.box.style.cssText = "left:" + x * 100 + "%;top:" + y * 100 + "%;width:" + w * 100 + "%;height:" + h * 100 + "%"; } });
  host.addEventListener("pointercancel", () => set(false));
  host.addEventListener("pointerup", async (e) => {
    if (!drag) return;
    const box = rect(e), page = +drag.page.dataset.n;
    set(false);
    if (box[2] < .01 || box[3] < .005) return;
    try {
      const got = await locate(page, box), at = await place(got);
      if (at) W.selectText(...at);
      W.ai.attach({ image: got.image, words: got.words, ref: at && W.ai.selection() });
      if (!at) PR.toast(got.path ? t("这一块在编译以后改过，对不上原文：在左边选中要改的地方，再点“问 AI”") : t("没查到这一块对应哪几行：在左边选中要改的地方，再点“问 AI”"), null, 8000);
    } catch (err) { PR.toast(esc(err.message), null, 6000); }
  });
  host.addEventListener("click", (e) => { if (on) { e.preventDefault(); e.stopPropagation(); } }, true);
  host.addEventListener("dblclick", async (e) => {
    const page = !on && e.target.closest(".wr-page");
    if (!page || e.target.closest("a")) return;
    const r = page.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    try {
      const got = await locate(+page.dataset.n, [Math.max(0, x - .12), Math.max(0, y - .008), .24, .016]), at = await place(got);
      if (at) W.goTo(W.cm.posFromIndex(at[0]).line + 1); else PR.toast(t("没查到这里对应哪一行"));
    } catch (err) { PR.toast(esc(err.message)); }
  });
})(window.PR);
