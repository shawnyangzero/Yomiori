/* 写论文、发现论文页的设置按钮：和文献库、阅读页打开的是同一个设置窗口。
   这两页自己不读偏好，这里先取一次服务端的，免得在新浏览器里保存设置时用默认值盖掉已有的。 */
(function (PR) {
  "use strict";
  const saved = () => PR.ls.get("yomiori-prefs", {});
  PR.$("#settingsBtn").innerHTML = PR.icon("gear");
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => PR.applyTheme(saved().theme));
  PR.pageSettingsReady = PR.loadPrefs().then((p) => {
    if (p.reader) PR.ls.set("yomiori-prefs", Object.assign(saved(), p.reader));
    PR.applyTheme(saved().theme);
    PR.useServerUi(p);
  }).catch(() => {});
})(window.PR);
