import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { startCompletion, currentCompletions, acceptCompletion } from '@codemirror/autocomplete';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { installDom, closeDom } from './test-dom.js';
import { wikiLinks } from './note-links.js';
import { createWikiAutocomplete, formatWikiCompletion } from './wiki-autocomplete.js';

const dom = installDom();
test.after(() => closeDom(dom));

test('formatWikiCompletion formats regular notes, subfolders, ID notes, and table aliases', () => {
  assert.deepEqual(formatWikiCompletion('Release v1.2.md'), {
    display: 'Release v1.2', detail: '', target: 'Release v1.2',
  });
  assert.deepEqual(formatWikiCompletion('projects/Alpha.md'), {
    display: 'Alpha', detail: 'projects/Alpha', target: 'projects/Alpha',
  });
  assert.deepEqual(formatWikiCompletion('notes.txt'), {
    display: 'notes.txt', detail: '', target: 'notes.txt',
  });
  assert.deepEqual(formatWikiCompletion('202611071530 Meeting Notes.md'), {
    display: 'Meeting Notes', detail: '202611071530', target: '202611071530|Meeting Notes',
  });
  assert.deepEqual(formatWikiCompletion('202611071530 Meeting Notes.md', { inTable: true }), {
    display: 'Meeting Notes', detail: '202611071530', target: '202611071530\\|Meeting Notes',
  });
  assert.deepEqual(formatWikiCompletion('202611071530.md'), {
    display: '202611071530', detail: '202611071530.md', target: '202611071530',
  });
});

const waitFor = async (predicate, timeout = 1000) => {
  const deadline = Date.now() + timeout;
  while (!predicate() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
};

test('wiki autocomplete completes after [[, escapes pipes in tables, and skips code/frontmatter/embeds', async () => {
  const queries = [];
  const entries = [
    { label: '202611071530 Meeting Notes.md', path: '/w/202611071530 Meeting Notes.md' },
    { label: 'projects/Alpha.md', path: '/w/projects/Alpha.md' },
  ];
  const ext = createWikiAutocomplete({ search: async (q) => { queries.push(q); return entries; } });

  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: 'See [[Meet',
      selection: { anchor: 10 },
      extensions: [markdown({ base: markdownLanguage, extensions: [wikiLinks] }), ext],
    }),
  });
  view.focus();
  startCompletion(view);
  await waitFor(() => currentCompletions(view.state).length > 0);
  assert.deepEqual(queries, ['Meet']);
  const options = currentCompletions(view.state);
  assert.equal(options.length, 2);
  assert.equal(options[0].label, 'Meeting Notes');
  assert.ok(acceptCompletion(view));
  assert.equal(view.state.doc.toString(), 'See [[202611071530|Meeting Notes]]');
  view.destroy();

  // Existing closing ]] is not duplicated, and GFM table cells escape the pipe.
  const tableView = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: '| Col |\n| --- |\n| [[Meet]] |',
      selection: { anchor: '| Col |\n| --- |\n| [[Meet'.length },
      extensions: [markdown({ base: markdownLanguage, extensions: [wikiLinks] }), ext],
    }),
  });
  tableView.focus();
  startCompletion(tableView);
  await waitFor(() => currentCompletions(tableView.state).length > 0);
  assert.ok(acceptCompletion(tableView));
  assert.equal(tableView.state.doc.toString(), '| Col |\n| --- |\n| [[202611071530\\|Meeting Notes]] |');
  tableView.destroy();

  // Code, frontmatter, escaped brackets, and embeds must not trigger completion.
  for (const [doc, pos] of [
    ['`[[Meet`', 7],
    ['---\ntitle: [[Meet\n---\n', 17],
    ['\\[[Meet', 7],
    ['![[Meet', 7],
    ['[[Target|Ali', 12],
  ]) {
    const before = queries.length;
    const skipped = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc,
        selection: { anchor: pos },
        extensions: [markdown({ base: markdownLanguage, extensions: [wikiLinks] }), ext],
      }),
    });
    skipped.focus();
    startCompletion(skipped);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(queries.length, before, `should skip ${doc}`);
    assert.equal(currentCompletions(skipped.state).length, 0, doc);
    skipped.destroy();
  }
});
