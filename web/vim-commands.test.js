import test from 'node:test';
import assert from 'node:assert/strict';
import { closeDom, installDom } from './test-dom.js';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { vim, getCM, Vim } from '@replit/codemirror-vim';
import { defineVimFileCommands } from './vim-commands.js';
import { vimSearchMessages } from './vim-messages.js';

const dom = installDom();
test.after(() => closeDom(dom));

// One set of definitions, as in the app; each test swaps the behaviour behind it.
let app;
defineVimFileCommands(Vim, {
  run: (action) => app.run(action),
  save: () => app.save(), saveAs: () => app.saveAs(),
  isDirty: () => app.dirty, close: () => app.close(),
  writeClose: () => app.writeClose ? app.writeClose() : app.save().then((ok) => ok && app.close()),
  message: (text) => app.message(text),
  tabs: {
    step: (offset) => app.calls.push(`step ${offset}`), go: (position) => app.calls.push(`go ${position}`),
    add: () => app.calls.push('add'), anyDirty: () => app.anyDirty, closeAll: async () => { app.calls.push('closeAll'); },
  },
});

function setup({ dirty = false, saved = true, anyDirty = dirty } = {}) {
  const calls = [];
  const pending = [];
  app = {
    calls, dirty, anyDirty,
    run: (action) => { pending.push(action()); },
    save: async () => { calls.push('save'); return saved; },
    saveAs: async () => { calls.push('saveAs'); return saved; },
    close: async () => { calls.push('close'); },
    message: (text) => calls.push(`message: ${text}`),
  };
  const view = new EditorView({ parent: document.body, state: EditorState.create({ doc: 'text', extensions: [vim(), vimSearchMessages] }) });
  const ex = async (input) => { Vim.handleEx(getCM(view), input); await Promise.all(pending); };
  const keys = (input) => { for (const key of input) Vim.handleKey(getCM(view), key, 'user'); };
  return { calls, ex, keys, view, done: () => view.destroy() };
}

test('/ searches the current note by regex in Normal mode and stays literal in Insert mode', () => {
  const { calls, keys, view, done } = setup();
  keys('/');
  const input = view.dom.querySelector('.cm-vim-panel input');
  input.value = 'x.';
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
  assert.equal(view.state.selection.main.head, 2);
  assert.equal(view.state.doc.toString(), 'text');
  keys('i');
  assert.equal(getCM(view).state.vim.insertMode, true);
  // Unhandled printable keys go to CodeMirror's normal text input in Insert mode.
  assert.equal(Vim.findKey(getCM(view), '/', 'user'), undefined);
  assert.deepEqual(calls, []);
  done();
});

test(':w and :write save; :w! saves too', async () => {
  for (const input of ['w', 'write', 'w!']) {
    const { calls, ex, done } = setup({ dirty: true });
    await ex(input);
    assert.deepEqual(calls, ['save'], input);
    done();
  }
});

test(':saveas chooses a new file', async () => {
  const { calls, ex, done } = setup();
  await ex('sav');
  assert.deepEqual(calls, ['saveAs']);
  done();
});

test(':wq, :x and :wq! save then close', async () => {
  for (const input of ['wq', 'x', 'xit', 'wq!']) {
    const { calls, ex, done } = setup({ dirty: true });
    await ex(input);
    assert.deepEqual(calls, ['save', 'close'], input);
    done();
  }
});

test(':wq stays open when the save is cancelled or refused', async () => {
  const { calls, ex, done } = setup({ dirty: true, saved: false });
  await ex('wq');
  assert.deepEqual(calls, ['save']);
  done();
});

test(':q closes a clean tab', async () => {
  for (const input of ['q', 'quit', 'tabclose', 'tabc']) {
    const { calls, ex, done } = setup();
    await ex(input);
    assert.deepEqual(calls, ['close'], input);
    done();
  }
});

test(':q refuses unsaved changes with E37; :q! discards them', async () => {
  const refused = setup({ dirty: true });
  await refused.ex('q');
  assert.deepEqual(refused.calls, ['message: E37: No write since last change (add ! to override)']);
  refused.done();
  for (const input of ['q!', 'quit!', 'tabc!']) {
    const { calls, ex, done } = setup({ dirty: true });
    await ex(input);
    assert.deepEqual(calls, ['close'], input);
    done();
  }
});

test(':qa closes every tab, refusing with E37 if any has unsaved changes', async () => {
  const clean = setup();
  await clean.ex('qa');
  assert.deepEqual(clean.calls, ['closeAll']);
  clean.done();
  // The current tab is saved, but another one is not.
  const refused = setup({ dirty: false, anyDirty: true });
  await refused.ex('qall');
  assert.deepEqual(refused.calls, ['message: E37: No write since last change (add ! to override)']);
  refused.done();
  const forced = setup({ anyDirty: true });
  await forced.ex('qa!');
  assert.deepEqual(forced.calls, ['closeAll']);
  forced.done();
});

test('gt, gT and the :tab commands switch, open and count tabs as in Vim', async () => {
  const { calls, ex, keys, done } = setup();
  keys('gt'); keys('3gt'); keys('gT'); keys('2gT');
  await ex('tabnext'); await ex('tabn 2'); await ex('tabprevious'); await ex('tabp 3'); await ex('tabN');
  await ex('tabnew'); await ex('tabe');
  assert.deepEqual(calls, ['step 1', 'go 3', 'step -1', 'step -2', 'step 1', 'go 2', 'step -1', 'step -3', 'step -1', 'add', 'add']);
  await ex('tabe other.md');
  assert.match(calls.at(-1), /^message: :tabedit takes no file name/);
  done();
});

test('file names are not accepted by :w or :wq', async () => {
  const { calls, ex, done } = setup({ dirty: true });
  await ex('w other.md');
  await ex('wq other.md');
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.startsWith('message: ')));
  done();
});

test(':%s replaces regex captures across lines alongside :saveas', async () => {
  const view = new EditorView({ parent: document.body, state: EditorState.create({ doc: 'cat1 cat2\ncat3 dog', extensions: [vim(), vimSearchMessages] }) });
  assert.equal(Vim.getOption('pcre'), false);
  Vim.handleEx(getCM(view), String.raw`%s/cat\([0-9]\)/dog-\1/g`);
  assert.equal(view.state.doc.toString(), 'dog-1 dog-2\ndog-3 dog');
  // Dismiss the substitution message; its 15 s close timer would hold the test process open.
  const message = view.dom.querySelector('.cm-vim-message');
  message.click();
  assert.match(message.textContent, /Found 3 matches/);
  assert.doesNotMatch(message.textContent, /nopcre/);
  view.destroy();
});

test(':set pcre enables JavaScript regex captures', async () => {
  const { view, ex, done } = setup();
  try {
    await ex('set pcre');
    await ex('s/t(ex)t/[$1]/');
    view.dom.querySelector('.cm-vim-message').click();
    assert.equal(view.state.doc.toString(), '[ex]');
  } finally {
    await ex('set nopcre');
    done();
  }
});

test(':q rechecks dirty state if edits arrive before the runner executes', async () => {
  let queued;
  const env = setup({ dirty: false });
  app.run = (action) => { queued = action; };
  await env.ex('q');
  app.dirty = true;
  await queued();
  assert.deepEqual(env.calls, ['message: E37: No write since last change (add ! to override)']);
  env.done();
});
