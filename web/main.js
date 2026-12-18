import { setupThemes } from './themes.js';
import { setupMenus } from './menus.js';
import { createAppKeys } from './app-keys.js';
import { askQuickSearch } from './quick-search.js';
import { captureSearch, openSearchMatch } from './full-text-search.js';
import packageInfo from '../package.json' with { type: 'json' };
import { syntaxHighlighting } from '@codemirror/language';
import { fencedLanguage } from './source-language.js';
import { indentWithTab, undo, redo, undoDepth, redoDepth } from '@codemirror/commands';
import { openSearchPanel } from '@codemirror/search';
import { classHighlighter, tagHighlighter, tags } from '@lezer/highlight';
import { basicSetup } from 'codemirror';
import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { vim, getCM, Vim } from '@replit/codemirror-vim';
import { fullHeightVimCursor } from './vim-cursor.js';
import { readVimEnabled, storeVimEnabled } from './vim-preference.js';
import { defineVimFileCommands } from './vim-commands.js';
import { spellcheck, readSpellcheck, storeSpellcheck } from './spellcheck.js';
import createDOMPurify from 'dompurify';
import { listen } from '@tauri-apps/api/event';
import { createDocumentOpener } from './document-opener.js';
import { setupExternalOpen } from './external-open.js';
import { isTauri, invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open, save, confirm, message as messageDialog } from '@tauri-apps/plugin-dialog';
import { createDocumentStore } from './document-store.js';
import { createTabs, fileName } from './tabs.js';
import { createTabBar } from './tab-bar.js';
import { createFileTree } from './file-tree.js';
import { setupSidebarWidth } from './sidebar-width.js';
import { createActionRunner } from './action-runner.js';
import { createSession } from './session.js';
import { wikiLinks, noteLinkAt } from './note-links.js';
import { noteIdCandidates } from './note-ids.js';
import { createLinkFollower } from './link-follower.js';
import { askName } from './name-dialog.js';
import { createNoteRename } from './note-rename.js';
import { createWorkspacePanels } from './workspace-panels.js';
import { createDiskMonitor } from './disk-monitor.js';
import { createDiskSync } from './disk-sync.js';
import { encodeDocument, defaultFormat, lineEndingLabel, documentFormat, preserveDocumentFormat, sameDocumentFormat, normalizeLineEndings, snapshotDocument } from './document-format.js';
import { createRenderer } from './markdown.js';
import { createDocumentDetails, updateOutline, detailsDelay, largeDocument } from './document-details.js';
import { livePreview } from './live-preview.js';
import { relativeLineNumbers } from './line-numbers.js';
import { lineEndingMarkers, readShowLineEndings, storeShowLineEndings } from './line-endings.js';
import { createZoom } from './zoom.js';
import { textDirection } from './text-direction.js';
import * as format from './markdown-commands.js';
const DOMPurify = createDOMPurify(window);
const render = createRenderer({ desktop: isTauri(), invoke, purifier: DOMPurify,
  imageDocument: () => tabs.active?.file.id() ?? null });
const documents = createDocumentStore({ invoke, confirmOverwrite: (destination, missing) => confirm(
  missing
    ? `The file was deleted or moved outside Textgate:\n${destination}\n\nRecreate it with your editor contents?`
    : `The file changed outside Textgate:\n${destination}\n\nOverwrite it with your editor contents? Cancel keeps both versions unchanged; use Save As to keep a separate copy.`,
  { title: 'File changed on disk', kind: 'warning', okLabel: missing ? 'Recreate' : 'Overwrite', cancelLabel: 'Cancel' },
) });
// Each tab holds its path, its Rust document handle and the version last opened
// or saved. The shown tab's editor state lives in the view; others keep theirs.
const tabs = createTabs();

const $ = (id) => document.getElementById(id);
const initial = '# Welcome to Textgate\n\nA quiet place to write Markdown.\n\n## Start writing\n\nOpen a document or create a new one. Your preview updates as you type.\n\n- **Bold**, *italic*, and ~~strikethrough~~\n- Keyboard-friendly editing\n- Optional Vim keybindings\n- [x] Your Markdown is never rewritten\n\n## Tables\n\n| Feature | Status |\n| --- | --- |\n| Live preview | Ready |\n| GFM tables | Ready |\n\n```rust\nfn main() {\n    println!("Hello, Textgate!");\n}\n```\n';
let relativeNumbers = false;
const storage = (() => { try { return window.localStorage; } catch { return null; } })();
let vimEnabled = readVimEnabled(storage);
let spellchecking = readSpellcheck(storage);
let showLineEndings = readShowLineEndings(storage);
let mode = 'live';
let nativeMenus = null;
let title = '';
let detailsTimer = null;
let previewVersion = 0;
let previewRenderedDoc = null;
let previewBusy = false;
let previewPromise = null;
let sessionRecovery = null;
let diskMonitor = null;
let backlinks = null;
let linkHealth = null;
let watchWarning = '';
const details = createDocumentDetails();
const vimMode = new Compartment();
const numbersMode = new Compartment();
const spellcheckMode = new Compartment();
const lineEndingsMode = new Compartment();
const liveMode = new Compartment();
const filters = [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }];
const view = new EditorView({
  parent: $('editor'),
  state: EditorState.create({ doc: initial, extensions: extensions() }),
});
tabs.add({ path: null, file: documents.create(), savedDoc: view.state.doc, savedFormat: view.state.field(documentFormat) });
// Start ready to type. Platform spell checkers also begin checking an editable
// region only once it has focus.
view.focus();
const stateOf = (tab) => (tab === tabs.active ? view.state : tab.state);
// Cached per tab, so typing does not compare every open document each keystroke.
function dirty(tab = tabs.active) {
  // A file moved to the trash: its tab keeps the text until saved again.
  if (tab.deleted || tab.recovered || tab.missing) return true;
  const state = stateOf(tab);
  const memo = tab.dirtyMemo;
  if (memo?.state === state && memo.savedDoc === tab.savedDoc && memo.savedFormat === tab.savedFormat) return memo.value;
  const value = !state.doc.eq(tab.savedDoc) || !sameDocumentFormat(state.field(documentFormat), tab.savedFormat, state.doc);
  tab.dirtyMemo = { state, savedDoc: tab.savedDoc, savedFormat: tab.savedFormat, value };
  return value;
}
// A blank Untitled tab (including the welcome text) that a newly opened file replaces.
const pristine = (tab) => !tab.path && !dirty(tab);
const name = () => fileName(tabs.active.path);
const previewVisible = () => mode === 'source' && $('toggle-preview').getAttribute('aria-pressed') === 'true';

