import { readFileSync } from 'node:fs';
import { vim, getCM, Vim } from '@replit/codemirror-vim';
import { defineVimFileCommands } from './vim-commands.js';
import { tableCommands } from './table-menu.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorView } from '@codemirror/view';
import { history, undo, redo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { Marked } from 'marked';
import { installDom, closeDom } from './test-dom.js';
import { livePreview } from './live-preview.js';
import { cellPosition, cellRange, isCellFocused, toggleCellInline } from './live-table.js';
import { undoDepth } from '@codemirror/commands';

const dom = installDom();
test.after(() => closeDom(dom));
const source = 'Start\n\n| Name | Link |\n| --- | --- |\n| **one** | [two](https://example.org) |\n|   | a\\|b |\n\nEnd';
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function make(t, doc = source, useVim = false) {
  const parser = new Marked();
  const render = async text => {
    const template = document.createElement('template');
    template.innerHTML = parser.parse(text);
    return template.content;
  };
  const view = new EditorView({ parent: document.body, doc, extensions: [
    useVim ? vim() : [], markdown({ base: markdownLanguage }), history(), livePreview({ render }),
  ] });
  t.after(() => view.destroy());
  // The initial Markdown parse can yield before reaching the table.
  for (let i = 0; i < 100 && !view.dom.querySelector('td'); i++) await tick();
  return view;
}
function click(view, index) {
  view.dom.querySelectorAll('th,td')[index].dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  return view.dom.querySelector('textarea');
}
function key(input, key, options = {}) {
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
}
function change(input, text) {
  input.value = text;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

test('editing stays focused, preserves siblings, saves immediately and supports undo', async t => {
  const view = await make(t);
  const input = click(view, 2);
  assert.equal(input.value, '**one**');
  assert.equal(view.dom.querySelector('td a').textContent, 'two');
  change(input, '**ones**');
  assert.equal(document.activeElement, input);
  change(input, '**three**');
  assert.equal(view.state.doc.toString(), source.replace('one', 'three'));
  key(input, 'Escape');
  await tick();
  assert.equal(view.dom.querySelector('textarea'), null);
  assert.equal(view.dom.querySelector('strong').textContent, 'three');
  assert.ok(undo(view));
  assert.equal(view.state.doc.toString(), source);
  assert.ok(redo(view));
  assert.equal(view.state.doc.toString(), source.replace('one', 'three'));
});

test('navigate across header, empty and escaped cells without editing', async t => {
  const view = await make(t);
  const field = () => view.dom.querySelector('textarea');
  key(click(view, 1), 'Tab');
  assert.equal(field().value, '**one**');
  key(field(), 'Tab', { shiftKey: true });
  assert.equal(field().value, 'Link');
  key(field(), 'ArrowDown');
  assert.equal(field().value, '[two](https://example.org)');
  assert.equal(cellPosition(field()), source.indexOf('[two]'));
  key(field(), 'Tab');
  assert.equal(field().value, '');
  key(field(), 'ArrowRight');
  assert.equal(field().value, 'a\\|b');
  key(field(), 'Enter');
  assert.equal(view.state.doc.toString(), source);
});

test('paste into an empty cell keeps pipes and line breaks inside the row', async t => {
  const view = await make(t);
  const input = click(view, 4);
  change(input, 'a|b\nc');
  assert.equal(view.state.doc.toString(), source.replace('|   |', '| a\\|b c  |'));
  key(input, 'Tab');
  assert.equal(view.dom.querySelector('textarea').value, 'a\\|b');
});

test('fast edits in adjacent cells both render, and undo separates the two edits', async t => {
  const view = await make(t);
  const input = click(view, 2);
  change(input, '**first**');
  key(input, 'Tab');
  const next = view.dom.querySelector('textarea');
  change(next, '*second*');
  key(next, 'Enter');
  await tick();
  assert.equal(view.dom.querySelector('strong').textContent, 'first');
  assert.equal(view.dom.querySelector('em').textContent, 'second');
  assert.ok(undo(view));
  assert.equal(view.state.doc.toString(), source.replace('one', 'first'));
});

test('emptying unbordered edge cells keeps the table structure intact', async t => {
  const view = await make(t, 'Start\n\nA | B\n--- | ---\none | two\n\nEnd');
  const input = click(view, 2);
  change(input, '');
  key(input, 'Tab');
  const next = view.dom.querySelector('textarea');
  assert.equal(next.value, 'two');
  change(next, '');
  key(next, 'Escape');
  await tick();
  assert.equal(view.dom.querySelectorAll('td').length, 2);
  assert.equal(view.state.doc.line(5).text, '|  |  |');
});

test('opening a padded header leaves the source alone and edits preserve spacing', async t => {
  const doc = source.replace('Name', 'Name' + ' '.repeat(250));
  const view = await make(t, doc);
  const input = click(view, 0);
  assert.equal(input.value, 'Name');
  assert.equal(view.state.doc.toString(), doc);
  change(input, 'Product');
  assert.equal(view.state.doc.toString(), doc.replace('Name', 'Product'));
  key(input, 'z', { ctrlKey: true });
  assert.equal(view.state.doc.toString(), doc);
});

function vimKeys(editor, ...keys) {
  for (const k of keys) key(editor.contentDOM, k);
}
const words = source.replace('**one**', 'red blue');
async function openVim(t) {
  const view = await make(t, words, true);
  click(view, 2);
  const inner = EditorView.findFromDOM(view.dom.querySelector('td .cm-content'));
  return { view, inner };
}

test('Vim cell Insert mode restores the caret while the document stays in Normal mode', async t => {
  const { view, inner } = await openVim(t);
  const style = document.createElement('style');
  style.textContent = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
  document.head.append(style);
  t.after(() => style.remove());
  const caret = () => window.getComputedStyle(inner.dom.querySelector('.cm-line')).caretColor;
  for (const command of ['A', 'i', 'a']) {
    vimKeys(inner, command);
    assert.ok(view.scrollDOM.classList.contains('cm-vimMode'));
    assert.equal(caret(), 'var(--tg-text)');
    vimKeys(inner, 'Escape');
    assert.notEqual(caret(), 'var(--tg-text)');
  }
});

test('Vim dw and dd stop at the cell and the document history restores the text', async t => {
  const { view, inner } = await openVim(t);
  vimKeys(inner, 'd', 'w');
  assert.equal(inner.state.doc.toString(), 'blue');
  assert.equal(view.state.doc.toString(), words.replace('red blue', 'blue'));
  vimKeys(inner, 'd', 'd');
  assert.equal(view.state.doc.toString(), words.replace('red blue', ''));
  assert.ok(view.dom.querySelector('td a'));
  vimKeys(inner, 'u');
  assert.equal(view.state.doc.toString(), words.replace('red blue', 'blue'));
  vimKeys(inner, 'Escape');
  assert.equal(view.dom.querySelector('.cm-lp-cell'), null);
});

test('Vim Escape leaves Insert first and Tab moves between real cell editors', async t => {
  const { view, inner } = await openVim(t);
  vimKeys(inner, 'i');
  assert.ok(getCM(inner).state.vim.insertMode);
  assert.ok(inner.dom.classList.contains('cm-lp-cell'));
  assert.equal(cellPosition(document.activeElement), words.indexOf('red blue'));
  inner.dispatch({ changes: { from: 0, insert: 'a|b\n' } });
  assert.equal(view.state.doc.toString(), words.replace('red blue', 'a\\|b red blue'));
  vimKeys(inner, 'Escape');
  assert.equal(document.activeElement, inner.contentDOM);
  vimKeys(inner, 'Tab');
  const next = EditorView.findFromDOM(view.dom.querySelector('td .cm-content'));
  assert.equal(next.state.doc.toString(), '[two](https://example.org)');
  vimKeys(next, 'Escape');
  assert.equal(view.dom.querySelector('.cm-lp-cell'), null);
});

test('Vim dd in exposed table Markdown removes exactly the row', async t => {
  const { view, inner } = await openVim(t);
  const pos = cellPosition(inner.contentDOM);
  tableCommands(view, pos).find(action => action.id === 'table-source').execute();
  assert.equal(view.dom.querySelector('.cm-lp-table'), null);
  vimKeys(view, 'd', 'd');
  assert.equal(view.state.doc.toString(), words.replace(/^\| red blue.*\n/m, ''));
  assert.ok(undo(view));
  assert.equal(view.state.doc.toString(), words);
});

test('a long link shifting another cell under the pointer does not expose the table', async t => {
  const doc = source.replace('https://example.org', 'https://example.org/' + 'x'.repeat(340));
  for (const useVim of [false, true]) {
    const view = await make(t, doc, useVim);
    const table = view.dom.querySelector('table');
    const headers = [...table.rows[0].cells];
    headers.forEach((header, i) => { header.getBoundingClientRect = () => ({ width: i ? 300 : 100 }); });
    view.dom.querySelector('td a').dispatchEvent(new window.MouseEvent('mousedown',
      { bubbles: true, cancelable: true, clientX: 250, clientY: 120 }));
    view.dom.querySelector('td').dispatchEvent(new window.MouseEvent('mouseup',
      { bubbles: true, clientX: 252, clientY: 120 }));
    await tick();
    assert.ok(view.dom.querySelector('td .cm-lp-cell'));
    assert.ok(view.dom.querySelector('td strong'));
    assert.equal(table.style.tableLayout, 'fixed');
    assert.deepEqual(headers.map(header => header.style.width), ['25%', '75%']);
    view.dom.querySelector('.cm-lp-cell').dispatchEvent(new window.FocusEvent('focusout',
      { bubbles: true, relatedTarget: document.body }));
    view.focus();
    await tick();
    assert.equal(table.style.tableLayout, '');
    assert.deepEqual(headers.map(header => header.style.width), ['', '']);
    assert.equal(view.state.doc.toString(), doc);
  }
});

test('dragging across rendered cells exposes and selects source without changing text', async t => {
  const view = await make(t);
  click(view, 2);
  view.dom.querySelector('td a').dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 100 }));
  assert.equal(view.dom.querySelector('.cm-lp-table'), null);
  assert.equal(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to), '**one** | [two](https://example.org)');
  assert.equal(view.state.doc.toString(), source);
});

