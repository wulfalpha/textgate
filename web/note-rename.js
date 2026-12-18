import { snapshotDocument } from './document-format.js';
import { scanRenameCandidates } from './rename-links.js';
import { askRenamePreview, renameTransaction } from './rename-dialog.js';
import { askName } from './name-dialog.js';
import { fileName } from './tabs.js';

// Reviewed note renames: preview link edits, rename, then patch open editors and
// step through closed files. Native code owns snapshots and durable progress.
// `pathsChanged` runs after tabs follow a rename; `recovery()` is the session
// recovery controller, or null before it starts.
export function createNoteRename({ document, view, tabs, stateOf, invoke, isTauri, confirm, run, fileTree,
  tabWithDocument, captureSession, recovery, pathsChanged, refresh }) {
  const byId = (id) => document.getElementById(id);
  // File renames have a reviewed operation; folder renames keep their existing
  // path-following behavior without initiating recursive link rewrites.
  function frozenRenameEditors() {
    const snapshots = tabs.list.map((tab) => ({ tab, path: tab.path, snapshot: snapshotDocument(stateOf(tab)) }));
    return () => snapshots.length === tabs.list.length && snapshots.every(({ tab, path, snapshot }) =>
      tabs.list.includes(tab) && tab.path === path && snapshotDocument(stateOf(tab)).eq(snapshot));
  }
  async function renameCheckpoint() { return { ...await captureSession(), closed: false }; }
  async function parsedRename(scan) {
    let candidates, parseError;
    try { candidates = await scanRenameCandidates(scan.sources); }
    catch (error) { parseError = error; candidates = scan.sources.map(({ key }) => ({ key, spans: [] })); }
    const preview = await invoke('preview_note_rename', { token: scan.token, candidates });
    if (parseError) preview.issues.unshift(`Destination parsing failed; Rename Only is available. ${parseError?.message ?? parseError}`);
    return preview;
  }
  async function applyNativeRenamePaths(renamed) {
    if (!renamed) return;
    for (const [id, path] of renamed.documents) {
      const tab = await tabWithDocument(id);
      if (tab) tab.path = path;
    }
    pathsChanged();
    await fileTree.refresh(); fileTree.select(renamed.path);
  }
  async function renameStopped(token, reason, previous) {
    try { return { ...previous, ...await invoke('stop_note_rename', { token, reason }) }; }
    catch (error) { return { ...previous, error: `${reason} Progress could not be updated: ${error?.message ?? error}. The existing recovery record was retained.` }; }
  }
  async function applyReviewedRename(preview, update, { stopped, progress }) {
    const unchanged = frozenRenameEditors();
    const checkpoint = await renameCheckpoint();
    if (!unchanged()) throw new Error('Editor contents changed. Rebuild the preview.');
    progress('Checking the preview and preserving drafts before renaming…');
    let result;
    try { result = await invoke('begin_note_rename', { token: preview.token, checkpoint, update }); }
    catch (error) {
      const pending = await invoke('pending_note_rename');
      if (!pending || pending.token !== preview.token) throw error;
      if (pending.rename_done) await applyNativeRenamePaths({ path: pending.to, documents: pending.documents });
      return { ...pending, error: String(error), patches: [], editor_files: [], written_files: [], pending_files: [] };
    }
    const renamed = result.renamed;
    let transactions;
    try {
      if (!unchanged()) throw new Error('Editor contents changed during rename. Link patches were not applied.');
      const targets = await Promise.all(result.patches.map(async (patch) => ({ patch, tab: await tabWithDocument(patch.document) })));
      if (!unchanged()) throw new Error('The editor tab list changed during rename.');
      transactions = targets.map(({ patch, tab }) => {
        if (!tab) throw new Error('A source tab closed during rename.');
        return { tab, transaction: renameTransaction(stateOf(tab), patch.edits) };
      });
    } catch (error) {
      await applyNativeRenamePaths(renamed);
      await recovery()?.commit();
      return { ...await renameStopped(result.token, String(error), result), editor_files: [] };
    }
    for (const { tab, transaction } of transactions) {
      if (tab === tabs.active) view.dispatch(transaction);
      else { tab.state = transaction.state; tab.scroll = null; }
    }
    await applyNativeRenamePaths(renamed); refresh();
    if (!recovery() || !await recovery().commit()) return renameStopped(result.token, 'Recovery checkpointing failed. Remaining disk updates were stopped.', result);
    const stableEditors = frozenRenameEditors();
    while (result.pending && !result.error) {
      if (stopped() || !stableEditors()) return renameStopped(result.token, stopped()
        ? 'Stopped after the current step. Completed changes were retained; pending files were not changed.'
        : 'An editor changed. Remaining updates stopped without overwriting it.', result);
      progress(`${result.written} closed files written; ${result.pending} remaining. Open-note link edits remain unsaved.`);
      try { result = await invoke('step_note_rename', { token: result.token }); }
      catch (error) { return renameStopped(result.token, `A file update could not be confirmed: ${error?.message ?? error}`, result); }
    }
    return result;
  }
  let pendingRename = null;
  async function updateRenameWarning() {
    if (!isTauri()) return;
    try {
      pendingRename = await invoke('pending_note_rename');
      byId('rename-recovery-warning').hidden = !pendingRename;
      if (pendingRename) byId('rename-recovery-text').textContent = `Rename record: ${fileName(pendingRename.from)} → ${fileName(pendingRename.to)}. ${pendingRename.written} files written; ${pendingRename.pending} pending. ${pendingRename.error ?? 'Review before retrying; no pending writes run automatically.'}`;
    } catch (error) {
      pendingRename = null; byId('rename-recovery-warning').hidden = false;
      byId('rename-recovery-text').textContent = `Rename recovery record could not be read. Drafts were preserved. ${error?.message ?? error}`;
    }
    byId('rename-recovery-review').disabled = byId('rename-recovery-ack').disabled = !pendingRename;
  }
  async function reviewRename(preview) {
    try {
      return await askRenamePreview(document, preview, {
        apply: applyReviewedRename,
        acknowledge: async (result) => {
          if (!recovery() || !await recovery().commit()) throw new Error('Keep the rename record until recovery checkpointing works.');
          await invoke('acknowledge_note_rename', { token: result.token });
        },
        review: async (result) => parsedRename(await invoke('retry_note_rename', { token: result.token, checkpoint: await renameCheckpoint() })),
      });
    } finally { await updateRenameWarning(); }
  }
  async function renameNote(target) {
    const current = fileName(target.path); const dot = current.lastIndexOf('.');
    const titleStart = /^\d{12,14} /.exec(current)?.[0].length ?? 0;
    const preview = await askName(document, { title: `Rename ${current}`, value: current, action: 'Preview Rename',
      selection: dot > titleStart ? [titleStart, dot] : null,
      hint: 'Keep any existing note ID prefix. Next, review link edits or choose Rename Only.',
      submit: async (name) => {
        byId('status').textContent = 'Scanning notes for the rename preview…';
        return parsedRename(await invoke('prepare_note_rename', { path: target.path, name, checkpoint: await renameCheckpoint() }));
      },
    });
    if (!preview) return;
    if (preview.from === preview.to && !preview.retry) { byId('status').textContent = 'Name unchanged.'; return; }
    const result = await reviewRename(preview);
    byId('status').textContent = result?.error ? `Rename stopped: ${result.error}`
      : result?.rename_done ? `Renamed to ${fileName(preview.to)}. ${result.editor_files?.length ? 'Open link edits remain unsaved.' : result.written ? 'Closed-file link updates completed.' : 'No source contents changed.'}`
      : pendingRename ? 'Rename review closed. Completed changes remain; review the pending record.' : 'Rename cancelled.';
  }
  byId('rename-recovery-review').onclick = () => run(async () => {
    if (pendingRename) await reviewRename(await parsedRename(await invoke('retry_note_rename', { token: pendingRename.token, checkpoint: await renameCheckpoint() })));
  });
  byId('rename-recovery-ack').onclick = () => run(async () => {
    if (!pendingRename || !await confirm('Acknowledge this rename record? Completed changes stay in place. Pending link updates will require manual review; nothing will be rolled back.', { title: 'Acknowledge rename', okLabel: 'Acknowledge', cancelLabel: 'Cancel' })) return;
    if (!await recovery()?.commit()) return;
    await invoke('acknowledge_note_rename', { token: pendingRename.token }); await updateRenameWarning();
  });
  return { renameNote, updateRenameWarning };
}
