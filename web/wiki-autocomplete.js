import { autocompletion } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { isolateHistory } from '@codemirror/commands';
import { frontMatterEnd } from './markdown-structure.js';

const excludedNodes = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'HTMLBlock', 'HTMLTag']);

function countPreceding(doc, pos, code) {
  let count = 0;
  for (let i = pos; i >= 0 && doc.sliceString(i, i + 1).charCodeAt(0) === code; i--) count++;
  return count;
}

function insideNode(state, pos, predicate) {
  for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (predicate(node.name)) return true;
  }
  return false;
}

// Format a workspace note label into pure wiki-link Markdown without altering
// surrounding text. ID-named notes link by stable ID with a readable alias;
// inside GFM tables the alias pipe is escaped as `\|`.
export function formatWikiCompletion(label, { inTable = false } = {}) {
  const clean = label.replace(/\.md$/i, '');
  const base = clean.split('/').pop();
  const idMatch = /^(\d{12,14})(?: (.+))?$/.exec(base);
  if (idMatch) {
    const [, id, title] = idMatch;
    if (!title) return { display: id, detail: label, target: id };
    const sep = inTable ? '\\|' : '|';
    return { display: title, detail: id, target: `${id}${sep}${title}` };
  }
  return { display: base, detail: clean !== base ? clean : '', target: clean };
}

export function createWikiAutocomplete({ search }) {
  async function source(context) {
    const before = context.matchBefore(/\[\[[^\[\]\n|]*/);
    if (!before) return null;
    const { state } = context;
    const { doc } = state;
    if (before.from < frontMatterEnd(doc.sliceString(0, Math.min(doc.length, 65536)))) return null;
    // Skip escaped \[[ and unescaped ![[ embeds.
    if (countPreceding(doc, before.from - 1, 92) % 2 === 1) return null;
    if (before.from > 0 && doc.sliceString(before.from - 1, before.from) === '!' &&
        countPreceding(doc, before.from - 2, 92) % 2 === 0) return null;
    if (insideNode(state, before.from, (name) => excludedNodes.has(name))) return null;

    const query = before.text.slice(2);
    let entries;
    try { entries = await search(query); }
    catch { return null; }
    if (context.aborted || !entries?.length) return null;

    const inTable = insideNode(state, before.from, (name) => name === 'Table');
    const hasClosing = doc.sliceString(context.pos, context.pos + 2) === ']]';
    const from = before.from + 2;
    const to = context.pos + (hasClosing ? 2 : 0);

    return {
      from,
      to,
      filter: false,
      options: entries.slice(0, 50).map((entry) => {
        const { display, detail, target } = formatWikiCompletion(entry.label, { inTable });
        return {
          label: display,
          detail: detail || undefined,
          apply(view, _completion, applyFrom, applyTo) {
            const insert = `${target}]]`;
            view.dispatch({
              changes: { from: applyFrom, to: applyTo, insert },
              selection: { anchor: applyFrom + insert.length },
              userEvent: 'input.complete',
              annotations: isolateHistory.of('full'),
            });
          },
        };
      }),
    };
  }

  return autocompletion({
    override: [source],
    activateOnTyping: true,
    interactionDelay: 0,
    icons: false,
    optionClass: () => 'tg-wiki-option',
  });
}