test('table visual selections respect the inner cell and table boundaries', async t => {
  for (const [keys, expected] of [
    ['vic', 'red blue'], ['vac', ' red blue '],
    ['vit', words.split('\n').slice(4, 6).join('\n')], ['vat', words.split('\n').slice(2, 6).join('\n')],
  ]) {
    const { view, inner } = await openVim(t);
    vimKeys(inner, ...keys);
    const target = keys === 'vic' ? inner : view;
    const { from, to } = target.state.selection.main;
    assert.equal(target.state.sliceDoc(from, to), expected, keys);
    assert.equal(view.state.doc.toString(), words);
    assert.equal(getCM(target).state.vim.visualMode, true);
  }
});

test('Vim cell motions cross boundaries without swallowing operator motions', async t => {
  const { view, inner } = await openVim(t);
  vimKeys(inner, 'd', 'l');
  assert.equal(inner.state.doc.toString(), 'ed blue');
  vimKeys(inner, 'j');
  assert.equal(view.dom.querySelectorAll('td')[2].querySelector('.cm-content'), document.activeElement);
  key(document.activeElement, 'Tab', { shiftKey: true });
  assert.equal(view.dom.querySelectorAll('td')[1].querySelector('.cm-content'), document.activeElement);
});

test('Vim :w in a cell saves the complete note including the latest edit', async t => {
  const { view, inner } = await openVim(t);
  let saved;
  defineVimFileCommands(Vim, {
    run: action => action(), save: () => { saved = view.state.doc.toString(); return true; },
  });
  vimKeys(inner, 'd', 'w', ':');
  await tick();
  const prompt = inner.dom.querySelector('.cm-vim-panel input');
  assert.ok(prompt);
  prompt.value = 'w';
  key(prompt, 'Enter', { keyCode: 13 });
  await tick();
  assert.equal(saved, words.replace('red blue', 'blue'));
});

