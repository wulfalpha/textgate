import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { askCommand } from './command-palette.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function fixture(t) {
  const dom = new JSDOM(html);
  t.after(() => dom.window.close());
  const { document, Event, KeyboardEvent } = dom.window;
  const get = id => document.getElementById(id);
  const dialog = get('dhd-dialog'), input = get('dhd-input');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const type = value => { input.value = value; input.dispatchEvent(new Event('input')); };
  const key = (key, options) => input.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, ...options }));
  const active = () => get(input.getAttribute('aria-activedescendant'));
  return { document, dialog, input, get, type, key, active, Event };
}

test('keyboard navigation wraps, skips disabled options and keeps combobox focus', async t => {
  const { document, input, get, key, active, dialog } = fixture(t);
  get('new-note').disabled = true;
  const result = askCommand(document);
  assert.equal(document.activeElement, input);
  assert.equal(get('dhd-status').textContent, '20 commands');
  assert.equal(active().id, 'dhd-option-new');
  assert.equal(get('dhd-option-view-live').getAttribute('aria-checked'), 'true');
  assert.equal(get('dhd-option-save').querySelector('small').textContent, 'Ctrl+S');
  key('ArrowUp');
  assert.equal(active().id, 'dhd-option-shortcuts');
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(active().id, 'dhd-option-open');
  assert.equal(document.querySelectorAll('#dhd-results [aria-selected=true]').length, 1);
  assert.equal(document.activeElement, input);
  key('Enter');
  assert.equal(await result, 'open');
  assert.equal(dialog.open, false);
});

test('empty and unavailable results clear stale selection and cannot run', async t => {
  const { document, input, get, key, type, dialog } = fixture(t);
  get('toggle-preview').disabled = true;
  const result = askCommand(document);
  type('xyzzy');
  assert.equal(get('dhd-status').textContent, 'No matching commands');
  assert.equal(input.hasAttribute('aria-activedescendant'), false);
  key('Enter');
  type('split view');
  const row = get('dhd-option-toggle-preview');
  assert.match(row.textContent, /Requires Source mode/);
  assert.equal(row.getAttribute('aria-disabled'), 'true');
  assert.equal(input.hasAttribute('aria-activedescendant'), false);
  row.click();
  key('ArrowDown');
  key('Enter');
  assert.equal(dialog.open, true);
  type('save');
  get('dhd-option-save-as').querySelector('small').click();
  assert.equal(await result, 'save-as');
});

test('composition, repeat and ordinary editing keys do not submit commands', async t => {
  const { document, dialog, key, type } = fixture(t);
  const result = askCommand(document);
  type('colors');
  assert.equal(key('Enter', { isComposing: true }), true);
  assert.equal(key('Escape', { isComposing: true }), true);
  assert.equal(key('ArrowLeft'), true);
  key('Enter', { repeat: true });
  assert.equal(dialog.open, true);
  key('Enter');
  assert.equal(await result, 'theme-info');
});

test('cancel restores focus and reopening discards the query and stale close events', async t => {
  const { document, dialog, input, get, key, type, Event } = fixture(t);
  const editor = document.createElement('textarea');
  document.body.append(editor);
  editor.value = 'draft';
  editor.focus();
  editor.setSelectionRange(1, 4);
  const result = askCommand(document);
  type('save');
  assert.equal(await askCommand(document), null);
  key('Escape');
  assert.equal(await result, null);
  assert.equal(document.activeElement, editor);
  assert.deepEqual([editor.selectionStart, editor.selectionEnd], [1, 4]);
  const next = askCommand(document);
  dialog.dispatchEvent(new Event('close'));
  assert.equal(input.value, '');
  assert.equal(dialog.open, true);
  get('dhd-cancel').click();
  assert.equal(await next, null);
  get('theme-dialog').open = true;
  assert.equal(await askCommand(document), null);
  assert.equal(dialog.open, false);
});

test('native cancellation returns to the closed menu summary', async t => {
  const { document, dialog, get, Event } = fixture(t);
  const group = get('view-live').closest('details');
  group.open = true;
  get('view-live').focus();
  const result = askCommand(document);
  group.open = false;
  dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  assert.equal(await result, null);
  assert.equal(document.activeElement, group.querySelector('summary'));
});

test('DHD searches contextual commands and returns the selected action ID', async t => {
  const { document, type, key, active } = fixture(t);
  const result = askCommand(document, [{ id: 'table-align-left', label: 'Table column 2 · Align left', checked: false }]);
  type('align left');
  assert.match(active().textContent, /Table column 2/);
  key('Enter');
  assert.equal(await result, 'table-align-left');
});
