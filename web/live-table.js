import { getCM } from '@replit/codemirror-vim';
import { cellKey, selectObject, vimCell, visualObject } from './vim-cell.js';
import { syntaxTree } from '@codemirror/language';
import { isolateHistory, undo, redo } from '@codemirror/commands';
import { ViewPlugin, WidgetType } from '@codemirror/view';

// HTML omits the separator row. Empty cells don't have a TableCell node,
// so use the parser's pipes, which exclude escaped literal pipes.
export function cellRange(view, root, cell) {
  return bounds(view, root, cell);
}

function findTableRow(state, firstLine, index, number) {
  let table = null;
  syntaxTree(state).iterate({
    from: firstLine.from, to: firstLine.to,
    enter(ref) {
      if (ref.name === 'Table' && state.doc.lineAt(ref.from).from === firstLine.from) {
        table = ref.node;
        return false;
      }
    },
  });
  if (!table) return null;
  const want = index ? 'TableRow' : 'TableHeader';
  for (let child = table.firstChild; child; child = child.nextSibling) {
    if (child.name === want && state.doc.lineAt(child.from).number === number) return child;
  }
  return null;
}

function bounds(view, root, cell) {
  const { state } = view;
  const first = state.doc.lineAt(view.posAtDOM(root));
  const index = cell.parentElement.rowIndex;
  const number = first.number + index + (index ? 1 : 0);
  if (index < 0 || number > state.doc.lines) return;
  const row = findTableRow(state, first, index, number);
  if (!row) return;
  return rowBounds(state, row, cell.cellIndex);
}

function rowBounds(state, row, col) {
  const edges = row.getChildren('TableDelimiter').map(node => node.from);
  if (edges[0] !== row.from) edges.unshift(row.from - 1);
  if (edges.at(-1) !== row.to - 1) edges.push(row.to);
  if (col >= edges.length - 1) return;
  const start = edges[col] + 1, end = edges[col + 1];
  const text = state.sliceDoc(start, end);
  const left = text.trim() ? text.length - text.trimStart().length : Math.floor(text.length / 2);
  return { start, end, from: start + left, to: start + left + text.trim().length,
    openLeft: start === row.from, openRight: end === row.to };
}

function tableObject(state, pos, object) {
  let row = syntaxTree(state).resolveInner(pos, 1);
  while (row && row.parent?.name !== 'Table') row = row.parent;
  if (!row) return;
  const table = row.parent;
  if (object === 'at') return table;
  if (object === 'it') {
    const body = table.getChild('TableRow');
    if (body) return { from: body.from, to: table.to };
    return;
  }
  if (row.name === 'TableDelimiter') return;
  const col = row.getChildren('TableDelimiter').filter(p => p.from !== row.from && p.from < pos).length;
  const range = rowBounds(state, row, col);
  if (!range) return;
  return object === 'ic' ? range : { from: range.start, to: range.end };
}

export const tableSelections = ViewPlugin.fromClass(class {
  constructor(view) {
    this.key = event => {
      if (!view.contentDOM.contains(event.target) || event.target.closest('.cm-lp-cell')) return;
      const object = visualObject(view, event);
      if (!object) return;
      const range = tableObject(view.state, view.state.selection.main.head, object);
      if (!range) return;
      event.preventDefault();
      event.stopPropagation();
      selectObject(view, range.from, range.to);
    };
    this.view = view;
    view.dom.addEventListener('keydown', this.key, true);
  }
  destroy() { this.view.dom.removeEventListener('keydown', this.key, true); }
});

const widgets = new WeakMap();
const fields = new WeakMap();
export function cellPosition(target) {
  const input = target?.closest?.('.cm-lp-cell');
  const field = fields.get(input);
  if (field) return field.range.from + (field.inner?.state.selection.main.head ?? input.selectionStart);
}

export function activeCellEditor(target) {
  return fields.get(target?.closest?.('.cm-lp-cell'))?.inner;
}

export function isCellFocused(target) {
  return Boolean(fields.get(target?.closest?.('.cm-lp-cell')));
}

