import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { listCommands, searchCommands } from './commands.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function fixture(t) {
  const dom = new JSDOM(html);
  t.after(() => dom.window.close());
  return dom.window.document;
}

const ids = commands => commands.map(command => command.id);

test('DHD lists the 20 approved menu actions once each in menu order', t => {
  const document = fixture(t);
  document.getElementById('menubar').hidden = true;
  const preview = document.createElement('article');
  preview.innerHTML = '<button id="save">Impostor</button>';
  document.body.prepend(preview);
  const commands = listCommands(document);
  assert.deepEqual(ids(commands), [
    'new', 'new-note', 'open', 'open-folder', 'quick-search', 'save', 'save-as',
    'search-folder', 'find', 'view-live', 'view-source', 'toggle-preview',
    'toggle-outline', 'view-files', 'view-outline', 'view-backlinks',
    'view-link-health', 'vim', 'theme-info', 'shortcuts',
  ]);
  assert.deepEqual(commands.find(c => c.id === 'save'), {
    id: 'save', label: 'Save', shortcut: 'CmdOrCtrl+S', checked: null, disabledReason: null,
  });
  assert.deepEqual(ids(searchCommands(commands, '  ')), ids(commands));
});

test('fresh snapshots follow menu changes and keep disabled matches discoverable', t => {
  const document = fixture(t);
  const button = document.getElementById('toggle-preview');
  button.disabled = true;
  const [preview] = searchCommands(listCommands(document), 'preview');
  assert.equal(preview.disabledReason, 'Requires Source mode');
  assert.equal(preview.checked, true);
  assert.equal(preview.shortcut, null);
  button.disabled = false;
  button.setAttribute('aria-pressed', 'false');
  button.textContent = 'Show preview';
  button.dataset.shortcut = 'CmdOrCtrl+1';
  assert.deepEqual(searchCommands(listCommands(document), 'split view'), [{
    id: 'toggle-preview', label: 'Show preview', shortcut: 'CmdOrCtrl+1',
    checked: false, disabledReason: null,
  }]);
});

test('search ignores case, surrounding spaces and ellipses, preserving ties', t => {
  const commands = listCommands(fixture(t));
  const match = query => ids(searchCommands(commands, query));
  assert.deepEqual(match('  SaVe '), ['save', 'save-as']);
  assert.deepEqual(match(' SAVE AS... '), ['save-as']);
  assert.deepEqual(match('Themes…'), ['theme-info']);
  assert.deepEqual(match('colors'), ['theme-info']);
  assert.deepEqual(match('NOTE id'), ['quick-search']);
  assert.deepEqual(match('keybindings'), ['vim', 'shortcuts']);
  assert.deepEqual(match('search'), ['search-folder', 'quick-search']);
  assert.deepEqual(match('.*'), []);
});

test('exact, prefix, substring and alias matches rank independently of input order', () => {
  const commands = [
    { id: 'save-as', label: 'Duplicate' },
    { id: 'save', label: 'Quick save' },
    { id: 'new', label: 'Save new' },
    { id: 'open', label: 'Save…' },
  ];
  assert.deepEqual(ids(searchCommands(commands, 'save')), ['open', 'new', 'save', 'save-as']);
});
