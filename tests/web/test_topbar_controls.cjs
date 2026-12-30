const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const web = path.join(__dirname, "../../yomiori/web");
const read = (name) => fs.readFileSync(path.join(web, name), "utf8");

for (const page of ["library", "reader", "write", "discover"]) {
  test(page + " page keeps the theme and settings buttons at the end of its top bar", () => {
    const html = read(page + ".html");
    const bar = html.slice(html.indexOf('<header class="topbar"'), html.indexOf("</header>"));
    const ids = [...bar.matchAll(/<(?:a|button|select|span)\b[^>]*>/g)].map((m) => m[0]);
    assert.match(ids.at(-1), /id="settingsBtn"/);
    for (const id of ["settingsDlg", "textDlg"]) assert.ok(html.includes('id="' + id + '"'), id);
    const scripts = [...html.matchAll(/<script src="\/web\/([^"]+)"/g)].map((m) => m[1]);
    const common = ["features", "reader-typography", "font-picker", "translation-task", "theme", "settings-models", "settings-api",
      "settings-custom-apis", "settings", "settings-tabs", "settings-chat", "settings-translation"];
    for (const name of common) assert.ok(scripts.includes("js/common/" + name + ".js"), name);
    assert.ok(html.includes("/web/css/settings.css"));
  });
}

test("pages without their own preferences load the saved ones before settings can overwrite them", async () => {
  const store = { "yomiori-prefs": { theme: "light", fs: 18 } }, applied = [], ui = [];
  const PR = {
    $: () => ({}), icon: (name) => name, applyTheme: (theme) => applied.push(theme), useServerUi: (p) => ui.push(p.ui),
    ls: { get: (key, fallback) => store[key] || fallback, set: (key, value) => { store[key] = value; } },
    loadPrefs: async () => ({ reader: { theme: "dark" }, ui: { features: { chat: false } } }),
  };
  vm.runInNewContext(read("js/common/page-settings.js"), { window: { PR }, matchMedia: () => ({ addEventListener() {} }) });
  await PR.pageSettingsReady;
  assert.equal(JSON.stringify(store["yomiori-prefs"]), '{"theme":"dark","fs":18}');
  assert.deepEqual([applied, JSON.stringify(ui)], [["dark"], '[{"features":{"chat":false}}]']);
});