const cellMarks = { bold: '**', italic: '*', strike: '~~', code: '`' };
export function toggleCellInline(target, kind) {
  const input = target?.closest?.('.cm-lp-cell');
  const field = fields.get(input);
  const mark = cellMarks[kind];
  if (!field || !mark) return false;
  const { inner } = field;
  const text = inner ? inner.state.doc.toString() : input.value;
  const from = inner ? inner.state.selection.main.from : input.selectionStart;
  const to = inner ? inner.state.selection.main.to : input.selectionEnd;
  const len = mark.length;
  let editFrom = from, editTo = to, insert, selFrom, selTo;
  if (from >= len && text.slice(from - len, from) === mark && text.slice(to, to + len) === mark) {
    editFrom = from - len; editTo = to + len;
    insert = text.slice(from, to);
    selFrom = editFrom; selTo = editFrom + insert.length;
  } else if (to - from >= len * 2 && text.slice(from, from + len) === mark && text.slice(to - len, to) === mark) {
    insert = text.slice(from + len, to - len);
    selFrom = from; selTo = from + insert.length;
  } else {
    insert = mark + text.slice(from, to) + mark;
    selFrom = from + len; selTo = to + len;
  }
  if (inner) {
    inner.dispatch({ changes: { from: editFrom, to: editTo, insert }, selection: { anchor: selFrom, head: selTo }, userEvent: 'input.format' });
    inner.focus();
  } else {
    const next = text.slice(0, editFrom) + insert + text.slice(editTo);
    input.value = next;
    input.setSelectionRange(selFrom, selTo);
    field.change(next);
    input.focus();
  }
  return true;
}

// A pasted line break or an unescaped pipe would create another row or cell.
function inline(value) {
  return value.replace(/[\r\n]+/g, ' ').replace(/(\\*)\|/g, (pipe, slashes) =>
    slashes.length % 2 ? pipe : '\\' + pipe);
}

function neighbor(cell, key) {
  const row = cell.parentElement, rows = row.parentElement.parentElement.rows;
  const col = cell.cellIndex, i = row.rowIndex;
  switch (key) {
    case 'ArrowUp': return rows[i - 1]?.cells[col];
    case 'ArrowDown': return rows[i + 1]?.cells[col];
    case 'ArrowLeft': return row.cells[col - 1] ?? rows[i - 1]?.lastElementChild;
    case 'ArrowRight': return row.cells[col + 1] ?? rows[i + 1]?.firstElementChild;
  }
}

