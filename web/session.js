import { createSessionRecovery } from './session-recovery.js';
import { encodeDocument, decodeDocument, documentFormat } from './document-format.js';

// Session recovery: capture the open tabs as private checkpoints, and restore
// them at start-up. Checkpoints never overwrite the Markdown files themselves.
export function createSession({ document, view, tabs, stateOf, dirty, invoke, run, documents, place, showTab, refresh }) {
  const byId = (id) => document.getElementById(id);
  let startupRecoveryWarning = '';
  function recoveryWarning(message = '') {
    const text = [startupRecoveryWarning, message].filter(Boolean).join('\n');
    byId('recovery-warning').textContent = text;
    byId('recovery-warning').hidden = !text;
  }
  async function capture(exclude = null) {
    const list = tabs.list.filter((tab) => tab !== exclude && (tab.path || dirty(tab)));
    const active = Math.max(0, list.indexOf(tabs.active));
    // Freeze the text before asynchronous handle creation. Edits arriving during
    // capture schedule the following checkpoint without altering this snapshot.
    const frozen = list.map((tab) => {
      const state = stateOf(tab);
      return { tab, contents: encodeDocument(state.doc.toString(), state.field(documentFormat)),
        dirty: dirty(tab), anchor: state.selection.main.anchor, head: state.selection.main.head };
    });
    const snapshots = await Promise.all(frozen.map(async ({ tab, ...snapshot }) =>
      ({ ...snapshot, document: await tab.file.ensureId() })));
    return { tabs: snapshots, active };
  }
  // The recovery controller is created first, so edits during restore schedule
  // checkpoints; `restore` then reopens the recorded tabs inside the file queue.
  function createRecovery() {
    return createSessionRecovery({ invoke, capture,
      enqueue: (action) => run.enqueue(action, { silent: true }), report: recoveryWarning });
  }
  function restore(controller) {
    return run.enqueue(async () => {
      try {
        const restored = await controller.restore();
        const restoredTabs = [];
        for (const entry of restored.tabs) {
          const { text, format } = decodeDocument(new TextEncoder().encode(entry.contents));
          const tab = place({ text, format, path: entry.path, file: documents.create({ document: entry.document }) });
          tab.recovered = entry.dirty;
          const clamp = (value) => Math.max(0, Math.min(view.state.doc.length, value));
          view.dispatch({ selection: { anchor: clamp(entry.anchor), head: clamp(entry.head) } });
          restoredTabs.push(tab);
        }
        if (restoredTabs.length) {
          showTab(restoredTabs[restored.active] ?? restoredTabs[0]);
          refresh();
          const unsaved = restoredTabs.filter((tab) => tab.recovered).length;
          byId('status').textContent = unsaved
            ? `Recovered ${unsaved} unsaved ${unsaved === 1 ? 'tab' : 'tabs'}. Save to keep the recovered text.`
            : `Reopened ${restoredTabs.length} ${restoredTabs.length === 1 ? 'tab' : 'tabs'}`;
        }
        startupRecoveryWarning = restored.warnings.join('\n');
        recoveryWarning();
        controller.start();
      } catch (error) {
        startupRecoveryWarning = `Recovery unavailable: ${error?.message ?? error}. Previous recovery data was left untouched. Save your work before closing.`;
        recoveryWarning();
      }
    }, { silent: true });
  }
  return { capture, createRecovery, restore };
}
