import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';
import { frontMatterEnd } from './markdown-structure.js';

// Match [[target]] or [[target|label]], plus [[target\|label]] as written
// inside GFM table cells where an unescaped pipe would end the cell.
const wikiPattern = /^\[\[([^\[\]\n|]+?)(?:(\\?)\|([^\[\]\n|]+))?\]\]/;
function escapedBang(cx, pos) {
  if (cx.char(pos - 1) !== 33) return false;
  let slashes = 0;
  for (let i = pos - 2; cx.char(i) === 92; i--) slashes++;
  return slashes % 2 === 0;
}

export const wikiLinks = {
  defineNodes: ['WikiLink', 'WikiLinkMark', 'WikiLinkTarget', 'WikiLinkLabel'],
  parseInline: [{ name: 'WikiLink', before: 'Link', parse(cx, next, pos) {
    if (next !== 91 || cx.char(pos + 1) !== 91 || escapedBang(cx, pos) || cx.hasOpenLink) return -1;
    const match = wikiPattern.exec(cx.slice(pos, Math.min(cx.end, pos + 4096)));
    if (!match || !match[1].trim()) return -1;
    const end = pos + match[0].length;
    const targetEnd = pos + 2 + match[1].length;
    const sepEnd = targetEnd + (match[2]?.length ?? 0) + 1;
    return cx.addElement(cx.elt('WikiLink', pos, end, [
      cx.elt('WikiLinkMark', pos, pos + 2), cx.elt('WikiLinkTarget', pos + 2, targetEnd),
      ...(match[3] ? [cx.elt('WikiLinkMark', targetEnd, sepEnd), cx.elt('WikiLinkLabel', sepEnd, end - 2)] : []),
      cx.elt('WikiLinkMark', end - 2, end),
    ]));
  } }],
};
const escapeHTML = (value) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const markedWikiLinks = {
  name: 'wikiLink', level: 'inline',
  start: (source) => /!?\[\[/.exec(source)?.index,
  tokenizer(source) {
    const embed = source.startsWith('!');
    const match = wikiPattern.exec(embed ? source.slice(1) : source);
    if (match?.[1].trim()) return { type: 'wikiLink', raw: (embed ? '!' : '') + match[0], embed,
      href: match[1].trim(), label: match[3] ?? match[1] };
  },
  renderer: (token) => token.embed ? escapeHTML(token.raw) : `<a href="${escapeHTML(token.href)}" data-wikilink="true">${escapeHTML(token.label)}</a>`,
};

export function noteLinkAt(state, position = state.selection.main.head) {
  if (position < frontMatterEnd(state.doc.sliceString(0, Math.min(state.doc.length, 65536)))) return null;
  // A click can arrive before background parsing has reached a long table row.
  const tree = ensureSyntaxTree(state, state.doc.lineAt(position).to, 50) ?? syntaxTree(state);
  for (const side of [1, -1]) {
    for (let node = tree.resolveInner(position, side); node; node = node.parent) {
      if (node.name === 'WikiLink') {
        const target = node.getChild('WikiLinkTarget');
        return { href: state.sliceDoc(target.from, target.to).trim(), wiki: true };
      }
      if (node.name === 'Link' || node.name === 'Autolink') {
        const url = node.getChild('URL');
        if (!url) return null;
        let href = state.sliceDoc(url.from, url.to);
        if (href.startsWith('<') && href.endsWith('>')) href = href.slice(1, -1);
        href = href.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g, '$1');
        return { href, wiki: false };
      }
      if (node.name === 'URL' && !['Link', 'Image', 'Autolink', 'LinkReference'].includes(node.parent?.name)) {
        const raw = state.sliceDoc(node.from, node.to);
        const href = /^www\./i.test(raw) ? `https://${raw}` : raw;
        return { href, wiki: false };
      }
    }
  }
  return null;
}

export function splitNoteLink(href) {
  if (/^[a-z][a-z\d+.-]*:|^[\\/]|\?/i.test(href)) return null;
  const index = href.indexOf('#');
  try {
    return { path: decodeURIComponent(index < 0 ? href : href.slice(0, index)),
      fragment: index < 0 ? '' : decodeURIComponent(href.slice(index + 1)) };
  } catch { throw new Error('This link contains an invalid URL escape.'); }
}

function inTableNode(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (current.name === 'Table') return true;
  }
  return false;
}

// Locate only the clicked wiki destination, never a textual search through
// code or another link. A preview or table cell supplies its occurrence among equal hrefs.
export function wikiLinkTarget(state, href, { position, range, occurrence = 0, expectedCount } = {}) {
  const tree = ensureSyntaxTree(state, state.doc.length, 100);
  if (!tree) return null;
  const matches = [];
  const requested = splitNoteLink(href);
  const front = frontMatterEnd(state.doc.sliceString(0, Math.min(state.doc.length, 65536)));
  tree.iterate({ enter(node) {
    if (node.name !== 'WikiLink' || node.from < front) return;
    const target = node.node.getChild('WikiLinkTarget');
    const original = state.sliceDoc(target.from, target.to).trim();
    let destination;
    try { destination = splitNoteLink(original); } catch { return; }
    if (!requested || !destination || destination.path !== requested.path || destination.fragment !== requested.fragment) return;
    if (position !== undefined && (position < node.from || position > node.to)) return;
    if (range !== undefined && (node.from < range.from || node.to > range.to)) return;
    matches.push({
      from: target.from, to: target.to, href: original,
      aliased: Boolean(node.node.getChild('WikiLinkLabel')),
      inTable: inTableNode(node.node),
    });
  } });
  if (expectedCount !== undefined && matches.length !== expectedCount) return null;
  return matches[position === undefined ? occurrence : 0] ?? null;
}

export function wikiIdDestination(href, id, aliased = false, inTable = false) {
  const hash = href.indexOf('#');
  return id + (hash < 0 ? '' : href.slice(hash)) + (aliased ? '' : `${inTable ? '\\|' : '|'}${href}`);
}