function refresh() {
  backlinks?.invalidate();
  linkHealth?.invalidate();
  refreshDiskWarning();
  updateEditorStatus();
  renderTabs();
  const changed = dirty();
  $('filename').textContent = name();
  // Screen readers ignore aria-label on a plain span; give them real text.
  $('dirty').replaceChildren(...(changed ? [Object.assign(document.createElement('span'), { textContent: '●', ariaHidden: 'true' }),
    Object.assign(document.createElement('span'), { className: 'visually-hidden', textContent: 'Unsaved changes' })] : []));
  const next = `${changed ? '• ' : ''}${name()} — Textgate`;
  if (next !== title) {
    title = document.title = next;
    if (isTauri()) getCurrentWindow().setTitle(title).catch(report);
  }
  // Outline, statistics and preview are derived views; batch them while typing.
  clearTimeout(detailsTimer);
  detailsTimer = setTimeout(refreshDetails, detailsDelay(view.state.doc.length));
  sessionRecovery?.schedule();
}
async function refreshDetails() {
  clearTimeout(detailsTimer);
  const doc = view.state.doc;
  // Preview need not wait for word counting or outline parsing.
  const preview = refreshPreview();
  try {
    const result = await details.get(doc);
    if (result && view.state.doc === doc) {
      updateOutline($('outline'), result.headings, (offset) => {
        view.dispatch({ selection: { anchor: offset }, effects: EditorView.scrollIntoView(offset, { y: 'center' }) });
        view.focus();
      });
      $('stats').textContent = `${result.words} words · ${doc.lines} lines · ${lineEndingLabel(view.state.field(documentFormat))}`;
    }
  } catch (error) { if (view.state.doc === doc) report(error); }
  return preview;
}
function previewNote(message) {
  $('preview-note').textContent = message;
  $('preview-note').hidden = !message;
}
function invalidateImageContext() {
  previewVersion++;
  previewRenderedDoc = null;
  if (mode === 'live') view.dispatch({ effects: liveMode.reconfigure(livePreview({ render: (source) => render(source) })) });
  refresh();
}
async function refreshPreview(force = false) {
  if (!previewVisible()) return;
  const doc = view.state.doc;
  if (!force && previewRenderedDoc === doc) { previewNote(''); return; }
  if (doc.length >= largeDocument && !force) {
    previewNote('Large document: preview updates on request. Choose Refresh to show your latest edits.');
    return;
  }
  if (previewBusy) {
    await previewPromise.catch(() => {});
    return refreshPreview(force);
  }
  const version = previewVersion;
  previewBusy = true;
  $('refresh-preview').disabled = true;
  previewNote('Updating preview…');
  try {
    previewPromise = render(doc.toString());
    const fragment = await previewPromise;
    // Invalidate on edits immediately, even before the debounce timer fires.
    if (version === previewVersion && doc === view.state.doc && previewVisible()) {
      $('preview').replaceChildren(fragment);
      previewRenderedDoc = doc;
      previewNote('');
    }
  } catch (error) { if (version === previewVersion) { previewNote('Preview could not be updated. Choose Refresh to retry.'); report(error); } }
  finally {
    previewBusy = false;
    $('refresh-preview').disabled = false;
  }
}
function documentChanged() {
  previewVersion++;
  details.invalidate(view.state.doc);
  if (view.state.doc.length >= largeDocument) previewNote('Large document: preview updates on request. Choose Refresh to show your latest edits.');
  refresh();
}
function report(error) { $('status').textContent = `Error: ${error.message ?? error}`; }
function askDiscard(message, okLabel = 'Discard') {
  return isTauri()
    ? confirm(message, { title: 'Textgate', kind: 'warning', okLabel, cancelLabel: 'Cancel' })
    : Promise.resolve(window.confirm(message));
}
// Closing one tab with unsaved changes: Save, Don't Save or Cancel. The browser
// fallback has only OK/Cancel, so it offers to discard.
async function askSave(tab) {
  const label = fileName(tab.path);
  if (!isTauri()) return window.confirm(`Discard unsaved changes to ${label}?`) ? 'discard' : 'cancel';
  const answer = await messageDialog(`Save changes to ${label} before closing?`, {
    title: 'Textgate', kind: 'warning', buttons: { yes: 'Save', no: "Don't Save", cancel: 'Cancel' },
  });
  // Platforms report either the button's role or its label.
  if (answer === 'Yes' || answer === 'Save') return 'save';
  if (answer === 'No' || answer === "Don't Save") return 'discard';
  return 'cancel';
}
// Asks until the answer covers the latest edits: typing can continue while a
// native confirmation is on screen, and approval must not discard that too.
async function approveDiscard(message, okLabel) {
  while (true) {
    const changed = tabs.list.filter((tab) => dirty(tab));
    if (!changed.length) return true;
    const before = changed.map((tab) => snapshotDocument(stateOf(tab)));
    if (!await askDiscard(message(changed), okLabel)) return false;
    const latest = tabs.list.filter((tab) => dirty(tab));
    if (latest.length === changed.length && latest.every((tab, i) =>
      tab === changed[i] && snapshotDocument(stateOf(tab)).eq(before[i]))) return true;
  }
}
export const approveQuit = () => approveDiscard((changed) => (changed.length === 1
  ? `Discard unsaved changes to ${fileName(changed[0].path)}?`
  : `Discard unsaved changes in ${changed.length} documents?\n\n${changed.map((tab) => fileName(tab.path)).join('\n')}`), 'Quit Without Saving');

async function finishQuit(force = false) {
  while (true) {
    if (!force && !await approveQuit()) return;
    const before = tabs.list.map((tab) => ({ tab, path: tab.path, deleted: tab.deleted,
      snapshot: snapshotDocument(stateOf(tab)) }));
    if (sessionRecovery && !await sessionRecovery.finish()) return;
    const current = tabs.list;
    const unchanged = before.length === current.length && before.every((item, i) =>
      item.tab === current[i] && item.path === current[i].path && item.deleted === current[i].deleted &&
      snapshotDocument(stateOf(current[i])).eq(item.snapshot));
    if (unchanged) {
      try { await getCurrentWindow().destroy(); }
      catch (error) { await sessionRecovery?.resume(); throw error; }
      return;
    }
    // New edits during checkpoint I/O need fresh approval, even if the earlier
    // request was a forced Vim quit. Resume recovery before asking again.
    await sessionRecovery?.resume();
    force = false;
  }
}

