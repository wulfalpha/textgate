import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history, undo } from '@codemirror/commands';
import { installDom, closeDom } from './test-dom.js';
import { bytesToBase64, createImageDrop, extractImageFiles, formatImageMarkdown, localImageStamp, setupNativeImageDrop } from './image-drop.js';

const dom = installDom();
test.after(() => closeDom(dom));

test('formatImageMarkdown wraps paths with spaces and sanitizes alt brackets', () => {
  assert.equal(formatImageMarkdown('shot.png', 'Screenshot'), '![Screenshot](shot.png)');
  assert.equal(formatImageMarkdown('My Shot (1).png', 'My [Shot]'), '![My  Shot](<My Shot (1).png>)');
  assert.match(localImageStamp(new Date(2026, 11, 29, 14, 5, 9)), /^image-20261229-140509$/);
  assert.equal(bytesToBase64(new Uint8Array([137, 80, 78, 71])), 'iVBORw==');
});

test('extractImageFiles keeps supported images, handles WebKitGTK empty file.type, and ignores SVG or plain text', () => {
  const png = { name: 'a.png', type: 'image/png' };
  const svg = { name: 'b.svg', type: 'image/svg+xml' };
  const txt = { name: 'c.txt', type: 'text/plain' };
  assert.deepEqual(extractImageFiles({ files: [png, svg, txt] }).map((e) => e.file), [png]);

  // WebKitGTK clipboard bitmaps often put MIME on item.type with empty file.type/name.
  const bitmap = { name: '', type: '' };
  const extracted = extractImageFiles({
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => bitmap }],
    files: [],
  });
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].file, bitmap);
  assert.equal(extracted[0].type, 'image/png');
});

test('pasting a PNG saves via backend, inserts Markdown, and supports undo', async () => {
  const calls = [];
  const savedEvents = [];
  const pending = [];
  const ext = createImageDrop({
    isTauri: () => true,
    run: (action) => { const p = action(); pending.push(p); return p; },
    saveImage: async (payload) => {
      calls.push(payload);
      return { relative: 'My Photo.png', alt: 'My Photo', path: '/notes/My Photo.png' };
    },
    onSaved: (items) => savedEvents.push(items),
  });
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: 'Hello ', selection: { anchor: 6 }, extensions: [history(), ext] }),
  });
  const file = {
    name: 'My Photo.png',
    type: 'image/png',
    arrayBuffer: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer,
  };
  const event = new window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files: [file] } });
  view.contentDOM.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  await Promise.all(pending);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].data, 'iVBORw==');
  assert.equal(calls[0].name, 'My Photo.png');
  assert.equal(view.state.doc.toString(), 'Hello ![My Photo](<My Photo.png>)');
  assert.equal(savedEvents.length, 1);
  assert.ok(undo(view));
  assert.equal(view.state.doc.toString(), 'Hello ');
  view.destroy();
});

test('browser-only mode reports a helpful message instead of pasting raw binary', () => {
  const errors = [];
  const ext = createImageDrop({ isTauri: () => false, run: assert.fail, saveImage: assert.fail, onError: (m) => errors.push(m) });
  const view = new EditorView({ parent: document.body, state: EditorState.create({ doc: 'Hi', extensions: [ext] }) });
  const event = new window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files: [{ name: 'a.png', type: 'image/png' }] } });
  view.contentDOM.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.match(errors[0], /desktop app/);
  view.destroy();
});

test('native Tauri image-drop event imports by token and inserts at drop position or cursor', async () => {
  let listener;
  const tokens = [];
  const pending = [];
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: 'Before ', selection: { anchor: 7 }, extensions: [history()] }),
  });
  view.posAtCoords = ({ x }) => (x >= 0 ? 7 : null);
  await setupNativeImageDrop({
    desktop: true,
    listen: async (name, cb) => { assert.equal(name, 'image-drop'); listener = cb; return () => {}; },
    view,
    run: (action) => { const p = action(); pending.push(p); return p; },
    importDropped: async (token) => {
      tokens.push(token);
      return [{ relative: 'Dropped.jpg', alt: 'Dropped', path: '/notes/Dropped.jpg' }];
    },
  });
  listener({ payload: { token: 'drop-1', count: 1, x: 10, y: 10 } });
  await Promise.all(pending);
  assert.deepEqual(tokens, ['drop-1']);
  assert.equal(view.state.doc.toString(), 'Before ![Dropped](Dropped.jpg)');

  // Missing coordinates fall back to the active cursor position.
  listener({ payload: { token: 'drop-2', count: 1 } });
  await Promise.all(pending);
  assert.deepEqual(tokens, ['drop-1', 'drop-2']);
  assert.equal(view.state.doc.toString(), 'Before ![Dropped](Dropped.jpg)![Dropped](Dropped.jpg)');
  view.destroy();
});
