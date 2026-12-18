import { askName } from './name-dialog.js';
import { noteIdCandidates } from './note-ids.js';
import { fileName } from './tabs.js';

// The workspace folder and file-tree actions: open and close a folder, new
// files, folders and notes, folder renames, trash and the tree's context menu.
// Note renames go through the reviewed flow passed in as `renameNote`.
export function createWorkspaceActions({ document, tabs, view, dirty, invoke, isTauri, confirm, open, run, report, storage,
  fileTree, tabWithDocument, openFile, refresh, invalidateImageContext, renameNote, showSidebar, zoomLevel }) {
  const byId = (id) => document.getElementById(id);
  // The folders left open in this workspace last time, on this device.
  function openFolders(workspace) {
    try {
      const stored = JSON.parse(storage?.getItem('textgate.expanded') ?? 'null');
      return stored?.root === workspace?.path && Array.isArray(stored.paths) ? stored.paths.filter((path) => typeof path === 'string') : [];
    } catch { return []; }
  }
  // A new empty file opens in a tab; a new folder is selected in the tree.
  async function newEntry(kind, folder = fileTree.folderForNew()) {
    if (!folder) { byId('status').textContent = 'Open a folder first.'; return; }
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
    byId('status').textContent = `Created ${fileName(path)}`;
  }
  // A Zettelkasten note named `ID Title.md` in the open folder, opened with the
  // cursor below its heading. Without a folder, offer to choose one first.
  async function newNote() {
    if (!isTauri()) { byId('status').textContent = 'Run npm run tauri dev to create notes in a folder.'; return; }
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
    byId('status').textContent = `Created ${fileName(path)}`;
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
    byId('status').textContent = `Renamed to ${fileName(result.path)}`;
  }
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
    byId('status').textContent = ids.length ? `Moved ${label} to the trash. Open tabs keep their text; save to recreate a file.` : `Moved ${label} to the trash.`;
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
    await treeMenu.popup(new LogicalPosition(position.x * zoomLevel(), position.y * zoomLevel()));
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
    byId('workspace-name').textContent = workspace?.name ?? '';
    byId('workspace-name').title = workspace?.path ?? '';
    byId('files-empty').hidden = Boolean(workspace);
    byId('file-tree').hidden = !workspace;
    byId('refresh-files').hidden = !workspace;
    byId('files-actions').hidden = !workspace;
    byId('close-folder').disabled = !workspace;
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
    if (byId('toggle-outline').getAttribute('aria-pressed') !== 'true') byId('toggle-outline').click();
    byId('status').textContent = `Opened folder ${workspace.name}`;
  }
  async function openFolder() {
    if (!isTauri()) { byId('status').textContent = 'Run npm run tauri dev to open a folder.'; return; }
    const selected = await open({ directory: true });
    if (!selected) return;
    await setWorkspace(await invoke('open_workspace', { path: selected }));
    showSidebar('files', { focus: true });
    if (byId('toggle-outline').getAttribute('aria-pressed') !== 'true') byId('toggle-outline').click();
    byId('status').textContent = `Opened folder ${fileTree.root.name}`;
  }
  byId('open-folder').onclick = () => run(openFolder);
  byId('open-folder-here').onclick = () => run(openFolder);
  byId('close-folder').onclick = () => run(async () => {
    await invoke('close_workspace');
    await setWorkspace(null);
    byId('status').textContent = 'Folder closed. Open tabs stay open.';
  });
  byId('refresh-files').onclick = () => fileTree.refresh().catch(report);
  byId('new-note').onclick = () => run(newNote);
  byId('new-note-here').onclick = () => run(newNote);
  byId('new-file-here').onclick = () => run(() => newEntry('file'));
  byId('new-folder-here').onclick = () => run(() => newEntry('folder'));
  // Tabs moved by a rename: show the current file in the tree without
  // revealing it again.
  function followActive() { revealed = tabs.active.path; }
  const launched = () => folderLaunched;
  return { markFiles, setWorkspace, showLaunchedFolder, openFolder, renameEntry, trashEntry, showTreeMenu, followActive, launched };
}