// Shows a tab's stored editor state. Settings are global, so the state's
// compartments are brought up to date; Vim starts again in Normal mode.
function load(tab, { focus = true } = {}) {
  const { state, scroll } = tab;
  tab.state = tab.scroll = null;
  view.setState(state);
  view.dispatch({ effects: [
    vimMode.reconfigure(vimEnabled ? vimExtensions() : []),
    numbersMode.reconfigure(relativeNumbers ? relativeLineNumbers() : []),
    spellcheckMode.reconfigure(spellchecking ? spellcheck() : []),
    lineEndingsMode.reconfigure(showLineEndings ? lineEndingMarkers() : []),
    liveMode.reconfigure(mode === 'live' ? livePreview({ render: (source) => render(source) }) : []),
    ...(scroll ? [scroll] : []),
  ] });
  previewRenderedDoc = null;
  $('preview').replaceChildren();
  delete $('outline').dataset.outlineLimit;
  documentChanged();
  updateToolbar();
  if (focus) view.focus();
}
function showTab(tab, options) {
  const current = tabs.active;
  if (tab === current) { if (options?.focus !== false) view.focus(); return; }
  current.state = view.state;
  current.scroll = view.scrollSnapshot();
  tabs.activate(tab);
  load(tab, options);
}
// Each document has its own state, so undo history stays with its tab.
export function addTab({ text = '', path = null, format = defaultFormat, file = documents.create() } = {}, options) {
  const state = EditorState.create({ doc: text, extensions: extensions(format) });
  const tab = tabs.add({ path, file, state, savedDoc: state.doc, savedFormat: state.field(documentFormat) }, { activate: false });
  showTab(tab, options);
  return tab;
}
// A newly opened file takes the place of a blank Untitled tab.
function place(opened, options) {
  const blank = tabs.active;
  const reuse = pristine(blank);
  const tab = addTab(opened, options);
  if (reuse) discardTab(blank);
  return tab;
}
// Closes without asking; an empty Untitled tab replaces the last one.
function discardTab(tab) {
  if (tabs.size === 1) addTab();
  const shown = tab === tabs.active;
  const next = tabs.close(tab);
  tab.file.close().catch(report);
  if (shown) load(next);
  refresh();
}
async function closeApprovedTab(tab) {
  // Persist the tab's removal before discarding its editor state. A failed
  // checkpoint leaves the tab available, rather than reviving it after a crash.
  const before = snapshotDocument(stateOf(tab));
  if (sessionRecovery && !await sessionRecovery.commit(() => captureSession(tab))) return false;
  if (!snapshotDocument(stateOf(tab)).eq(before)) {
    sessionRecovery?.schedule();
    return closeTab(tab);
  }
  discardTab(tab);
  return true;
}
// Asks again if the tab changes while the question is open, so later edits are
// never discarded unseen; a cancelled or failed save keeps the tab open.
async function closeTab(tab = tabs.active) {
  while (tabs.list.includes(tab) && dirty(tab)) {
    showTab(tab);
    const before = snapshotDocument(stateOf(tab));
    const choice = await askSave(tab);
    if (choice === 'cancel') return false;
    if (choice === 'save') {
      if (!await saveDocument(false, tab)) return false;
    } else if (snapshotDocument(stateOf(tab)).eq(before)) break;
  }
  if (tabs.list.includes(tab)) return closeApprovedTab(tab);
  return true;
}
const tabBar = createTabBar({ document, bar: $('tabbar'), tabs, dirty, show: showTab,
  close: (tab) => closeTab(tab), run: (action) => run(action), focusEditor: () => view.focus(),
  beforeRender: () => markFiles() });
const renderTabs = () => tabBar.render();
const tabShortcut = (event) => tabBar.shortcut(event);
// The file browser: the workspace folder's Markdown and text files.
const fileTree = createFileTree({
  container: $('file-tree'),
  list: (path) => invoke('list_folder', { path }),
  open: (path, options) => run.enqueue(() => openFile(path, options)),
  report,
  menu: (target, position) => { showTreeMenu(target, position).catch(report); },
  command: (name, target) => run(() => (name === 'rename' ? renameEntry(target) : trashEntry(target))),
  expanded: (paths) => {
    if (!fileTree.root) return;
    try { storage?.setItem('textgate.expanded', JSON.stringify({ root: fileTree.root.path, paths: paths.slice(0, 200) })); } catch { /* keep it for this session */ }
  },
});
// The folders left open in this workspace last time, on this device.
function openFolders(workspace) {
  try {
    const stored = JSON.parse(storage?.getItem('textgate.expanded') ?? 'null');
    return stored?.root === workspace?.path && Array.isArray(stored.paths) ? stored.paths.filter((path) => typeof path === 'string') : [];
  } catch { return []; }
}
// A new empty file opens in a tab; a new folder is selected in the tree.
async function newEntry(kind, folder = fileTree.folderForNew()) {
  if (!folder) { $('status').textContent = 'Open a folder first.'; return; }
  const where = folder === fileTree.root.path ? fileTree.root.name : fileName(folder);
  const path = await askName(document, {
    title: `New ${kind} in ${where}`,
    hint: kind === 'file' ? '.md is added unless the name ends in .md, .markdown or .txt.' : '',
    submit: (name) => invoke('create_entry', { folder, name, kind }),
  });
  if (!path) return;
  await fileTree.refresh();
  await fileTree.expand(folder);
  if (kind === 'file') await openFile(path);
  else fileTree.select(path, { focus: true });
  $('status').textContent = `Created ${fileName(path)}`;
}
// A Zettelkasten note named `ID Title.md` in the open folder, opened with the
// cursor below its heading. Without a folder, offer to choose one first.
async function newNote() {
  if (!isTauri()) { $('status').textContent = 'Run npm run tauri dev to create notes in a folder.'; return; }
  if (!fileTree.root) {
    if (!await confirm('New notes are created in the open folder. Choose a folder now?', { title: 'New Note', okLabel: 'Open Folder…', cancelLabel: 'Cancel' })) return;
    await openFolder();
    if (!fileTree.root) return;
  }
  const path = await askName(document, {
    title: `New note in ${fileTree.root.name}`,
    label: 'Title',
    hint: 'Named with a timestamp ID, such as 202611071530 Title.md. Leave blank for an ID-only name.',
    submit: (title) => invoke('create_note', { title, ids: noteIdCandidates() }),
  });
  if (!path) return;
  await fileTree.refresh();
  await openFile(path);
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.focus();
  $('status').textContent = `Created ${fileName(path)}`;
}
const separatorOf = (path) => (path.includes('\\') && !path.includes('/') ? '\\' : '/');
// Tabs follow a renamed file or folder; Rust names the documents it moved
// (including tabs that reached a file through a linked folder).
async function renameEntry(target) {
  if (!target.folder) return renameNote(target);
  const current = fileName(target.path);
  const dot = target.folder ? -1 : current.lastIndexOf('.');
  const result = await askName(document, {
    title: `Rename ${current}`,
    value: current,
    action: 'Rename',
    selection: dot > 0 ? [0, dot] : null,
    hint: target.folder ? 'Open files inside it keep their tabs.' : 'The extension is kept unless you type .md, .markdown or .txt.',
    submit: (name) => invoke('rename_entry', { path: target.path, name }),
  });
  if (!result || result.path === target.path) return;
  const from = target.path;
  const sep = separatorOf(from);
  const moved = new Set();
  for (const [id, path] of result.documents) {
    const tab = await tabWithDocument(id);
    if (tab) { tab.path = path; moved.add(tab); }
  }
  for (const tab of tabs.list) {
    if (moved.has(tab) || !tab.path) continue;
    if (tab.path === from) tab.path = result.path;
    else if (tab.path.startsWith(from + sep)) tab.path = result.path + tab.path.slice(from.length);
  }
  fileTree.moved(from, result.path);
  revealed = tabs.active.path;
  invalidateImageContext();
  refresh();
  await fileTree.refresh();
  fileTree.select(result.path, { focus: true });
  $('status').textContent = `Renamed to ${fileName(result.path)}`;
}
const noteRename = createNoteRename({ document, view, tabs, stateOf, invoke, isTauri, confirm,
  run: (action) => run(action), fileTree, tabWithDocument, captureSession, recovery: () => sessionRecovery,
  pathsChanged: () => { revealed = tabs.active.path; invalidateImageContext(); refresh(); }, refresh });
