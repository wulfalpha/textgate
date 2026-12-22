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
  assert.equal(ui.status.textContent, '1 issue · 1 note checked');
  ui.container.querySelector('button').click(); assert.equal(opened, entry);
  renderLinkHealth(ui, { busy: true }); assert.ok(ui.container.querySelector('button').disabled);
  renderLinkHealth(ui, { result }); assert.equal(ui.container.querySelector('button').disabled, false);
  renderLinkHealth(ui, { result: { entries: [], scanned: 1, warnings: [] } });
  assert.equal(ui.status.textContent, 'No note-link issues found · 1 note checked');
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

test('image checks are local preferences and stale scans cannot repaint disabled images', async (t) => {
  const { createWorkspacePanels } = await import('./workspace-panels.js');
  const dom = new JSDOM(`<main><input type="checkbox" id="check-local-images"><nav id="link-health"></nav>
    <p id="link-health-status"></p><p id="link-health-warning"></p></main>`, { url: 'https://example.org' });
  const { document, localStorage: storage } = dom.window;
  const checkbox = document.querySelector('input'), panel = document.querySelector('nav');
  const image = { ...entry, kind: 'missing_image', message: 'Missing image: lost.png' };
  const result = { entries: [image, entry], scanned: 1, warnings: [] };
  let release;
  const started = Promise.withResolvers();
  const { linkHealth } = createWorkspacePanels({ document, storage, window: dom.window,
    sidebarView: () => 'link-health', tabs: { list: [] }, fileTree: { root: { path: '/notes' } },
    isTauri: () => true, invoke: (command, args) => {
      started.resolve({ command, args });
      return new Promise((resolve) => { release = resolve; });
    } });
  t.after(() => { linkHealth.dispose(); dom.window.close(); });
  assert.equal(checkbox.checked, false);
  checkbox.click();
  assert.equal(storage.getItem('textgate.health.checkImages'), 'true');
  linkHealth.refresh();
  const { command, args } = await started.promise;
  assert.equal(command, 'workspace_link_health');
  assert.equal(args.checkImages, true);
  renderLinkHealth({ document, container: panel, status: document.querySelector('p'),
    warning: document.querySelector('#link-health-warning'), checkImages: true }, { result });
  assert.deepEqual([...panel.querySelectorAll('h3')].map((h) => h.textContent), ['Note links', 'Local images']);
  checkbox.click();
  assert.equal(panel.children.length, 0);
  release(result);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(panel.children.length, 0);
  assert.equal(storage.getItem('textgate.health.checkImages'), 'false');
});
