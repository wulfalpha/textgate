import { EditorView } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { splitNoteLink, wikiLinkTarget, wikiIdDestination } from './note-links.js';
import { noteIdCandidates } from './note-ids.js';
import { askMissingNote } from './missing-notes.js';
import { fileName } from './tabs.js';

// Following a note link from the editor or preview: open the target note, or
// offer to create a missing one, then go to its heading. Document content never
// grants a path; Rust resolves every destination.
export function createLinkFollower({ document, view, tabs, stateOf, invoke, isTauri, fileTree, openFile, refresh, details }) {
  const byId = (id) => document.getElementById(id);
  async function follow({ href, wiki = false, position, range, occurrence = 0, expectedCount }) {
    if (!wiki && /^https?:\/\//i.test(href) && isTauri()) {
      await invoke('open_web_link', { href });
      return;
    }
    const destination = splitNoteLink(href);
    if (!destination) { byId('status').textContent = `Link: ${href}`; return; }
    if (destination.path) {
      if (!isTauri()) { byId('status').textContent = 'Run the desktop app to open linked notes.'; return; }
      const source = tabs.active;
      const before = stateOf(source).doc;
      const sourceId = await source.file.id();
      let path;
      try { path = await invoke('resolve_note_link', { document: sourceId, link: destination.path, wiki }); }
      catch {
        const proposal = await invoke('prepare_missing_note', { document: sourceId, link: destination.path, wiki });
        const target = wiki ? wikiLinkTarget(stateOf(source), href, { position, range, occurrence, expectedCount }) : null;
        // Never guess an edit in a stale preview or an incompletely parsed buffer.
        if (proposal.canId && (!target || stateOf(source).doc !== before)) {
          throw new Error('The source changed or the clicked link could not be located. Follow it again from the editor.');
        }
        const created = await askMissingNote(document, proposal, async (withId) => {
          if (!tabs.list.includes(source) || stateOf(source).doc !== before) throw new Error('The source changed. Cancel and follow the link again.');
          const path = await invoke('create_missing_note', { request: { document: sourceId, link: destination.path, wiki,
            expectedRoot: proposal.root, expectedPath: proposal.path, withId, ids: withId ? noteIdCandidates() : [] } });
          let linked = !withId;
          if (withId && tabs.list.includes(source) && stateOf(source).doc === before) {
            const id = fileName(path).match(/^\d{12}/)?.[0];
            if (id) {
              const transaction = stateOf(source).update({ changes: { from: target.from, to: target.to,
                insert: wikiIdDestination(target.href, id, target.aliased, target.inTable) }, userEvent: 'input.complete', annotations: isolateHistory.of('full') });
              if (source === tabs.active) view.dispatch(transaction);
              else { source.state = transaction.state; refresh(); }
              linked = true;
            }
          }
          return { path, linked };
        });
        if (!created) return;
        path = created.path;
        await fileTree.refresh();
        if (!created.linked) {
          await openFile(path);
          byId('status').textContent = `Created ${fileName(path)}, but the source changed. Its link was not updated; link to ${fileName(path).slice(0, 12)}.`;
          return;
        }
      }
      await openFile(path);
    }
    if (!destination.fragment) return;
    const doc = view.state.doc;
    if (isTauri()) {
      const line = await invoke('note_heading_line', { source: doc.toString(), fragment: destination.fragment });
      if (view.state.doc !== doc) return;
      if (!line) { byId('status').textContent = `Heading not found: ${destination.fragment}`; return; }
      const offset = doc.line(Math.min(doc.lines, Math.max(1, line))).from;
      view.dispatch({ selection: { anchor: offset }, effects: EditorView.scrollIntoView(offset, { y: 'center' }) });
      view.focus();
      return;
    }
    const result = await details.get(doc);
    if (!result || view.state.doc !== doc) return;
    const counts = new Map();
    const target = result.headings.find((heading) => {
      const base = heading.text.toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, '').replace(/ /g, '-');
      const count = counts.get(base) ?? 0;
      counts.set(base, count + 1);
      return destination.fragment === (count ? `${base}-${count}` : base);
    });
    if (!target) { byId('status').textContent = `Heading not found: ${destination.fragment}`; return; }
    view.dispatch({ selection: { anchor: target.offset }, effects: EditorView.scrollIntoView(target.offset, { y: 'center' }) });
    view.focus();
  }
  return follow;
}