const { renameNote, updateRenameWarning } = noteRename;

// To the system trash, never deleted outright; open tabs keep their text.
async function trashEntry(target) {
  const label = fileName(target.path);
  const inside = tabs.list.filter((tab) => tab.path && (tab.path === target.path || tab.path.startsWith(target.path + separatorOf(target.path))));
  const note = inside.length ? `\n\n${inside.length === 1 ? 'Its open tab stays' : `${inside.length} open tabs stay`} open, so you can still save the text.` : '';
  const what = target.folder ? `the folder “${label}” and everything in it` : `“${label}”`;
  if (!await confirm(`Move ${what} to the trash?${note}`, { title: 'Move to Trash', kind: 'warning', okLabel: 'Move to Trash', cancelLabel: 'Cancel' })) return;
  const ids = await invoke('trash_entry', { path: target.path });
  for (const id of ids) {
    const tab = await tabWithDocument(id);
    if (tab) tab.deleted = true;
  }
  refresh();
  await fileTree.refresh();
  fileTree.focus();
  $('status').textContent = ids.length ? `Moved ${label} to the trash. Open tabs keep their text; save to recreate a file.` : `Moved ${label} to the trash.`;
}
// The context menu, built for the row it was opened on.
async function showTreeMenu(target, position) {
  if (!isTauri()) return;
  const folder = target.folder ? target.path : target.parent;
  const workspace = target.parent === null;
  const { Menu } = await import('@tauri-apps/api/menu');
  const treeMenu = await Menu.new({ items: [
    { text: 'New File…', action: () => run(() => newEntry('file', folder)) },
    { text: 'New Folder…', action: () => run(() => newEntry('folder', folder)) },
    { item: 'Separator' },
    { text: 'Rename…', accelerator: 'F2', enabled: !workspace, action: () => run(() => renameEntry(target)) },
    { text: 'Move to Trash…', enabled: !workspace, action: () => run(() => trashEntry(target)) },
    { item: 'Separator' },
    { text: 'Show in File Manager', action: () => { invoke('reveal_entry', { path: target.path }).catch(report); } },
    { text: 'Refresh', action: () => { fileTree.refresh().catch(report); } },
  ] });
  const { LogicalPosition } = await import('@tauri-apps/api/dpi');
  // Page coordinates scale with the window zoom.
  await treeMenu.popup(new LogicalPosition(position.x * zoom.level, position.y * zoom.level));
}
let revealed = null;
function markFiles() {
  const paths = tabs.list.filter((tab) => tab.path);
  fileTree.setMarks({
    current: tabs.active.path,
    open: new Set(paths.map((tab) => tab.path)),
    dirty: new Set(paths.filter((tab) => dirty(tab)).map((tab) => tab.path)),
  });
  // Show where the current file is, once per file.
  if (tabs.active.path !== revealed) {
    revealed = tabs.active.path;
    fileTree.reveal(revealed).catch(report);
  }
}
async function setWorkspace(workspace) {
  $('workspace-name').textContent = workspace?.name ?? '';
  $('workspace-name').title = workspace?.path ?? '';
  $('files-empty').hidden = Boolean(workspace);
  $('file-tree').hidden = !workspace;
  $('refresh-files').hidden = !workspace;
  $('files-actions').hidden = !workspace;
  $('close-folder').disabled = !workspace;
  revealed = null;
  await fileTree.setRoot(workspace, { open: openFolders(workspace) });
  markFiles();
  invalidateImageContext();
}
// A folder from the command line, the file manager or a second launch.
let folderLaunched = false;
async function showLaunchedFolder(workspace) {
  folderLaunched = true;
  await setWorkspace(workspace);
  showSidebar('files');
  if ($('toggle-outline').getAttribute('aria-pressed') !== 'true') $('toggle-outline').click();
  $('status').textContent = `Opened folder ${workspace.name}`;
}
// Sidebar selection is remembered on this device.
function showSidebar(view, { focus = false } = {}) {
  if (!['files', 'outline', 'backlinks', 'link-health'].includes(view)) view = 'outline';
  for (const [name, tab, panel, item] of [['files', 'sidebar-files', 'files-panel', 'view-files'], ['outline', 'sidebar-outline', 'outline-panel', 'view-outline'], ['backlinks', 'sidebar-backlinks', 'backlinks-panel', 'view-backlinks'], ['link-health', 'sidebar-link-health', 'link-health-panel', 'view-link-health']]) {
    const shown = name === view;
    $(tab).setAttribute('aria-selected', String(shown));
    $(tab).tabIndex = shown ? 0 : -1;
    $(panel).hidden = !shown;
    setPressed($(item), shown);
  }
  try {
    storage?.setItem('textgate.sidebar.v2', view);
    // Older builds only understand Files/Outline; keep their fallback usable.
    storage?.setItem('textgate.sidebar', ['backlinks', 'link-health'].includes(view) ? 'outline' : view);
  } catch { /* keep it for this session */ }
  backlinks?.invalidate();
  linkHealth?.invalidate();
  if (focus) focusSidebar();
}
const sidebarView = () => ['files', 'outline', 'backlinks', 'link-health'].find((name) => $(`sidebar-${name}`).getAttribute('aria-selected') === 'true') ?? 'outline';
function focusSidebar() {
  if (sidebarView() === 'outline') ($('outline').querySelector('button') ?? $('outline')).focus();
  else if (sidebarView() === 'backlinks') ($('backlinks').querySelector('button') ?? $('backlinks')).focus();
  else if (sidebarView() === 'link-health') ($('link-health').querySelector('button') ?? $('link-health')).focus();
  else if (fileTree.root) fileTree.focus();
  else $('open-folder-here').focus();
}
async function openFolder() {
  if (!isTauri()) { $('status').textContent = 'Run npm run tauri dev to open a folder.'; return; }
  const selected = await open({ directory: true });
  if (!selected) return;
  await setWorkspace(await invoke('open_workspace', { path: selected }));
  showSidebar('files', { focus: true });
  if ($('toggle-outline').getAttribute('aria-pressed') !== 'true') $('toggle-outline').click();
  $('status').textContent = `Opened folder ${fileTree.root.name}`;
}
$('open-folder').onclick = () => run(openFolder);
$('open-folder-here').onclick = () => run(openFolder);
$('close-folder').onclick = () => run(async () => {
  await invoke('close_workspace');
  await setWorkspace(null);
  $('status').textContent = 'Folder closed. Open tabs stay open.';
});
$('refresh-files').onclick = () => fileTree.refresh().catch(report);
$('new-note').onclick = () => run(newNote);
$('new-note-here').onclick = () => run(newNote);
$('new-file-here').onclick = () => run(() => newEntry('file'));
$('new-folder-here').onclick = () => run(() => newEntry('folder'));
$('view-files').onclick = () => showSidebar('files', { focus: true });
$('view-outline').onclick = () => showSidebar('outline', { focus: true });
$('sidebar-files').onclick = () => showSidebar('files');
$('sidebar-outline').onclick = () => showSidebar('outline');
$('sidebar-backlinks').onclick = () => showSidebar('backlinks');
$('view-backlinks').onclick = () => showSidebar('backlinks', { focus: true });
$('refresh-backlinks').onclick = () => backlinks?.refresh();
$('sidebar-link-health').onclick = () => showSidebar('link-health');
$('view-link-health').onclick = () => showSidebar('link-health', { focus: true });
$('refresh-link-health').onclick = () => linkHealth?.refresh();
document.querySelector('.sidebar-switch').addEventListener('keydown', (event) => {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const views = ['files', 'outline', 'backlinks', 'link-health'];
  const next = views[(views.indexOf(sidebarView()) + (event.key === 'ArrowRight' ? 1 : views.length - 1)) % views.length];
  showSidebar(next);
  $(`sidebar-${next}`).focus();
});
// A focus scan also covers locations where filesystem notifications are absent.
window.addEventListener('focus', () => { void diskMonitor?.scan(true); });