test('Vim table objects work from exposed Markdown and leave normal tag selection elsewhere', async t => {
  const view = await make(t, words.replace('Start', '<b>outside</b>'), true);
  view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('red blue') } });
  view.focus();
  vimKeys(view, 'v', 'i', 'c');
  const selected = () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
  assert.equal(selected(), 'red blue');
  vimKeys(view, 'Escape');
  view.dispatch({ selection: { anchor: 5 } });
  vimKeys(view, 'v', 'i', 't');
  // The Vim adapter's tag support depends on the Markdown language tree.
  // Compare the same keys in a plain editor without our Live extension.
  const plain = new EditorView({ parent: document.body, doc: view.state.doc,
    extensions: [vim(), markdown({ base: markdownLanguage })] });
  t.after(() => plain.destroy());
  plain.dispatch({ selection: { anchor: 5 } });
  plain.focus();
  vimKeys(plain, 'v', 'i', 't');
  const { from, to } = plain.state.selection.main;
  assert.equal(selected(), plain.state.sliceDoc(from, to));
});

test('Vim cell undo restores unbordered rows byte-for-byte and shares outer document history', async t => {
  const doc = 'Start\n\nA | B\n--- | ---\nred blue | two\n\nEnd';
  const view = await make(t, doc, true);
  click(view, 2);
  const inner = EditorView.findFromDOM(view.dom.querySelector('td .cm-content'));
  vimKeys(inner, 'd', 'w');
  assert.equal(view.state.doc.toString(), doc.replace('red blue', 'blue'));
  vimKeys(inner, 'd', 'd');
  assert.equal(view.state.doc.toString(), doc.replace('red blue | two', '|  | two'));
  // First u genuinely undoes dd on the outer document, removing the protective "| ".
  vimKeys(inner, 'u');
  assert.equal(view.state.doc.toString(), doc.replace('red blue', 'blue'));
  // Second u restores the original unbordered row cleanly with zero history left.
  vimKeys(inner, 'u');
  assert.equal(view.state.doc.toString(), doc);
  assert.equal(undoDepth(view.state), 0);
  // Ctrl+R redoes dw cleanly onto the outer document as well.
  key(inner.contentDOM, 'r', { ctrlKey: true });
  assert.equal(view.state.doc.toString(), doc.replace('red blue', 'blue'));
  vimKeys(inner, 'Escape');
  assert.ok(undo(view));
  assert.equal(view.state.doc.toString(), doc);
});

