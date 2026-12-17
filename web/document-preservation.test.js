import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { history, undo, redo, isolateHistory } from '@codemirror/commands';
import { decodeDocument, encodeDocument, documentFormat, preserveDocumentFormat, normalizeLineEndings, snapshotDocument } from './document-format.js';
import { renameCandidates } from './rename-links.js';
import { renameTransaction } from './rename-dialog.js';

const bytes = (text) => new TextEncoder().encode(text);
const endings = ['\r\n', '\n', '\r'];
const alphabet = ['a', 'Z', ' ', '\t', 'é', 'e\u0301', '😀', '👩‍💻', '中', 'שלום', 'مرحبا', '[', ']', '*', '`'];
function random(seed) {
  let state = seed;
  return (max) => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) % max;
  };
}
const seedOverride = process.env.TEXTGATE_PRESERVATION_SEED;
if (seedOverride !== undefined && (!Number.isInteger(Number(seedOverride)) || Number(seedOverride) < 1 || Number(seedOverride) > 0xffffffff)) {
  throw new Error('TEXTGATE_PRESERVATION_SEED must be an integer from 1 to 4294967295.');
}
const seeds = seedOverride === undefined ? Array.from({ length: 32 }, (_, i) => 0x5eed0001 + i) : [Number(seedOverride)];

// An independent oracle: each Unicode scalar or logical line break carries its
// literal original spelling. Edits splice tokens, never CodeMirror line numbers
// or document-format metadata. No scalar is split at a surrogate boundary.
const visible = (model) => model.tokens.map((token) => token.break ? '\n' : token.raw).join('');
const saved = (model) => (model.bom ? '\ufeff' : '') + model.tokens.map((token) => token.raw).join('');
const tokensFor = (text, style) => Array.from(text, (raw) => raw === '\n' ? { break: true, raw: style } : { break: false, raw });
const unitsBefore = (tokens, index) => tokens.slice(0, index).reduce((sum, token) => sum + (token.break ? 1 : token.raw.length), 0);
function initial(pick) {
  const tokens = [];
  const lines = 1 + pick(8);
  for (let line = 0; line < lines; line++) {
    // Keep initial physical breaks separate, including CR followed later by LF.
    tokens.push(...tokensFor(alphabet[pick(alphabet.length)] + 'x  ', '\n'));
    if (line < lines - 1 || pick(2)) tokens.push({ break: true, raw: endings[pick(endings.length)] });
  }
  const counts = endings.map((ending) => tokens.filter((token) => token.break && token.raw === ending).length);
  const style = Math.max(...counts) ? endings[counts.indexOf(Math.max(...counts))] : '\n';
  return { tokens, style, bom: Boolean(pick(2)) };
}
function edited(model, changes) {
  let tokens = model.tokens.slice();
  for (const { from, to, insert } of [...changes].reverse()) tokens.splice(from, to - from, ...tokensFor(insert, model.style));
  // The documented exception: adjacent CR + LF would collapse two logical
  // breaks on disk. Spell the second break CRLF, preserving the blank line.
  tokens = tokens.map((token, i) => token.break && token.raw === '\n' && tokens[i - 1]?.break && tokens[i - 1].raw === '\r'
    ? { ...token, raw: '\r\n' } : token);
  return { ...model, tokens };
}
function editor(raw) {
  const decoded = decodeDocument(bytes(raw));
  let state = EditorState.create({ doc: decoded.text, extensions: [history({ minDepth: 256 }), preserveDocumentFormat(decoded.format)] });
  return { get state() { return state; }, dispatch(transaction) { state = transaction.state; } };
}
const serialize = (state) => encodeDocument(state.doc.toString(), state.field(documentFormat));
function verify(view, model, originalSnapshot, originalBytes) {
  assert.equal(view.state.doc.toString(), visible(model), 'editor text follows the token model');
  const actual = serialize(view.state), expected = saved(model);
  assert.deepEqual(bytes(actual), bytes(expected), 'saved bytes follow original token spellings');
  assert.equal(serialize(view.state), actual, 'saving twice is stable');
  const reopened = editor(actual);
  assert.equal(reopened.state.doc.toString(), visible(model), 'save/reopen keeps logical breaks and Unicode');
  assert.deepEqual(bytes(serialize(reopened.state)), bytes(expected), 'an unedited reopened file is byte-identical');
  assert.deepEqual(bytes(serialize(originalSnapshot)), originalBytes, 'prior editor snapshots stay immutable');
}