const diskSync = createDiskSync({ document, view, tabs, stateOf, dirty, run: (action) => run(action), extensions,
  tabWithDocument, askDiscard, documentChanged, updateToolbar, refresh, watchWarning: () => watchWarning });
function refreshDiskWarning() { diskSync.refreshWarning(); }
export function updateDiskChanges(changes) { return diskSync.update(changes); }
async function tabWithDocument(id) {
  for (const tab of tabs.list) if (await tab.file.id() === id) return tab;
  return null;
}
function vimExtensions() { return [vim(), fullHeightVimCursor]; }
function extensions(initialFormat = defaultFormat) {
  return [vimMode.of(vimEnabled ? vimExtensions() : []), basicSetup, preserveDocumentFormat(initialFormat), numbersMode.of(relativeNumbers ? relativeLineNumbers() : []),
    spellcheckMode.of(spellchecking ? spellcheck() : []),
    lineEndingsMode.of(showLineEndings ? lineEndingMarkers() : []),
    // classHighlighter has no class for strikethrough.
    syntaxHighlighting(classHighlighter), syntaxHighlighting(tagHighlighter([{ tag: tags.strikethrough, class: 'tok-strikethrough' }])),
    markdown({ base: markdownLanguage, codeLanguages: fencedLanguage, extensions: [wikiLinks] }),
    liveMode.of(mode === 'live' ? livePreview({ render }) : []),
    keymap.of([indentWithTab,
      { key: 'Mod-b', run: (target) => { format.toggleInline(target, 'bold'); return true; } },
      { key: 'Mod-i', run: (target) => { format.toggleInline(target, 'italic'); return true; } },
      { key: 'Mod-Shift-x', run: (target) => format.toggleTask(target) }]),
    textDirection(),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ 'aria-label': 'Markdown document' }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) documentChanged();
      else if (update.startState.field(documentFormat) !== update.state.field(documentFormat)) refresh();
      if (update.docChanged || update.selectionSet) updateToolbar();
    })];
}
const run = createActionRunner({
  onBusy: () => { $('status').textContent = 'A file operation is still in progress. Finish or cancel it, then try again.'; },
  onError: report,
  onQueued: () => { $('status').textContent = 'File open request queued until the current operation finishes.'; },
});
const openPath = createDocumentOpener({
  documents, existing: (path) => tabs.withPath(path), holder: tabWithDocument, show: showTab, place,
});
async function openFile(path, options) {
  const { tab, format: opened, already } = await openPath(path, options);
  const label = fileName(tab.path);
  $('status').textContent = already ? `${label} is already open`
    : opened.mixed ? `Opened ${label}. It mixes line endings; existing line endings will be preserved.`
    : `Opened ${label}`;
}
async function openDocument() {
  if (!isTauri()) { $('status').textContent = 'Run npm run tauri dev to open and save local files.'; return; }
  const selected = await open({ multiple: true, filters });
  for (const path of [selected ?? []].flat()) await openFile(path);
}
async function quickNoteSearch() {
  if (!isTauri()) { $('status').textContent = 'Run the desktop app to search workspace notes.'; return; }
  if (!fileTree.root) {
    if (!await confirm('Open a folder to search its notes?', { title: 'Quick Note Search', okLabel: 'Open Folder…', cancelLabel: 'Cancel' })) return;
    await openFolder();
    if (!fileTree.root) return;
  }
  const workspace = fileTree.root.path;
  const entry = await askQuickSearch(document, { query: (query) => invoke('search_workspace_notes', { workspace, query }) });
  if (!entry) return;
  if (fileTree.root?.path !== workspace) throw new Error('The workspace changed. Reopen Quick Note Search.');
  await openFile(entry.path);
}
$('quick-search').onclick = () => run(quickNoteSearch);
async function searchFolder() {
  if (!isTauri()) { $('status').textContent = 'Run the desktop app to search workspace contents.'; return; }
  if (!fileTree.root) {
    if (!await confirm('Open a folder to search its contents?', { title: 'Search Folder', okLabel: 'Open Folder…', cancelLabel: 'Cancel' })) return;
    await openFolder();
    if (!fileTree.root) return;
  }
  const root = fileTree.root;
  const entry = await askQuickSearch(document, {
    content: true,
    capture: () => {
      if (fileTree.root !== root) throw new Error('The workspace changed. Reopen Search Folder.');
      return captureSearch({ root: () => fileTree.root, tabs, stateOf });
    },
    query: async (query, { frozen }) => {
      if (!query) return { entries: [], warnings: [] };
      const buffers = await Promise.all(frozen.filter(({ path }) => path).map(async ({ tab, doc }) =>
        ({ document: await tab.file.id(), contents: doc.toString() })));
      return invoke('search_workspace_text', { workspace: root.path, query, buffers });
    },
  });
  if (!entry) return;
  if (fileTree.root !== root) throw new Error('The workspace changed. Reopen Search Folder.');
  await openSearchMatch(entry, { findOpen: tabWithDocument, show: showTab, open: openFile,
    current: () => view.state.doc,
    select: (selection) => {
      view.dispatch({ selection, effects: EditorView.scrollIntoView(selection.anchor, { y: 'center' }) });
      view.focus();
    },
  });
}
$('search-folder').onclick = () => run(searchFolder);

