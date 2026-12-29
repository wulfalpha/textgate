import { EditorState } from '@codemirror/state';
import { reloadDiskTab } from './disk-monitor.js';
import { decodeDocument, documentFormat, snapshotDocument } from './document-format.js';
import { fileName } from './tabs.js';

// Outside changes to open files: the warning bar, automatic reloads of clean
// tabs, and Reload from Disk. Editor text is never replaced without approval.
export function createDiskSync({ document, view, tabs, stateOf, dirty, run, extensions, tabWithDocument, askDiscard,
  documentChanged, updateToolbar, refresh, watchWarning }) {
  const byId = (id) => document.getElementById(id);
  function refreshWarning() {
    const change = tabs.active.diskChange;
    const message = change?.error
      ? `Could not read ${fileName(tabs.active.path)} from disk: ${change.error}. Your editor text is kept.`
      : change?.missing ? `${fileName(tabs.active.path)} was deleted or moved outside Textgate. Your editor text is kept; Save asks before recreating it.`
      : change?.changed ? `${fileName(tabs.active.path)} changed outside Textgate. Your editor text is kept; Save asks before overwriting the disk version.` : '';
    const text = [message, watchWarning()].filter(Boolean).join('\n');
    byId('disk-warning-text').textContent = text;
    byId('disk-warning').hidden = !text;
    byId('reload-disk').hidden = !change?.changed || change.missing || Boolean(change.error);
  }
  function applyDiskText(tab, { text, format }) {
    const previous = stateOf(tab);
    const clamp = (position) => Math.min(text.length, position);
    const state = EditorState.create({ doc: text, extensions: extensions(format), selection: {
      anchor: clamp(previous.selection.main.anchor), head: clamp(previous.selection.main.head),
    } });
    tab.savedDoc = state.doc;
    tab.savedFormat = state.field(documentFormat);
    tab.recovered = tab.deleted = tab.missing = false;
    tab.diskChange = null;
    if (tab === tabs.active) {
      const top = view.scrollDOM.scrollTop;
      view.setState(state);
      view.scrollDOM.scrollTop = top;
      documentChanged();
      updateToolbar();
    } else { tab.state = state; tab.scroll = null; }
    refresh();
  }
  async function reloadTabFromDisk(tab, { automatic = false } = {}) {
    try { return await reloadDiskTab({ tab,
      snapshot: (item) => snapshotDocument(stateOf(item)),
      unchanged: (item, before) => tabs.list.includes(item) && snapshotDocument(stateOf(item)).eq(before)
        && (!automatic || !dirty(item)),
      decode: decodeDocument, apply: applyDiskText,
    }); } finally { refresh(); }
  }
  async function update(changes) {
    for (const change of changes) {
      const tab = await tabWithDocument(change.document);
      if (!tab) continue;
      tab.diskChange = change.changed || change.error ? change : null;
      if (change.changed && change.missing) tab.missing = true;
      else if (!change.missing && !change.error) tab.missing = false;
      if (change.changed && !change.missing && !change.error && !dirty(tab)) {
        try {
          if (await reloadTabFromDisk(tab, { automatic: true })) byId('status').textContent = `Reloaded ${fileName(tab.path)} from disk`;
        } catch (error) {
          tab.diskChange = { ...change, error: error?.message ?? String(error) };
        }
      }
    }
    refresh();
  }
  byId('reload-disk').onclick = () => run(async () => {
    const tab = tabs.active;
    while (tabs.list.includes(tab)) {
      const before = snapshotDocument(stateOf(tab));
      if (dirty(tab) && !await askDiscard(`Discard your editor changes to ${fileName(tab.path)} and reload the disk version?`, 'Reload from Disk')) return;
      if (!snapshotDocument(stateOf(tab)).eq(before)) continue;
      if (await reloadTabFromDisk(tab)) {
        byId('status').textContent = `Reloaded ${fileName(tab.path)} from disk`;
        return;
      }
    }
  });
  return { refreshWarning, update };
}
