import { EditorView } from '@codemirror/view';
import { captureSearch } from './full-text-search.js';
import { renderLinkHealth, openHealthIssue } from './link-health.js';
import { createBacklinks, renderBacklinks, openBacklink } from './backlinks.js';

// The Backlinks and Link Health sidebar panels. Both refresh in the background
// from a frozen snapshot of the open tabs, and only while they are visible.
export function createWorkspacePanels({ document, storage, window: win, view, tabs, stateOf, invoke, isTauri, run, fileTree,
  sidebarView, tabWithDocument, showTab, openFile }) {
  const byId = (id) => document.getElementById(id);
  const backlinks = createBacklinks({
    visible: () => sidebarView() === 'backlinks' && !document.querySelector('main').classList.contains('hide-outline'),
    capture: () => {
      const root = fileTree.root;
      const target = tabs.active;
      if (!root) throw new Error('Open a folder to see backlinks.');
      if (!target.path) throw new Error('Save this note inside the open folder to see backlinks.');
      const frozen = tabs.list.map((tab) => ({ tab, path: tab.path, doc: stateOf(tab).doc }));
      return { target, root, frozen, unchanged: () => fileTree.root === root && tabs.active === target &&
        tabs.list.length === frozen.length && frozen.every(({ tab, path, doc }) => tabs.list.includes(tab) && tab.path === path && stateOf(tab).doc === doc) };
    },
    query: async ({ target, frozen }) => {
      if (!isTauri()) throw new Error('Run the desktop app to see workspace backlinks.');
      const document = await target.file.id();
      const buffers = await Promise.all(frozen.filter(({ path }) => path).map(async ({ tab, doc }) =>
        ({ document: await tab.file.id(), contents: doc.toString() })));
      return invoke('workspace_backlinks', { document, buffers });
    },
    render: (state) => renderBacklinks({ document, container: byId('backlinks'), status: byId('backlinks-status'), warning: byId('backlinks-warning'),
      open: (entry) => run(async () => {
        await openBacklink(entry, { findOpen: tabWithDocument, show: showTab, open: openFile });
        const doc = view.state.doc;
        const line = doc.line(Math.min(doc.lines, Math.max(1, entry.line)));
        if (!line.text.startsWith(entry.context)) {
          byId('status').textContent = 'The linking note changed. Refresh backlinks and choose the link again.';
          backlinks.refresh(); return;
        }
        const offset = Math.min(line.to, line.from + Math.max(0, entry.column - 1));
        view.dispatch({ selection: { anchor: offset }, effects: EditorView.scrollIntoView(offset, { y: 'center' }) });
        view.focus();
      }) }, state),
  });
  // Reuse the snapshot-aware background refresh controller used by backlinks.
  const images = byId('check-local-images');
  const imageKey = 'textgate.health.checkImages';
  try { images.checked = storage?.getItem(imageKey) === 'true'; } catch { images.checked = false; }
  let healthSnapshot = null;
  const linkHealth = createBacklinks({
    visible: () => sidebarView() === 'link-health' && !document.querySelector('main').classList.contains('hide-outline'),
    capture: () => {
      if (!fileTree.root) throw new Error('Open a folder to check its note links.');
      const snapshot = captureSearch({ root: () => fileTree.root, tabs, stateOf });
      const checkImages = images.checked;
      return { ...snapshot, checkImages, unchanged: () => checkImages === images.checked && snapshot.unchanged() };
    },
    query: async (snapshot) => {
      if (!isTauri()) throw new Error('Run the desktop app to check workspace links.');
      const buffers = await Promise.all(snapshot.frozen.filter(({ path }) => path).map(async ({ tab, doc }) =>
        ({ document: await tab.file.id(), contents: doc.toString() })));
      const result = await invoke('workspace_link_health', { workspace: snapshot.workspace.path, buffers, checkImages: snapshot.checkImages });
      if (snapshot.unchanged()) healthSnapshot = snapshot;
      return result;
    },
    render: (state) => renderLinkHealth({ document, checkImages: images.checked, container: byId('link-health'), status: byId('link-health-status'), warning: byId('link-health-warning'),
      open: (entry) => run(async () => {
        if (!healthSnapshot?.unchanged()) { linkHealth.refresh(); throw new Error('The notes changed. Refresh Link Health.'); }
        await openHealthIssue(entry, { findOpen: tabWithDocument, show: showTab, open: openFile, current: () => view.state.doc,
          select: (selection) => {
            view.dispatch({ selection, effects: EditorView.scrollIntoView(selection.anchor, { y: 'center' }) });
            view.focus();
          },
        });
      }) }, state),
  });
  images.addEventListener('change', () => {
    try { storage?.setItem(imageKey, String(images.checked)); } catch { /* session only */ }
    healthSnapshot = null;
    const container = byId('link-health');
    container.replaceChildren();
    delete container.dataset.health;
    byId('link-health-warning').textContent = '';
    linkHealth.invalidate();
  });
  win.addEventListener('focus', () => linkHealth.refresh());
  win.addEventListener('pagehide', () => linkHealth.dispose());
  win.addEventListener('focus', () => backlinks.refresh());
  win.addEventListener('pagehide', () => backlinks.dispose());
  return { backlinks, linkHealth };
}
