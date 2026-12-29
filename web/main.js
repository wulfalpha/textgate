import { activeCellEditor, cellPosition, cellRange, isCellFocused, toggleCellInline } from './live-table.js';
import { setupTableMenu, tableCommands } from './table-menu.js';
import { setupThemes } from './themes.js';
import { appDialogOpen, setupMenus } from './menus.js';
import { askCommand } from './command-palette.js';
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
import { vimSearchMessages } from './vim-messages.js';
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
import { createLinkFollower } from './link-follower.js';
import { createNoteRename } from './note-rename.js';
import { createWorkspacePanels } from './workspace-panels.js';
import { createSidebar } from './sidebar.js';
import { createWorkspaceActions } from './workspace-actions.js';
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
setupTableMenu(view);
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
    // Re-include the edited tab in the durable checkpoint before prompting.
    await sessionRecovery?.commit();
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
  menu: (target, position) => { workspaceActions.showTreeMenu(target, position).catch(report); },
  command: (name, target) => run(() => (name === 'rename' ? workspaceActions.renameEntry(target) : workspaceActions.trashEntry(target))),
  expanded: (paths) => {
    if (!fileTree.root) return;
    try { storage?.setItem('textgate.expanded', JSON.stringify({ root: fileTree.root.path, paths: paths.slice(0, 200) })); } catch { /* keep it for this session */ }
  },
});
const workspaceActions = createWorkspaceActions({ document, tabs, view, dirty, invoke, isTauri, confirm, open,
  run: (action) => run(action), report, storage, fileTree, tabWithDocument, openFile: (path) => openFile(path), refresh,
  invalidateImageContext, renameNote: (target) => renameNote(target), showSidebar, zoomLevel: () => zoom.level });
function markFiles() { workspaceActions.markFiles(); }
function setWorkspace(folder) { return workspaceActions.setWorkspace(folder); }
function showLaunchedFolder(folder) { return workspaceActions.showLaunchedFolder(folder); }
function openFolder() { return workspaceActions.openFolder(); }
const noteRename = createNoteRename({ document, view, tabs, stateOf, invoke, isTauri, confirm,
  run: (action) => run(action), fileTree, tabWithDocument, captureSession, recovery: () => sessionRecovery,
  pathsChanged: () => { workspaceActions.followActive(); invalidateImageContext(); refresh(); }, refresh });
const { renameNote, updateRenameWarning } = noteRename;

const sidebar = createSidebar({ document, storage, fileTree, setPressed,
  backlinks: () => backlinks, linkHealth: () => linkHealth });
