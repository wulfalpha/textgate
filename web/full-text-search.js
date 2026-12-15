// Immutable CodeMirror documents let a query prove its editor snapshot is still
// current without serializing every tab again on each selection or refresh.
export function captureSearch({ root, tabs, stateOf }) {
  const workspace = root();
  const frozen = tabs.list.map((tab) => ({ tab, path: tab.path, doc: stateOf(tab).doc }));
  return { workspace, frozen, unchanged: () => root() === workspace &&
    tabs.list.length === frozen.length && frozen.every(({ tab, path, doc }) =>
      tabs.list.includes(tab) && tab.path === path && stateOf(tab).doc === doc) };
}

export function searchSelection(doc, entry) {
  const { from, to, context_from: start, context } = entry;
  if (![from, to, start].every(Number.isSafeInteger) || start < 0 || from < start || to <= from ||
      to > start + context.length || start + context.length > doc.length ||
      doc.sliceString(start, start + context.length) !== context) return null;
  return { anchor: from, head: to };
}

export async function openSearchMatch(entry, { findOpen, show, open, current, select }) {
  if (entry.document != null) {
    const tab = await findOpen(entry.document);
    if (!tab) throw new Error('The matching tab closed. Search again.');
    show(tab);
  } else await open(entry.path);
  const selection = searchSelection(current(), entry);
  if (!selection) throw new Error('The matching text changed. Search again to find its current location.');
  select(selection);
}