for (const seed of seeds) {
  test(`random edit/normalize/undo/redo preserves bytes (seed ${seed})`, () => {
    const pick = random(seed), original = initial(pick), raw = saved(original), view = editor(raw);
    const originalState = view.state, originalBytes = bytes(raw);
    const baseline = snapshotDocument(view.state);
    let states = [original], cursor = 0;
    const trace = [];
    const check = () => verify(view, states[cursor], originalState, originalBytes);
    const remember = (next) => { states = states.slice(0, cursor + 1); states.push(next); cursor++; };
    try {
      check();
      for (let step = 0; step < 96; step++) {
        const model = states[cursor], action = pick(10);
        if (action < 6) {
          const points = Array.from({ length: 4 }, () => pick(model.tokens.length + 1)).sort((a, b) => a - b);
          const insert = () => Array.from({ length: pick(5) }, () => pick(4) ? alphabet[pick(alphabet.length)] : '\n').join('');
          const changes = [{ from: points[0], to: points[1], insert: insert() }];
          if (pick(2) && points[2] > points[1]) changes.push({ from: points[2], to: points[3], insert: insert() });
          const next = edited(model, changes);
          if (visible(next) === visible(model)) continue;
          trace.push({ step, changes });
          view.dispatch(view.state.update({ changes: changes.map(({ from, to, insert }) => ({ from: unitsBefore(model.tokens, from), to: unitsBefore(model.tokens, to), insert })), annotations: isolateHistory.of('full') }));
          remember(next);
        } else if (action < 8) {
          trace.push({ step, undo: true });
          assert.equal(undo(view), cursor > 0);
          if (cursor > 0) cursor--;
        } else if (action === 8) {
          trace.push({ step, redo: true });
          assert.equal(redo(view), cursor < states.length - 1);
          if (cursor < states.length - 1) cursor++;
        } else {
          const style = endings[pick(endings.length)];
          const next = { ...model, style, tokens: model.tokens.map((token) => token.break ? { ...token, raw: style } : token) };
          trace.push({ step, normalize: style });
          const changed = saved(next) !== saved(model);
          assert.equal(normalizeLineEndings(view, style), changed);
          if (changed) remember(next);
        }
        check();
      }
      // Exhaust the actual editor history, checking every saved state, then
      // replay all redo states. This also catches history/format desynchronization.
      while (cursor > 0) { assert.ok(undo(view)); cursor--; check(); }
      assert.equal(undo(view), false);
      assert.ok(baseline.eq(snapshotDocument(view.state)), 'undo returns to the original clean baseline');
      while (cursor < states.length - 1) { assert.ok(redo(view)); cursor++; check(); }
      assert.equal(redo(view), false);
    } catch (error) {
      error.message += `\nReplay: TEXTGATE_PRESERVATION_SEED=${seed} node --test web/document-preservation.test.js\nTrace: ${JSON.stringify(trace)}`;
      throw error;
    }
  });
}

// Build expected destinations as the fixture is assembled, independently of the
// parser. Applying the actual rename transaction must alter just those spans.
for (const seed of seeds) {
  test(`targeted link patches preserve surrounding bytes (seed ${seed})`, async () => {
    const pick = random(seed), spans = [];
    let source = pick(2) ? '\ufeff' : '';
    const add = (text) => { source += text; };
    const line = () => {
      const ending = endings[pick(endings.length)];
      // Keep two intended fixture breaks from becoming one physical CRLF.
      add(source.endsWith('\r') && ending === '\n' ? '\r\n' : ending);
    };
    const target = (text, replacement) => { spans.push({ from: source.length, to: source.length + text.length, before: text, insert: replacement }); add(text); };
    add('---'); line(); add('title: "[[Old]]"'); line(); add('---'); line(); line();
    const count = 3 + pick(4), labels = ['ASCII', 'é', 'e\u0301', '😀', '👩‍💻', '中', 'שלום', 'مرحبا'];
    for (let n = 0; n < count; n++) {
      add(`${labels[pick(labels.length)]} [Keep this label](<`);
      target(`Old%20note${n}.md#part`, `New%20note${n}.md#part`);
      add('> "Keep title")  '); line();
      add('[[ '); target(`Old note${n}#part`, `New note${n}#part`); add(' |Keep alias]]'); line(); line();
    }
    add('[One][ref] [Two][ref]'); line(); line(); add('[ref]: <'); target('Old.md', 'New.md'); add('> "Title"'); line(); line();
    add('`[[Old]]` ![Image](Old.md) <!-- [[Old]] -->'); line(); line();
    add('```md'); line(); add('[[Old]] [Code](Old.md)'); line(); add('```');
    if (pick(2)) line();
    const actualSpans = (await renameCandidates([{ key: seed, text: source }]))[0].spans;
    assert.deepEqual(actualSpans.map(({ from, to }) => ({ from, to })), spans.map(({ from, to }) => ({ from, to })), `parser spans for seed ${seed}`);
    let expected = source;
    for (const span of [...spans].reverse()) expected = expected.slice(0, span.from) + span.insert + expected.slice(span.to);
    const view = editor(source), baseline = snapshotDocument(view.state);
    const bomLength = source.startsWith('\ufeff') ? 1 : 0;
    const logicalOffset = (offset) => source.slice(bomLength, offset).replace(/\r\n?/g, '\n').length;
    const edits = spans.map((span) => ({ ...span, from: logicalOffset(span.from), to: logicalOffset(span.to) }));
    view.dispatch(renameTransaction(view.state, edits));
    assert.deepEqual(bytes(serialize(view.state)), bytes(expected), `only destination bytes change for seed ${seed}`);
    assert.equal(baseline.eq(snapshotDocument(view.state)), false);
    assert.ok(undo(view)); assert.deepEqual(bytes(serialize(view.state)), bytes(source));
    assert.ok(baseline.eq(snapshotDocument(view.state)));
    assert.ok(redo(view)); assert.deepEqual(bytes(serialize(view.state)), bytes(expected));
    assert.throws(() => renameTransaction(view.state, edits), /source changed/, 'stale patches cannot overwrite new text');
    assert.deepEqual(bytes(serialize(view.state)), bytes(expected), 'rejected patches leave the document unchanged');
  });
}
