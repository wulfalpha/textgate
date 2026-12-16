import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { EditorState } from '@codemirror/state';
import { renderLinkHealth, openHealthIssue } from './link-health.js';
const entry = { path: '/notes/source.md', label: 'source.md', document: 7, line: 1, column: 4,
  context: '[[Missing]]', context_column: 3, message: 'Missing note: <img>', kind: 'missing' };
test('health results are safe text, disable stale actions and distinguish incomplete scans', () => {
  const dom = new JSDOM('<nav></nav><p id="status"></p><p id="warning"></p>');
  const document = dom.window.document; let opened;
  const ui = { document, container: document.querySelector('nav'), status: document.querySelector('#status'), warning: document.querySelector('#warning'), open: (entry) => { opened = entry; } };
  const result = { entries: [entry], scanned: 1, warnings: [] };
  renderLinkHealth(ui, { result }); assert.equal(ui.container.querySelector('img'), null);
  ui.container.querySelector('button').click(); assert.equal(opened, entry);
  renderLinkHealth(ui, { busy: true }); assert.ok(ui.container.querySelector('button').disabled);
  renderLinkHealth(ui, { result }); assert.equal(ui.container.querySelector('button').disabled, false);
  renderLinkHealth(ui, { result: { entries: [], scanned: 1, warnings: ['Unreadable source'] } });
  assert.match(ui.status.textContent, /incomplete/); assert.match(ui.warning.textContent, /Unreadable/);
  renderLinkHealth(ui, { error: 'Workspace changed' }); assert.equal(ui.container.children.length, 0);
  assert.equal(ui.status.textContent, 'Workspace changed'); dom.window.close();
});
test('issue navigation reuses deleted open sources and only moves the cursor', async () => {
  const state = EditorState.create({ doc: '😀 [[Missing]]' }); const tab = { state }; let shown, selection;
  await openHealthIssue(entry, { findOpen: async () => tab, show: (tab) => { shown = tab; }, open: () => assert.fail('must reuse source'), current: () => state.doc, select: (value) => { selection = value; } });
  assert.equal(shown, tab); assert.deepEqual(selection, { anchor: 3 }); assert.equal(state.doc.toString(), '😀 [[Missing]]');
});
test('changed source context and closed handles cannot navigate to a stale link', async () => {
  const actions = { findOpen: async () => ({}), show() {}, current: () => EditorState.create({ doc: '😀 [[Changed]]' }).doc, select: () => assert.fail('stale location'), open: () => assert.fail('no creation') };
  await assert.rejects(openHealthIssue(entry, actions), /source changed/);
  await assert.rejects(openHealthIssue(entry, { ...actions, findOpen: async () => null }), /tab closed/);
  let opened;
  await openHealthIssue({ ...entry, document: null, line: 0 }, { ...actions, open: async (path) => { opened = path; } });
  assert.equal(opened, entry.path, 'duplicate IDs open the file without following a link');
});
