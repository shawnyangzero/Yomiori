const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {test} = require('node:test');

/* 只要位置换算和替换，编辑器用一个最小的假的 */
function page(text, path = 'paper/main.tex', files = ['paper/main.tex', 'paper/refs.bib']) {
  let value = text, sel = [0, 0];
  const cm = {
    getValue: () => value, posFromIndex: (i) => i, indexFromPos: (i) => i,
    getCursor: (which) => sel[which === 'to' ? 1 : 0], somethingSelected: () => sel[0] !== sel[1],
    setSelection: (a, b) => { sel = [a, b]; }, scrollIntoView() {}, getScrollInfo: () => ({clientHeight: 100}),
    replaceRange: (now, a, b) => { value = value.slice(0, a) + now + value.slice(b); },
    replaceSelection: (now) => { value = value.slice(0, sel[0]) + now + value.slice(sel[1]); sel = [sel[0], sel[0] + now.length]; },
  };
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const PR = {t: (s, v) => v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m) : s, esc, write: {cm, path, readonly: false, fileList: () => files}};
  vm.runInNewContext(fs.readFileSync('yomiori/web/js/write/edits.js', 'utf8'), {window: {PR}});
  const state = (edit) => /class="wr-edit-card (\w+)"/.exec(PR.write.editHtml(edit, 0))[1];
  return {W: PR.write, cm, state, text: () => value};
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const block = (old, now, path = 'paper/main.tex') => `<<<<<<< ${path}\n${old}\n=======\n${now}\n>>>>>>>`;

test('edit blocks are taken out of the answer, unfinished ones stay hidden', () => {
  const {W} = page('');
  const parts = plain(W.splitEdits('先说原因。\n' + block('a b', 'a c') + '\n再说一处。\n```latex\n' + block('x', '') + '\n```\n<<<<<<< paper/main.tex\nhalf'));
  assert.deepEqual(parts.filter((p) => p.old != null), [{path: 'paper/main.tex', old: 'a b', now: 'a c'}, {path: 'paper/main.tex', old: 'x', now: ''}]);
  assert.ok(parts.at(-1).writing);
  assert.ok(!parts.some((p) => p.text && /half|<<<|>>>/.test(p.text)));
});

test('an edit goes in only where the original is, and only once', async () => {
  const p = page('One two.\n\nThree four.\n'), edit = {path: 'main.tex', old: 'Three  four.', now: 'Three and four.'};
  assert.equal(p.state(edit), 'ready');  // 空格不同也认得出
  await p.W.editAction('apply', edit);
  assert.equal(p.text(), 'One two.\n\nThree and four.\n');
  assert.equal(p.state(edit), 'done');
  await p.W.editAction('apply', edit);
  assert.equal(p.text(), 'One two.\n\nThree and four.\n');
});

test('repeated, missing and foreign originals are never guessed', async () => {
  const p = page('same.\nother\nsame.\n'), twice = {path: 'paper/main.tex', old: 'same.', now: 'new.'}, lost = {path: 'paper/main.tex', old: 'gone', now: 'new'};
  assert.equal(p.state(twice), 'many');
  await p.W.editAction('apply', twice);
  assert.equal(p.state(lost), 'lost');
  await p.W.editAction('apply', lost);
  assert.equal(p.text(), 'same.\nother\nsame.\n');
  p.cm.setSelection(12, 17);
  await p.W.editAction('apply', twice);
  assert.equal(p.text(), 'same.\nother\nnew.\n');
  assert.equal(p.state({path: 'paper/refs.bib', old: 'a', now: 'b'}), 'other');
  assert.equal(p.state({path: 'nowhere.tex', old: 'a', now: 'b'}), 'nofile');
});

test('added words do not get added twice', async () => {
  const p = page('We test it.'), edit = {path: 'paper/main.tex', old: 'We test it', now: 'We test it twice'};
  await p.W.editAction('apply', edit);
  assert.equal(p.state(edit), 'done');
  await p.W.editAction('apply', edit);
  assert.equal(p.text(), 'We test it twice.');
});

test('word diff escapes the source and marks only what changed', () => {
  const {W} = page('');
  assert.equal(W.wordDiff('volume fall in <b>', 'volume falls in <b>'), 'volume <del>fall</del><ins>falls</ins> in &lt;b&gt;');
});
