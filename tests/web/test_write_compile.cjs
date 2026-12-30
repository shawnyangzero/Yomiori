const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {test} = require('node:test');

function page({disk, ok = true, during = () => {}}) {
  const els = {}, calls = [], shown = [], toasts = [];
  const el = () => ({addEventListener() {}, classList: {toggle() {}}, clientWidth: 800, scrollTop: 0});
  const PR = {
    t: (s) => s, esc: (s) => String(s), $: (id) => els[id] = els[id] || el(), $$: () => [], relTime: String,
    ls: {get: (key, fallback) => fallback, set() {}}, toast: (text) => toasts.push(text),
    async api(url) {
      if (url.startsWith('/api/writing/stat')) return {files: Object.fromEntries(new URL('http://x' + url).searchParams.getAll('path').map((p) => [p, disk[p] ? {sha: disk[p]} : null]))};
      if (url !== '/api/writing/compile') return {};
      calls.push({...disk});
      await during(calls.length, W);
      return {ok, at: 'now', seconds: 1, pdf: ok ? 'v1' : '', pages: [], issues: ok ? [] : [{level: 'error', path: 'main.tex', line: 3, text: 'bad'}], sources: {...disk}};
    },
    write: {compiler: true, project: {id: 'p'}, doc: {path: 'main.tex'}, path: 'main.tex', sha: 'a', dirty: () => false,
      markIssues() {}, loadRefs() {}, showPane: (name) => shown.push(name), openFile: async (path) => shown.push(path)},
  };
  const W = PR.write;
  vm.runInNewContext(fs.readFileSync('yomiori/web/js/write/preview.js', 'utf8'), {window: {PR}, URLSearchParams, devicePixelRatio: 1});
  return {W, calls, shown, toasts};
}

test('a PDF older than any of its files is compiled again, quietly and once per change', async () => {
  const disk = {'main.tex': 'a', 'tab.tex': 'b'}, p = page({disk});
  await p.W.autoCompile();
  await p.W.autoCompile();
  assert.equal(p.calls.length, 1);
  disk['tab.tex'] = 'c';
  await p.W.autoCompile();
  assert.equal(p.calls.length, 2);
  assert.deepEqual([p.shown, p.toasts], [[], []]);
});

test('a draft that does not compile is not tried over and over and does not move the cursor', async () => {
  const p = page({disk: {'main.tex': 'a'}, ok: false});
  await p.W.autoCompile();
  await p.W.autoCompile();
  assert.equal(p.calls.length, 1);
  assert.deepEqual(p.shown, []);
  await p.W.compile(false);
  assert.deepEqual(p.shown, ['issues', 'main.tex']);
});

test('saving while a compile runs compiles once more afterwards', async () => {
  const p = page({disk: {'main.tex': 'a'}, during: (n, W) => { if (n === 1) { W.compile(true); W.compile(true); } }});
  await p.W.compile(true);
  await new Promise(setImmediate);
  assert.equal(p.calls.length, 2);
});
