import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorView } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { forceParsing } from '@codemirror/language';
import { history, undo } from '@codemirror/commands';
import { installDom, closeDom } from './test-dom.js';
import { livePreview } from './live-preview.js';
import { setupTableMenu, tableCommands } from './table-menu.js';

const dom = installDom();
test.after(() => closeDom(dom));
const source = 'Before\n\n| A | B |\n| :--- |  ----: |\n| x \\| y | z |\n\nAfter\n\n```\na|b\n---|---\n```';
function editor(t, live = false, doc = source) {
  const render = async () => {
    const table = document.createElement('table');
    table.innerHTML = '<tr><th>A</th><th>B</th></tr><tr><td>x | y</td><td>z</td></tr>';
    return table;
  };
  const view = new EditorView({ parent: document.body, doc, extensions: [
    markdown({ base: markdownLanguage }), history(), live ? livePreview({ render }) : [],
  ] });
  t.after(() => view.destroy());
  assert.ok(forceParsing(view, doc.length, 1000));
  setupTableMenu(view);
  return view;
}
const menu = () => document.querySelector('.table-menu');
function rightClick(target) {
  return target.dispatchEvent(new window.MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }));
}
function sourceClick(view, text, hit = true) {
  const pos = view.state.doc.toString().indexOf(text);
  view.posAtCoords = () => pos;
  const original = window.Range.prototype.getClientRects;
  window.Range.prototype.getClientRects = () => hit ? [{ left: 0, top: 0, right: 5, bottom: 12 }] : [];
  try { return rightClick(view.contentDOM.children[view.state.doc.lineAt(pos).number - 1]); }
  finally { window.Range.prototype.getClientRects = original; }
}

test('only table text gets alignment actions, never prose, code or empty margins', t => {
  const view = editor(t);
  for (const text of ['Before', 'After', 'a|b', '\n\n']) assert.equal(sourceClick(view, text), true);
  assert.equal(sourceClick(view, 'z', false), true);
  assert.equal(rightClick(view.contentDOM), true);
  assert.equal(menu(), null);
  assert.equal(view.state.doc.toString(), source);
});

test('source edits only the clicked column, including after escaped pipes, with one undo', t => {
  const view = editor(t);
  for (const [text, index, marker] of [['z', 1, ':----:'], ['B |', 0, ':----'], ['----:', 3, '----']]) {
    assert.equal(sourceClick(view, text), false);
    assert.equal(menu().querySelector('[aria-pressed=true]').textContent, 'Align right');
    menu().children[index].click();
    assert.equal(view.state.doc.toString(), source.replace('----:', marker));
    assert.ok(undo(view));
    assert.equal(view.state.doc.toString(), source);
  }
});

test('unbordered table with an empty middle cell keeps column positions', t => {
  const view = editor(t, false, 'A | B | C\n--- | --- | ---\nx |   | z');
  assert.equal(sourceClick(view, 'z'), false);
  menu().children[2].click();
  assert.equal(view.state.doc.line(2).text, '--- | --- | ---:');
});

test('Live right-click keeps the widget intact and edits its column', async t => {
  const view = editor(t, true);
  await Promise.resolve();
  const cell = view.dom.querySelector('td:last-child');
  cell.dispatchEvent(new window.MouseEvent('mousedown', { button: 2, bubbles: true }));
  assert.ok(cell.isConnected);
  assert.equal(rightClick(cell), false);
  menu().children[1].click();
  assert.equal(view.state.doc.toString(), source.replace('----:', ':----:'));
  assert.equal(menu(), null);
});

test('cursor commands require a Markdown table and stale commands cannot edit another document', t => {
  const view = editor(t);
  assert.deepEqual(tableCommands(view), []);
  view.dispatch({ selection: { anchor: source.indexOf('z') } });
  const actions = tableCommands(view);
  assert.equal(actions.length, 10);
  actions[3].execute();
  assert.equal(view.state.doc.toString(), source.replace('----:', '----'));
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'Different note' } });
  actions[1].execute();
  assert.equal(view.state.doc.toString(), 'Different note');
  const yaml = editor(t, false, '---\na | b\n--- | ---\n---\n');
  assert.deepEqual(tableCommands(yaml, 4), []);
});

test('Escape dismisses the menu without editing', t => {
  const view = editor(t);
  sourceClick(view, 'z');
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(menu(), null);
  assert.equal(view.state.doc.toString(), source);
});