// Resolves true only when the document was written.
async function saveDocument(saveAs = false, tab = tabs.active) {
  if (!isTauri()) { $('status').textContent = 'Run npm run tauri dev to open and save local files.'; return false; }
  // The tab is fixed now: a save that finishes after switching tabs updates
  // the tab it started from.
  const chosen = !tab.path || saveAs;
  const destination = chosen ? await save({ defaultPath: tab.path ?? 'Untitled.md', filters }) : tab.path;
  if (!destination) return false;
  const state = stateOf(tab);
  const snapshot = state.doc;
  const snapshotFormat = state.field(documentFormat);
  if (!await tab.file.save(destination, encodeDocument(snapshot.toString(), snapshotFormat), { chosen })) {
    $('status').textContent = 'Save cancelled. Your edits are still in the editor.';
    return false;
  }
  tab.path = destination;
  tab.deleted = false;
  tab.recovered = false;
  tab.missing = false;
  tab.diskChange = null;
  tab.savedDoc = snapshot;
  tab.savedFormat = snapshotFormat;
  if (chosen) invalidateImageContext();
  refresh();
  // Save As can create a file inside the open folder.
  if (chosen) fileTree.refresh().catch(report);
  $('status').textContent = `Saved ${fileName(destination)}`;
  return true;
}
$('new').onclick = () => {
  if (!(pristine(tabs.active) && !view.state.doc.length)) addTab();
  view.focus();
  $('status').textContent = 'New document';
};
$('close-tab').onclick = () => run(() => closeTab());
$('next-tab').onclick = () => showTab(tabs.step(1));
$('previous-tab').onclick = () => showTab(tabs.step(-1));
$('open').onclick = () => run(openDocument);
$('save').onclick = () => run(() => saveDocument());
$('save-as').onclick = () => run(() => saveDocument(true));
// The browser-only dev server leaves zoom to the browser itself.
const zoom = createZoom({
  setZoom: (level) => getCurrentWebview().setZoom(level),
  storage,
  onChange: (level) => { $('status').textContent = `Zoom ${Math.round(level * 100)}%`; },
});
for (const [id, action] of [['zoom-in', 'in'], ['zoom-out', 'out'], ['zoom-reset', 'reset']]) {
  $(id).onclick = () => {
    if (!isTauri()) { $('status').textContent = 'Use your browser\'s zoom in browser-only development.'; return; }
    zoom[action]().catch(report);
  };
}
if (isTauri()) zoom.restore().catch(report);
$('relative-numbers').onclick = () => {
  relativeNumbers = !relativeNumbers;
  view.dispatch({ effects: numbersMode.reconfigure(relativeNumbers ? relativeLineNumbers() : []) });
  $('relative-numbers').setAttribute('aria-pressed', String(relativeNumbers));
  view.focus();
};
$('show-line-endings').setAttribute('aria-pressed', String(showLineEndings));
$('show-line-endings').onclick = () => {
  showLineEndings = !showLineEndings;
  storeShowLineEndings(storage, showLineEndings);
  view.dispatch({ effects: lineEndingsMode.reconfigure(showLineEndings ? lineEndingMarkers() : []) });
  setPressed($('show-line-endings'), showLineEndings);
  view.focus();
};
$('spellcheck').setAttribute('aria-pressed', String(spellchecking));
$('spellcheck').onclick = () => {
  spellchecking = !spellchecking;
  storeSpellcheck(storage, spellchecking);
  view.dispatch({ effects: spellcheckMode.reconfigure(spellchecking ? spellcheck() : []) });
  $('spellcheck').setAttribute('aria-pressed', String(spellchecking));
  view.focus();
};
$('vim').setAttribute('aria-pressed', String(vimEnabled));
$('vim').onclick = () => {
  vimEnabled = !vimEnabled;
  storeVimEnabled(storage, vimEnabled);
  view.dispatch({ effects: vimMode.reconfigure(vimEnabled ? vimExtensions() : []) });
  $('vim').setAttribute('aria-pressed', String(vimEnabled));
  updateEditorStatus();
  view.focus();
};
function updateEditorStatus() {
  const cm = getCM(view);
  const state = cm?.state.vim;
  const label = mode === 'live' ? 'Live' : 'Source';
  // The cursor no longer shrinks in Replace mode, so name that mode here.
  const vimLabel = cm?.state.overwrite ? 'REPLACE' : state?.insertMode ? 'INSERT' : state?.visualMode ? 'VISUAL' : 'NORMAL';
  $('editor-status').textContent = !vimEnabled ? label : `${label} · Vim ${vimLabel}`;
}
// Vim mode changes may not modify the document, so update after key handling too.
view.dom.addEventListener('keydown', () => queueMicrotask(updateEditorStatus));
$('quit').onclick = () => run(async () => {
  if (!isTauri()) { $('status').textContent = 'Close this browser tab to quit.'; return; }
  await finishQuit();
});
defineVimFileCommands(Vim, {
  run,
  save: () => saveDocument(),
  saveAs: () => saveDocument(true),
  // Defer until Vim finishes handling / before moving focus to the dialog.
  quickSearch: () => new Promise((resolve, reject) => setTimeout(() => { quickNoteSearch().then(resolve, reject); }, 0)),
  isDirty: () => dirty(),
  // Callers have already saved or chosen to discard, so close the tab without
  // asking; closing the last one closes the window.
  close: async () => {
    if (tabs.size > 1) { await closeApprovedTab(tabs.active); return; }
    if (!isTauri()) { $('status').textContent = 'Close this browser tab to quit.'; return; }
    await finishQuit(true);
  },
  message: (text) => { $('status').textContent = text; },
  // Vim is still handling the key when these run; switch tabs once it is done.
  tabs: {
    step: (offset) => setTimeout(() => showTab(tabs.step(offset))),
    go: (position) => setTimeout(() => showTab(tabs.list[position - 1] ?? tabs.list.at(-1))),
    add: () => setTimeout(() => $('new').click()),
    anyDirty: () => tabs.list.some((tab) => dirty(tab)),
    // Callers have checked or chosen to discard unsaved changes.
    closeAll: async () => {
      if (!isTauri()) { $('status').textContent = 'Close this browser tab to quit.'; return; }
      await finishQuit(true);
    },
  },
});
$('edit-undo').onclick = () => { undo(view); view.focus(); };
$('edit-redo').onclick = () => { redo(view); view.focus(); };
$('normalize-endings').onclick = () => {
  $('line-ending-style').value = { '\n': 'lf', '\r\n': 'crlf', '\r': 'cr' }[view.state.field(documentFormat).lineEnding];
  $('line-endings-dialog').showModal();
};
$('apply-line-endings').onclick = () => {
  const ending = { lf: '\n', crlf: '\r\n', cr: '\r' }[$('line-ending-style').value];
  const changed = normalizeLineEndings(view, ending);
  $('line-endings-dialog').close();
  $('status').textContent = changed
    ? `Line endings normalized to ${lineEndingLabel(view.state.field(documentFormat))}. Save to write the change; Undo restores the previous endings.`
    : 'Line endings already match. No changes made.';
  view.focus();
};
for (const id of ['find', 'replace']) $(id).onclick = () => {
  view.focus();
  openSearchPanel(view);
  view.dom.querySelector(id === 'replace' ? '[name="replace"]' : '[name="search"]')?.focus();
};
for (const part of ['preview', 'outline']) {
  $(`toggle-${part}`).onclick = () => {
    const button = $(`toggle-${part}`);
    const show = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', String(show));
    document.querySelector('main').classList.toggle(`hide-${part}`, !show);
    view.requestMeasure();
    backlinks?.invalidate();
    linkHealth?.invalidate();
    refreshPreview();
  };
}
$('refresh-preview').onclick = () => refreshPreview(true);
$('view-live').onclick = () => $('mode-live').click();
$('view-source').onclick = () => $('mode-source').click();
$('shortcuts').onclick = () => $('shortcuts-dialog').showModal();
$('about').onclick = () => $('about-dialog').showModal();
$('app-version').textContent = packageInfo.version;
const appKeys = createAppKeys({ document, navigator, view, tabs, isTauri, run: (action) => run(action),
  nativeMenus: () => nativeMenus, tabShortcut, showTab, focusSidebar, previewVisible,
  follow: (link) => followNoteLink(link), save: (saveAs) => saveDocument(saveAs) });