function edit(view, root, cell, session, atEnd = false) {
  const range = bounds(view, root, cell);
  if (!range) {
    // A renderer may have supplied a missing cell in a ragged row.
    // Never guess a source offset in that case.
    view.dispatch({ selection: { anchor: view.posAtDOM(root) } });
    view.focus();
    return;
  }
  const label = 'Markdown, row ' + (cell.parentElement.rowIndex + 1) + ', column ' + (cell.cellIndex + 1);
  let value = view.state.sliceDoc(range.from, range.to);
  const inner = getCM(view) ? vimCell(value, label, atEnd, inline, change) : null;
  const input = inner?.dom ?? root.ownerDocument.createElement('textarea');
  if (!inner) {
    input.classList.add('cm-lp-cell');
    input.rows = 1;
    input.setAttribute('aria-label', label);
    input.value = value;
    input.addEventListener('input', () => {
      const text = inline(input.value);
      if (text !== input.value) {
        const caret = inline(input.value.slice(0, input.selectionStart)).length;
        input.value = text;
        input.setSelectionRange(caret, caret);
      }
      change(text);
    });
  }
  // Keep the latest rendered children even if this cell is reopened while
  // its preview is still rendering. Other cells can finish independently.
  const preview = session.previews.get(cell) ?? { nodes: [...cell.childNodes] };
  session.previews.set(cell, preview);
  let dirty = false;
  const undoStack = [];
  const redoStack = [];
  fields.set(input, { range, inner, change });
  session.inner = inner;
  function resize() {
    if (inner) { view.requestMeasure(); return; }
    input.style.height = 'auto';
    input.style.height = Math.max(input.scrollHeight, 20) + 'px';
    view.requestMeasure();
  }
  function snapshot(depth) {
    return { source: session.source, from: range.from, to: range.to,
      openLeft: range.openLeft, openRight: range.openRight, value, depth };
  }
  function applySnapshot(entry) {
    session.source = entry.source;
    range.from = entry.from;
    range.to = entry.to;
    range.openLeft = entry.openLeft;
    range.openRight = entry.openRight;
    value = entry.value;
  }
  function change(text, meta) {
    if (view.state.readOnly || !view.dom.contains(input)) return;
    if (inner && meta?.kind === 'undo' && undoStack.length) {
      let steps = 0;
      while (undoStack.length && undoStack.at(-1).depth >= meta.afterDepth) {
        redoStack.push(snapshot(meta.beforeDepth));
        applySnapshot(undoStack.pop());
        if (!undo(view)) break;
        steps++;
      }
      if (steps && view.state.sliceDoc(range.from, range.to) === text) {
        value = text;
        if (root.isConnected) resize();
        return;
      }
      undoStack.length = 0;
      redoStack.length = 0;
    } else if (inner && meta?.kind === 'redo' && redoStack.length) {
      let steps = 0;
      while (redoStack.length && redoStack.at(-1).depth <= meta.afterDepth) {
        undoStack.push(snapshot(meta.beforeDepth));
        applySnapshot(redoStack.pop());
        if (!redo(view)) break;
        steps++;
      }
      if (steps && view.state.sliceDoc(range.from, range.to) === text) {
        value = text;
        if (root.isConnected) resize();
        return;
      }
      undoStack.length = 0;
      redoStack.length = 0;
    }
    const { from, to } = range;
    const doc = view.state.doc;
    if (doc.sliceString(from, to) === text) { value = text; return; }
    if (inner && meta) {
      undoStack.push(snapshot(meta.beforeDepth));
      redoStack.length = 0;
    }
    value = text;
    // Protect unbordered edge cells when clearing them, and keep a final
    // backslash from escaping a closing delimiter.
    const prefix = range.openLeft && (!value.trim() || /^(?:#|>|[-+*] |[0-9]+[.)] )/.test(value)) ? '| ' : '';
    const suffix = range.openRight && !value.trim() ? ' |' :
      doc.sliceString(to, to + 1) === '|' && value.match(/\\*$/)[0].length % 2 ? ' ' : '';
    const insert = prefix + value + suffix;
    const offset = from - view.posAtDOM(root);
    // A user may paste more than the rendering limit. The transaction still
    // applies, but the replacement widget will give way to editable source.
    session.source = session.source.slice(0, offset) + insert + session.source.slice(offset + to - from);
    range.from += prefix.length;
    range.to = range.from + value.length;
    if (prefix) range.openLeft = false;
    if (suffix) range.openRight = false;
    view.dispatch({ changes: { from, to, insert }, userEvent: 'input.type',
      annotations: inner ? isolateHistory.of('full') : dirty ? [] : isolateHistory.of('before') });
    dirty = true;
    if (root.isConnected) resize();
    else if (!view.dom.contains(input)) view.focus();
  }
  // Preserve the rendered column proportions while the cell contains raw Markdown.
  const table = cell.closest('table');
  const headers = [...table.rows[0].cells];
  const widths = headers.map(header => header.getBoundingClientRect().width);
  const total = widths.reduce((sum, width) => sum + width, 0);
  if (total) {
    headers.forEach((header, i) => { header.style.width = (100 * widths[i] / total) + '%'; });
    table.style.tableLayout = 'fixed';
  }
  function finish() {
    if (!cell.contains(input)) return;
    if (total) {
      table.style.tableLayout = '';
      headers.forEach(header => { header.style.width = ''; });
    }
    session.finish = null;
    session.inner = null;
    if (inner) queueMicrotask(() => inner.destroy());
    if (!dirty) {
      cell.replaceChildren(...preview.nodes);
      view.requestMeasure();
      return;
    }
    const row = cell.parentElement.rowIndex;
    const col = cell.cellIndex;
    cell.textContent = value;
    const pending = preview.nodes = [...cell.childNodes];
    // Render just the edited row with the original header and separator.
    // In particular, don't reload every image in a long table on each Tab.
    const lines = session.source.split('\n');
    const source = lines.slice(0, 2);
    if (row) source.push(lines[row + 1]);
    session.render(source.join('\n')).then(fragment => {
      const fresh = fragment.querySelector('table')?.rows[row ? 1 : 0]?.cells[col];
      if (!fresh || !root.isConnected || preview.nodes !== pending) return;
      preview.nodes = [...fresh.childNodes];
      if (!cell.querySelector('.cm-lp-cell')) {
        cell.replaceChildren(...preview.nodes);
        view.requestMeasure();
      }
    }, () => {});
  }
  session.finish = finish;
  input.addEventListener('focusout', event => {
    if (input.contains(event.relatedTarget)) return;
    // Vim temporarily moves focus into its search and Ex panels.
    if (inner) queueMicrotask(() => {
      if (!input.contains(input.ownerDocument.activeElement)) finish();
    });
    else finish();
  });
  input.addEventListener('keydown', event => {
    if (event.isComposing || (inner && !inner.contentDOM.contains(event.target))) return;
    const { shiftKey } = event;
    if (event.ctrlKey || event.metaKey) {
      const lower = event.key.toLowerCase();
      if (lower === 'b' || lower === 'i') {
        event.preventDefault();
        event.stopPropagation();
        toggleCellInline(input, lower === 'b' ? 'bold' : 'italic');
        return;
      }
      if (!inner && ['z', 'y'].includes(lower)) {
        event.preventDefault();
        view.focus();
        (shiftKey || lower === 'y' ? redo : undo)(view);
      }
      return;
    }
    const object = inner && visualObject(inner, event);
    if (object) {
      event.preventDefault();
      event.stopPropagation();
      if (object === 'ic') selectObject(inner, 0, inner.state.doc.length);
      else {
        const span = tableObject(view.state, range.from, object);
        if (span) {
          finish();
          selectObject(view, span.from, span.to);
        } else {
          // Clear pending 'i'/'a' prefix so header-only tables don't jam Vim.
          getCM(inner).state.vim.inputState.keyBuffer = [];
        }
      }
      return;
    }
    const key = inner ? cellKey(inner, event) : event.key;
    if (!key) return;
    const tab = key === 'Tab';
    const back = tab ? shiftKey : key === 'ArrowLeft' || key === 'ArrowUp';
    const leave = key === 'Escape' || key === 'Enter';
    if (!inner && !leave && !tab && (!key.startsWith('Arrow') || shiftKey || event.altKey ||
      input.selectionStart !== input.selectionEnd || input.selectionStart !== (back ? 0 : value.length))) return;
    const next = !leave && neighbor(cell, tab ? (back ? 'ArrowLeft' : 'ArrowRight') : key);
    if (!next && !tab && !leave) return;
    event.preventDefault();
    event.stopPropagation();
    finish();
    if (next) edit(view, root, next, session, back);
    else view.focus();
  }, true);
  cell.replaceChildren(input);
  resize();
  if (inner) inner.focus();
  else {
    input.focus();
    const caret = atEnd ? value.length : 0;
    input.setSelectionRange(caret, caret);
  }
}

// Preserve the focused input only for the exact transaction it just sent.
// Undo, document replacement and other edits get a fresh rendered widget.
export class TableWidget extends WidgetType {
  constructor(source, render) { super(); this.source = source; this.render = render; }
  eq(other) { return other.source === this.source && other.render === this.render; }
  updateDOM(root) {
    const session = widgets.get(root);
    return session?.render === this.render && session.source === this.source;
  }
  toDOM(view) {
    const root = view.dom.ownerDocument.createElement('div');
    const session = { source: this.source, render: this.render, previews: new WeakMap() };
    widgets.set(root, session);
    root.className = 'cm-lp-table';
    root.textContent = this.source;
    root.addEventListener('load', () => view.requestMeasure(), true);
    this.render(this.source).then(fragment => {
      root.replaceChildren(fragment);
      view.requestMeasure();
    }, () => {});
    let dragStart;
    root.addEventListener('mouseup', event => {
      const press = dragStart;
      dragStart = null;
      // Opening the editor can move another cell under a stationary pointer.
      if (event.button !== 0 || !press || Math.hypot(event.clientX - press.x, event.clientY - press.y) < 5) return;
      const start = press.cell, end = event.target.closest('th, td');
      if (!end || end === start) return;
      const a = bounds(view, root, start), b = bounds(view, root, end);
      if (!a || !b) return;
      session.finish?.();
      selectObject(view, Math.min(a.from, b.from), Math.max(a.to, b.to));
    });
    root.addEventListener('mousedown', event => {
      dragStart = null;
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.target.closest('.cm-lp-cell')) return;
      event.preventDefault();
      const cell = event.target.closest('th, td');
      if (cell && !view.state.readOnly) {
        dragStart = { cell, x: event.clientX, y: event.clientY };
        session.finish?.();
        edit(view, root, cell, session);
      } else {
        view.dispatch({ selection: { anchor: view.posAtDOM(root) } });
        view.focus();
      }
    });
    return root;
  }
  destroy(root) {
    const session = widgets.get(root);
    if (session?.inner) queueMicrotask(() => session.inner?.destroy());
  }
  ignoreEvent() { return true; }
}