function showSidebar(name, options) { sidebar.show(name, options); }
const sidebarView = () => sidebar.current();
function focusSidebar() { sidebar.focus(); }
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
function vimExtensions() { return [vim(), vimSearchMessages, fullHeightVimCursor]; }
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
$('command-palette').onclick = () => {
  const actions = tableCommands(view, cellPosition(document.activeElement)).map(action => ({
    ...action, label: `Table column ${action.column + 1} · ${action.label}`,
  }));
  return run(() => askCommand(document, actions), id => {
    if (appDialogOpen(document)) return;
    const action = actions.find(item => item.id === id);
    if (action) { action.execute(); view.focus(); return; }
    const button = $('menubar').querySelector(`button#${id}`);
    if (button && !button.disabled) button.click();
  });
};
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
  const inner = activeCellEditor(document.activeElement);
  const cm = getCM(inner ?? view);
  const state = cm?.state.vim;
  const label = inner ? 'Live · Cell' : mode === 'live' ? 'Live' : 'Source';
  // The cursor no longer shrinks in Replace mode, so name that mode here.
  const vimLabel = cm?.state.overwrite ? 'REPLACE' : state?.insertMode ? 'INSERT' : state?.visualMode ? 'VISUAL' : 'NORMAL';
  $('editor-status').textContent = !vimEnabled ? label : `${label} · Vim ${vimLabel}`;
}
// Capture before Vim can stop propagation, then read the resulting mode.
for (const event of ['keydown', 'keyup', 'focusin', 'focusout']) {
  view.dom.addEventListener(event, () => queueMicrotask(() => {
    updateEditorStatus();
    if (event === 'focusin' || event === 'focusout') updateToolbar();
  }), true);
}
$('quit').onclick = () => run(async () => {
  if (!isTauri()) { $('status').textContent = 'Close this browser tab to quit.'; return; }
  await finishQuit();
});
defineVimFileCommands(Vim, {
  run,
  save: () => saveDocument(),
  saveAs: () => saveDocument(true),
  isDirty: () => dirty(),
  // Callers have already saved or chosen to discard, so close the tab without
  // asking; closing the last one closes the window.
  close: async () => {
    if (tabs.size > 1) { await closeApprovedTab(tabs.active); return; }
    if (!isTauri()) { $('status').textContent = 'Close this browser tab to quit.'; return; }
    await finishQuit(true);
  },
  // Bind :wq/:x to the tab that started saving and never discard edits typed
  // while a Save or conflict dialog was open.
  writeClose: async () => {
    const target = tabs.active;
    if (!await saveDocument(false, target) || !tabs.list.includes(target)) return;
    if (dirty(target)) {
      if (tabs.size > 1) { await closeTab(target); return; }
      if (!isTauri()) { $('status').textContent = 'Close this browser tab to quit.'; return; }
      await finishQuit(false);
      return;
    }
    if (tabs.size > 1) { await closeApprovedTab(target); return; }
    if (!isTauri()) { $('status').textContent = 'Close this browser tab to quit.'; return; }
    await finishQuit(false);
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
    const href = anchor.getAttribute('href') ?? '';
    const wiki = anchor.getAttribute('data-wikilink') === 'true';
    const table = anchor.closest('.cm-lp-table');
    const cell = table && anchor.closest('th, td');
    if (table) {
      const range = cell ? cellRange(view, table, cell) : null;
      const peers = cell ? [...cell.querySelectorAll('a[data-wikilink="true"]')].filter((a) => a.getAttribute('href') === href) : [];
      void run(() => followNoteLink(range
        ? { href, wiki, range: { from: range.from, to: range.to }, occurrence: peers.indexOf(anchor), expectedCount: peers.length }
        : { href, wiki, position: -1 }));
      return;
    }
    const position = view.posAtDOM(anchor);
    void run(() => followNoteLink({ href, wiki, position }));
    return;
  }
  if (!(event.metaKey || event.ctrlKey)) return;
  const position = cellPosition(event.target) ?? view.posAtCoords({ x: event.clientX, y: event.clientY });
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
const cellInlineCommands = new Set(['bold', 'italic', 'strike', 'code']);
const cellBlockCommands = new Set(['bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock', 'table']);
const commands = {
  bold: () => format.toggleInline(view, 'bold'), italic: () => format.toggleInline(view, 'italic'),
  strike: () => format.toggleInline(view, 'strike'), code: () => format.toggleInline(view, 'code'),
  bulletList: () => format.toggleList(view, 'bullet'), orderedList: () => format.toggleList(view, 'ordered'),
  taskList: () => format.toggleList(view, 'task'), blockquote: () => format.toggleQuote(view),
  codeBlock: () => format.toggleCodeBlock(view), table: () => format.insertTable(view),
  undo: () => undo(view), redo: () => redo(view),
};
function updateToolbar() {
  const inCell = isCellFocused(document.activeElement);
  const { active, heading } = format.activeFormats(view.state);
  for (const button of document.querySelectorAll('[data-command]')) {
    const command = button.dataset.command;
    if (command === 'undo') button.disabled = !undoDepth(view.state);
    else if (command === 'redo') button.disabled = !redoDepth(view.state);
    else {
      if (cellBlockCommands.has(command)) button.disabled = inCell;
      if (command !== 'table') setPressed(button, !inCell && active.has(command));
    }
  }
  $('block-type').disabled = inCell;
  $('block-type').value = heading ? String(heading) : 'paragraph';
  $('edit-link').disabled = inCell;
  setPressed($('edit-link'), !inCell && active.has('link'));
}
// Only touch attributes that change: native menus observe these mutations.
function setPressed(element, pressed) {
  if (element.getAttribute('aria-pressed') !== String(pressed)) element.setAttribute('aria-pressed', String(pressed));
}
for (const button of document.querySelectorAll('[data-command]')) {
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.onclick = () => {
    const command = button.dataset.command;
    if (isCellFocused(document.activeElement)) {
      if (cellInlineCommands.has(command)) { toggleCellInline(document.activeElement, command); return; }
      if (cellBlockCommands.has(command)) return;
      view.focus();
    }
    commands[command]();
    view.focus();
  };
}
$('block-type').onchange = (event) => {
  if (isCellFocused(document.activeElement)) return;
  format.setHeading(view, event.target.value === 'paragraph' ? 0 : Number(event.target.value));
  view.focus();
};
$('mode-live').onclick = () => { setMode('live'); view.focus(); };
$('mode-source').onclick = () => { setMode('source'); view.focus(); };
$('edit-link').onclick = () => {
  if (isCellFocused(document.activeElement)) return;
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
({ backlinks, linkHealth } = createWorkspacePanels({ document, storage, window, view, tabs, stateOf, invoke, isTauri, run, fileTree,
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
    if (workspaceActions.launched()) return;
    await setWorkspace(workspace);
    if (!workspaceActions.launched()) showSidebar(storedSidebar ?? (workspace ? 'files' : 'outline'));
  }).catch(report);
} else {
  $('files-empty').firstChild.textContent = 'Run the desktop app to browse folders.';
  showSidebar(storedSidebar ?? 'outline');
}
setupSidebarWidth({ handle: $('sidebar-resize'), main: document.querySelector('main'), storage, window });
setupThemes({ document, desktop: isTauri(), invoke });
setupMenus({ document, desktop: isTauri(), onError: report }).then((menus) => { nativeMenus = menus; }).catch(report);

export { refreshDetails as flushDetails };