function applyAction(view, text, id) {
  const pos = view.state.doc.toString().indexOf(text);
  const action = tableCommands(view, pos).find(item => item.id === 'table-' + id);
  assert.ok(action, id);
  action.execute();
  return view.state.doc.toString();
}

test('each structural action edits only the intended rows and undoes in one step', t => {
  const view = editor(t);
  const row = '| x \\| y | z |';
  const blank = '|   |   |';
  for (const [id, expected] of [
    ['row-above', source.replace(row, blank + '\n' + row)],
    ['row-below', source.replace(row, row + '\n' + blank)],
    ['delete-row', source.replace(row + '\n', '')],
    ['column-left', source.replace('| B |', '|   | B |').replace('|  ----:', '| --- |  ----:').replace('| z |', '|   | z |')],
    ['column-right', source.replace('B |', 'B |   |').replace('----: |', '----: | --- |').replace('z |', 'z |   |')],
    ['delete-column', source.replace(' B |', '').replace('  ----: |', '').replace(' z |', '')],
  ]) {
    assert.equal(applyAction(view, 'z', id), expected);
    assert.ok(undo(view));
    assert.equal(view.state.doc.toString(), source);
  }
});

test('header and separator protect the header and final column, including header-only tables', t => {
  const view = editor(t, false, '| A |\n| --- |');
  for (const pos of [2, 9]) {
    const ids = tableCommands(view, pos).map(action => action.id);
    assert.ok(ids.includes('table-row-below'));
    for (const absent of ['delete-row', 'delete-column', 'row-above']) assert.ok(!ids.includes('table-' + absent));
  }
  assert.equal(applyAction(view, 'A', 'row-below'), '| A |\n| --- |\n|   |');
  assert.equal(applyAction(view, '   ', 'delete-row'), '| A |\n| --- |');
});

test('unbordered edge edits leave a parseable table with the original alignment', t => {
  const view = editor(t, false, 'A | B\n--- | :---:\nx | y');
  assert.equal(applyAction(view, 'x', 'delete-column'), '| B|\n| :---:|\n| y|');
  assert.ok(tableCommands(view, 2).find(action => action.id === 'table-align-center')?.checked);
  assert.equal(applyAction(view, 'y', 'column-left'), '|   | B|\n| --- | :---:|\n|   | y|');
  assert.equal(applyAction(view, 'B', 'column-right'), '|   | B|   |\n| --- | :---:| --- |\n|   | y|   |');
});

test('Live deletion targets the clicked body row, not the editor cursor', async t => {
  const view = editor(t, true);
  await Promise.resolve();
  rightClick(view.dom.querySelector('td'));
  Array.from(menu().children).find(button => button.textContent === 'Delete row').click();
  assert.equal(view.state.doc.toString(), source.replace('| x \\| y | z |\n', ''));
});

test('short rows are padded for insertion without dropping extra cells or escaped pipes', t => {
  const view = editor(t, false, '| A | B | C |\n|---|---|---|\n| x |\n| a | b | c | extra |');
  assert.equal(applyAction(view, 'C', 'column-left'),
    '| A | B |   | C |\n|---|---| --- |---|\n| x |   |   |\n| a | b |   | c | extra |');
});

test('deleting the first column cannot turn remaining text into a heading', t => {
  const view = editor(t, false, 'A | # B | C\n--- | --- | :---:\nx | - item | z');
  assert.equal(applyAction(view, 'A', 'delete-column'), '| # B | C\n| --- | :---:\n| - item | z');
  assert.ok(tableCommands(view, 4).length);
});

test('DHD targets the last column at line end with or without outer pipes', t => {
  for (const doc of ['A|B\n---|---\nx|y', '| A | B |\n| --- | --- |\n| x | y |']) {
    const view = editor(t, false, doc);
    for (const number of [1, 2, 3]) {
      view.dispatch({ selection: { anchor: view.state.doc.line(number).to } });
      assert.equal(tableCommands(view)[0]?.column, 1, 'line ' + number);
    }
  }
});

test('Live menu exposes Markdown on the clicked row without changing the document', async t => {
  const view = editor(t, true);
  await Promise.resolve();
  assert.equal(rightClick(view.dom.querySelector('td:last-child')), false);
  Array.from(menu().children).find(button => button.textContent === 'Edit table as Markdown').click();
  assert.equal(view.state.doc.lineAt(view.state.selection.main.head).number, 5);
  assert.equal(view.dom.querySelector('.cm-lp-table'), null);
  assert.equal(view.state.doc.toString(), source);
});