export function handleAppKeydown(event, options) { return appKeys.handle(event, options); }
window.addEventListener('keydown', handleAppKeydown, true);

const followNoteLink = createLinkFollower({ document, view, tabs, stateOf, invoke, isTauri, fileTree,
  openFile: (path) => openFile(path), refresh, details });
// Preview links must not navigate away from the editor; in-page anchors scroll.
// Sanitizing prefixes document ids with user-content-, as GitHub does.
$('preview').addEventListener('click', (event) => {
  const link = event.target.closest('a');
  if (!link) return;
  event.preventDefault();
  const href = link.getAttribute('href') ?? '';
  let fragment = href.slice(1);
  try { fragment = decodeURIComponent(fragment); } catch { /* malformed escape: use it as written */ }
  const target = href.startsWith('#') && [...$('preview').querySelectorAll('[id]')].find((element) => element.id === `user-content-${fragment}`);
  if (target) target.scrollIntoView({ block: 'start' });
  else {
    $('status').textContent = `Link: ${href}`;
    const wiki = link.getAttribute('data-wikilink') === 'true';
    if (wiki && previewRenderedDoc !== view.state.doc) { $('status').textContent = 'Preview is updating. Follow the link again when it finishes.'; return; }
    const peers = [...$('preview').querySelectorAll('a[data-wikilink="true"]')].filter((anchor) => anchor.getAttribute('href') === href);
    void run(() => followNoteLink({ href, wiki, occurrence: peers.indexOf(link), expectedCount: peers.length }));
  }
});
view.dom.addEventListener('click', (event) => {
  const anchor = event.target.closest('a');
  if (anchor) {
    event.preventDefault();
    const position = view.posAtDOM(anchor);
    void run(() => followNoteLink({ href: anchor.getAttribute('href') ?? '', wiki: anchor.getAttribute('data-wikilink') === 'true', position }));
    return;
  }
  if (!(event.metaKey || event.ctrlKey)) return;
  const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
  const link = position === null ? null : noteLinkAt(view.state, position);
  if (link) { event.preventDefault(); void run(() => followNoteLink({ ...link, position })); }
});
window.addEventListener('beforeunload', (event) => { if (tabs.list.some((tab) => dirty(tab))) { event.preventDefault(); event.returnValue = ''; } });
if (isTauri()) {
  getCurrentWindow().onCloseRequested(async (event) => {
    event.preventDefault();
    await run(() => finishQuit());
  }).catch(report);
}
function setMode(next) {
  previewVersion++;
  mode = next;
  view.dispatch({ effects: liveMode.reconfigure(mode === 'live' ? livePreview({ render }) : []) });
  document.querySelector('main').dataset.mode = mode;
  for (const [id, value] of [['mode-live', 'live'], ['mode-source', 'source'], ['view-live', 'live'], ['view-source', 'source']]) {
    $(id).setAttribute('aria-pressed', String(mode === value));
  }
  $('toggle-preview').disabled = mode === 'live';
  $('mode-hint').textContent = mode === 'live' ? 'Markdown styled as you write' : 'Markdown source · preview';
  refresh();
  refreshPreview();
}
const commands = {
  bold: () => format.toggleInline(view, 'bold'), italic: () => format.toggleInline(view, 'italic'),
  strike: () => format.toggleInline(view, 'strike'), code: () => format.toggleInline(view, 'code'),
  bulletList: () => format.toggleList(view, 'bullet'), orderedList: () => format.toggleList(view, 'ordered'),
  taskList: () => format.toggleList(view, 'task'), blockquote: () => format.toggleQuote(view),
  codeBlock: () => format.toggleCodeBlock(view), table: () => format.insertTable(view),
  undo: () => undo(view), redo: () => redo(view),
};
function updateToolbar() {
  const { active, heading } = format.activeFormats(view.state);
  for (const button of document.querySelectorAll('[data-command]')) {
    const command = button.dataset.command;
    if (command === 'undo') button.disabled = !undoDepth(view.state);
    else if (command === 'redo') button.disabled = !redoDepth(view.state);
    else if (command !== 'table') setPressed(button, active.has(command));
  }
  $('block-type').value = heading ? String(heading) : 'paragraph';
  setPressed($('edit-link'), active.has('link'));
}
// Only touch attributes that change: native menus observe these mutations.
function setPressed(element, pressed) {
  if (element.getAttribute('aria-pressed') !== String(pressed)) element.setAttribute('aria-pressed', String(pressed));
}
for (const button of document.querySelectorAll('[data-command]')) {
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.onclick = () => { commands[button.dataset.command](); view.focus(); };
}
$('block-type').onchange = (event) => {
  format.setHeading(view, event.target.value === 'paragraph' ? 0 : Number(event.target.value));
  view.focus();
};
$('mode-live').onclick = () => { setMode('live'); view.focus(); };
$('mode-source').onclick = () => { setMode('source'); view.focus(); };
$('edit-link').onclick = () => {
  $('link-url').value = format.linkAt(view.state)?.href ?? '';
  $('link-error').textContent = '';
  $('link-dialog').showModal();
  $('link-url').focus();
};
$('link-cancel').onclick = () => $('link-dialog').close();
$('link-remove').onclick = () => {
  format.removeLink(view);
  $('link-dialog').close();
  view.focus();
};
$('link-form').onsubmit = (event) => {
  event.preventDefault();
  const href = $('link-url').value.trim();
  if (!href || /^\s*(javascript|vbscript|data):/i.test(href)) {
    $('link-error').textContent = 'Enter a web address, mailto: link, #anchor, or relative path.';
    return;
  }
  if (!format.applyLink(view, href)) {
    $('link-error').textContent = 'This is a reference link; edit its definition in the document.';
    return;
  }
  $('link-dialog').close();
  view.focus();
};
setMode('live');
updateToolbar();

