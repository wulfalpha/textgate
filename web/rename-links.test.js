import test from 'node:test';
import assert from 'node:assert/strict';
import { renameCandidates } from './rename-links.js';

test('rename spans select parsed destinations, reference definitions once, and preserve untouched bytes', async () => {
  const text = '\ufeff---\r\nkey: [[Old]]\r\n---\r\n\r\n[Label](<Old%20note.md#part> "Title")\r\n[[Old note#part|Alias]]\n[A][ref] [B][ref]\r\n\r\n[ref]: <Old%20note.md> "Title"\n\n`[[Old]]` ![image](Old.md)\n\n```md\n[[Old]]\n```\n';
  const files = await renameCandidates([{ key: 1, text }]);
  const values = files[0].spans.map(({ from, to }) => text.slice(from, to));
  assert.deepEqual(values, ['Old%20note.md#part', 'Old note#part', 'Old%20note.md']);
  assert.equal(files[0].spans.filter((span) => span.reference).length, 1);
  let changed = text;
  for (const span of [...files[0].spans].reverse()) changed = changed.slice(0, span.from) + 'NEW' + changed.slice(span.to);
  assert.equal(changed, text.replace('Old%20note.md#part', 'NEW').replace('Old note#part', 'NEW').replace('Old%20note.md>', 'NEW>'));
});


test('CR-only rename scanning finds reference destinations and excludes code with original offsets', async () => {
  for (const eol of ['\r', '\r\n', '\n']) {
    const text = '\ufeff' + ['😀 [one][ref]', '', '[ref]: <Old.md>', '', '```md', '[[Ignored]] [Code](Old.md)', '```'].join(eol);
    const spans = (await renameCandidates([{ key: 1, text }]))[0].spans;
    assert.equal(spans.length, 1);
    assert.equal(spans[0].from, text.indexOf('Old.md'));
    assert.equal(spans[0].to, text.indexOf('Old.md') + 'Old.md'.length);
    assert.equal(text.slice(spans[0].from, spans[0].to), 'Old.md');
  }
});

test('table wiki links with escaped pipe aliases emit exact target spans without backslashes', async () => {
  const text = '| A | B |\n| --- | --- |\n| [[Release v1.2\\|Notes]] | [[Release v1.2]] |\n';
  const spans = (await renameCandidates([{ key: 1, text }]))[0].spans;
  assert.deepEqual(spans.map(({ from, to, wiki }) => ({ value: text.slice(from, to), wiki })), [
    { value: 'Release v1.2', wiki: true },
    { value: 'Release v1.2', wiki: true },
  ]);
});