test('inline formatting and Ctrl+B/I act on the active Live table cell, never the outer cursor', async t => {
  const view = await make(t);
  // Place outer cursor in "Start" before opening a cell.
  view.dispatch({ selection: { anchor: 0, head: 5 } });
  const input = click(view, 0);
  assert.equal(isCellFocused(input), true);
  input.setSelectionRange(0, 4);
  key(input, 'b', { ctrlKey: true });
  assert.equal(input.value, '**Name**');
  assert.equal(view.state.doc.toString(), source.replace('| Name |', '| **Name** |'));
  assert.equal(document.activeElement, input);
  // Toggling again unwraps the markers inside the cell.
  assert.equal(toggleCellInline(input, 'bold'), true);
  assert.equal(input.value, 'Name');
  assert.equal(view.state.doc.toString(), source);

  // cellRange locates exact source offsets for a rendered cell in the table.
  key(input, 'Escape');
  await tick();
  const root = view.dom.querySelector('.cm-lp-table');
  const cell = root.querySelectorAll('th, td')[3];
  const bounds = cellRange(view, root, cell);
  assert.equal(view.state.sliceDoc(bounds.from, bounds.to), '[two](https://example.org)');
});

test('tables inside blockquotes edit in place and vit on header-only tables clears Vim keyBuffer', async t => {
  const quoted = 'Start\n\n> | Name | Value |\n> | --- | --- |\n> | alpha | beta |\n\nEnd';
  const view = await make(t, quoted);
  const input = click(view, 2);
  assert.ok(input);
  assert.equal(input.value, 'alpha');
  change(input, 'gamma');
  assert.equal(view.state.doc.toString(), quoted.replace('alpha', 'gamma'));

  const headerOnly = 'Start\n\n| Name | Value |\n| --- | --- |\n\nEnd';
  const vimView = await make(t, headerOnly, true);
  click(vimView, 0);
  const inner = EditorView.findFromDOM(vimView.dom.querySelector('th .cm-content'));
  vimKeys(inner, 'v', 'i', 't');
  assert.deepEqual(getCM(inner).state.vim.inputState.keyBuffer, []);
});