const session = createSession({ document, view, tabs, stateOf, dirty, invoke, run, documents, place, showTab, refresh });
function captureSession(exclude = null) { return session.capture(exclude); }
async function restoreSession() {
  if (!isTauri()) return;
  sessionRecovery = session.createRecovery();
  await session.restore(sessionRecovery);
}
({ backlinks, linkHealth } = createWorkspacePanels({ document, window, view, tabs, stateOf, invoke, isTauri, run, fileTree,
  sidebarView, tabWithDocument, showTab, openFile }));

// Native requests stay in Rust's queue while recovery is being restored.
restoreSession().then(() => updateRenameWarning()).then(() => setupExternalOpen({ desktop: isTauri(), listen, invoke, run, report,
  openPath: openFile, openFolder: showLaunchedFolder,
})).then(() => {
  if (!isTauri()) return;
  diskMonitor = createDiskMonitor({ invoke,
    folders: () => fileTree.watchedFolders,
    enqueue: (action) => run.enqueue(action, { silent: true }),
    update: updateDiskChanges, refreshTree: () => fileTree.refresh(),
    report: (message) => { watchWarning = message; refreshDiskWarning(); },
  });
  diskMonitor.start();
}).catch(report);
// The folder from the last session, and the sidebar view last chosen.
const storedSidebar = (() => { try { return storage?.getItem('textgate.sidebar.v2') ?? storage?.getItem('textgate.sidebar'); } catch { return null; } })();
if (isTauri()) {
  invoke('workspace').then(async (workspace) => {
    if (folderLaunched) return;
    await setWorkspace(workspace);
    if (!folderLaunched) showSidebar(storedSidebar ?? (workspace ? 'files' : 'outline'));
  }).catch(report);
} else {
  $('files-empty').firstChild.textContent = 'Run the desktop app to browse folders.';
  showSidebar(storedSidebar ?? 'outline');
}
setupSidebarWidth({ handle: $('sidebar-resize'), main: document.querySelector('main'), storage, window });
setupThemes({ document, desktop: isTauri(), invoke });
setupMenus({ document, desktop: isTauri(), onError: report }).then((menus) => { nativeMenus = menus; }).catch(report);

export { refreshDetails as flushDetails };
