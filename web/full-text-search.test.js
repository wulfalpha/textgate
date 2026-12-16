import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { captureSearch, searchSelection, openSearchMatch } from './full-text-search.js';

test('search snapshots reject edits, tab changes, renames and workspace switches', () => {
  let root = { path: '/notes' };
  const tab = { path: '/notes/a.md', state: EditorState.create({ doc: 'draft' }) };
  const tabs = { list: [tab] };
  const capture = () => captureSearch({ root: () => root, tabs, stateOf: (tab) => tab.state });
  let snapshot = capture();
  tab.state = tab.state.update({ selection: { anchor: 2 } }).state;
  assert.ok(snapshot.unchanged(), 'selection changes do not invalidate text');
  tab.state = tab.state.update({ changes: { from: 0, insert: 'x' } }).state;
  assert.equal(snapshot.unchanged(), false);
  snapshot = capture(); tab.path = '/notes/b.md'; assert.equal(snapshot.unchanged(), false);
  snapshot = capture(); tabs.list = []; assert.equal(snapshot.unchanged(), false);
  tabs.list = [tab]; snapshot = capture(); root = { path: '/other' }; assert.equal(snapshot.unchanged(), false);
});

test('opening a match reuses its unsaved tab and selects exact UTF-16 text without editing', async () => {
  const state = EditorState.create({ doc: '😀 café and draft' });
  const tab = { state }; let shown, selected;
  const entry = { document: 7, path: '/deleted.md', from: 3, to: 7, context_from: 0, context: state.doc.toString() };
  await openSearchMatch(entry, { findOpen: async () => tab, show: (tab) => { shown = tab; },
    open: () => assert.fail('must reuse deleted open note'), current: () => state.doc, select: (selection) => { selected = selection; } });
  assert.equal(shown, tab); assert.deepEqual(selected, { anchor: 3, head: 7 });
  assert.equal(state.doc.toString(), '😀 café and draft');
});

test('changed disk text and closed editor handles never select a stale match', async () => {
  const entry = { path: '/note.md', from: 0, to: 3, context_from: 0, context: 'old text' };
  let opened = false;
  const actions = { open: async () => { opened = true; }, current: () => EditorState.create({ doc: 'new text' }).doc,
    findOpen: async () => null, select: () => assert.fail('stale result selected') };
  await assert.rejects(openSearchMatch(entry, actions), /text changed/);
  assert.ok(opened); opened = false;
  await assert.rejects(openSearchMatch({ ...entry, document: 3 }, actions), /tab closed/);
  assert.equal(opened, false);
  assert.equal(searchSelection(EditorState.create({ doc: 'old text' }).doc, { ...entry, from: -1 }), null);
});
