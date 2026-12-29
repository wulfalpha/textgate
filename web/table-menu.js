import { syntaxTree } from '@codemirror/language';
import { isolateHistory } from '@codemirror/commands';
import { tableEdits } from './table-edits.js';
import { frontMatterEnd } from './markdown-structure.js';

const alignments = ['Left', 'Center', 'Right', 'Default'];

// Use parser boundaries for source rows so escaped pipes and empty cells
// don't shift the column index. Only the separator row has plain pipe syntax.
function tableColumn(state, pos, column) {
  // At line end the forward syntax lookup misses the row or its closing pipe.
  const line = state.doc.lineAt(pos);
  if (column == null && pos === line.to && line.length) pos--;
  let table = syntaxTree(state).resolveInner(pos, 1);
  while (table && table.name !== 'Table') table = table.parent;
  if (!table || table.from < frontMatterEnd(state.doc.sliceString(0, 65536))) return null;
  const separator = table.getChild('TableDelimiter');
  if (!separator) return null;
  const text = state.sliceDoc(separator.from, separator.to);
  const start = text.startsWith('|') ? 1 : 0;
  if (column == null) {
    if (pos >= separator.from && pos < separator.to) {
      column = text.slice(start, pos - separator.from).split('|').length - 1;
    } else {
      const row = table.childAfter(pos);
      if (!row || !['TableHeader', 'TableRow'].includes(row.name) || pos < row.from) return null;
      column = 0;
      for (let child = row.firstChild; child && child.from < pos; child = child.nextSibling) {
        if (child.name === 'TableDelimiter' && child.from !== row.from) column++;
      }
    }
  }
  const parts = text.slice(start).split('|');
  const part = parts[column];
  if (!part || !/^\s*:?-+:?\s*$/.test(part)) return null;
  const marker = part.trim();
  const from = separator.from + start + parts.slice(0, column).reduce((n, p) => n + p.length + 1, 0)
    + part.indexOf(marker);
  const width = parts.length - (parts.at(-1).trim() ? 0 : 1);
  return { from, to: from + marker.length, marker, column, width, table, separator, line: state.doc.lineAt(pos) };
}

function alignedMarker(marker, alignment) {
  const dashes = marker.replaceAll(':', '');
  return (alignment === 'Left' || alignment === 'Center' ? ':' : '') + dashes
    + (alignment === 'Right' || alignment === 'Center' ? ':' : '');
}

export function tableCommands(view, pos = view.state.selection.main.head, column) {
  if (view.state.readOnly) return [];
  const target = tableColumn(view.state, pos, column);
  if (!target) return [];
  const { from, to, marker } = target;
  const doc = view.state.doc;
  const commands = alignments.map(alignment => {
    const insert = alignedMarker(marker, alignment);
    return {
      id: 'table-align-' + alignment.toLowerCase(),
      label: alignment === 'Default' ? 'Default alignment' : 'Align ' + alignment.toLowerCase(),
      checked: marker === insert,
      changes: () => ({ from, to, insert }),
    };
  });
  const actions = commands.concat(tableEdits(doc, target)).map(command => ({
    ...command,
    column: target.column,
    execute() {
      if (view.state.doc !== doc || view.state.readOnly || command.checked) return;
      view.dispatch({ changes: command.changes(), annotations: isolateHistory.of('full'), userEvent: 'input' });
    },
  }));
  if (view.dom.classList.contains('cm-live')) {
    actions.push({
      id: 'table-source', label: 'Edit table as Markdown', column: target.column, checked: null,
      execute() {
        if (view.state.doc !== doc) return;
        view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
        view.focus();
      },
    });
  }
  return actions;
}

// HTML excludes the Markdown separator row. Resolve the clicked row even
// when the editor cursor is outside the rendered table.
function widgetPosition(view, widget, cell) {
  const { state } = view;
  const doc = state.doc;
  const first = doc.lineAt(view.posAtDOM(widget));
  const index = cell.parentElement.rowIndex;
  const number = first.number + index + (index > 0 ? 1 : 0);
  if (index < 0 || number > doc.lines) return null;
  let table = null;
  syntaxTree(state).iterate({
    from: first.from, to: first.to,
    enter(ref) {
      if (ref.name === 'Table' && doc.lineAt(ref.from).from === first.from) {
        table = ref.node;
        return false;
      }
    },
  });
  if (!table) return null;
  const want = index > 0 ? 'TableRow' : 'TableHeader';
  for (let child = table.firstChild; child; child = child.nextSibling) {
    if (child.name === want && doc.lineAt(child.from).number === number) return child.from;
  }
  return null;
}

// posAtCoords snaps clicks in empty margins to the nearest text position.
function sourcePosition(view, event) {
  if (!event.target.closest('.cm-line')) return null;
  const x = event.clientX, y = event.clientY;
  const pos = view.posAtCoords({ x, y });
  if (pos == null) return null;
  const line = view.state.doc.lineAt(pos);
  const range = view.dom.ownerDocument.createRange();
  for (const offset of [pos, pos - 1]) {
    if (offset < line.from || offset >= line.to) continue;
    const start = view.domAtPos(offset, 1), end = view.domAtPos(offset + 1, -1);
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    for (const rect of range.getClientRects()) {
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return offset;
    }
  }
  return null;
}

export function setupTableMenu(view) {
  const document = view.dom.ownerDocument;
  const window = document.defaultView;
  let close;
  view.contentDOM.addEventListener('contextmenu', event => {
    close?.();
    if (view.state.readOnly) return;
    const widget = event.target.closest('.cm-lp-table');
    const cell = event.target.closest('th, td');
    if (widget && !cell) return;
    const pos = widget ? widgetPosition(view, widget, cell) : sourcePosition(view, event);
    if (pos == null) return;
    const commands = tableCommands(view, pos, widget ? cell.cellIndex : null);
    if (!commands.length) return;
    event.preventDefault();
    const { column } = commands[0];
    const menu = document.createElement('div');
    menu.className = 'menu-popup table-menu';
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Table actions for column ' + (column + 1));
    const outside = e => { if (!menu.contains(e.target)) close(); };
    close = () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', close);
      menu.onfocusout = null;
      menu.remove();
      close = null;
    };
    let previousGroup;
    for (const command of commands) {
      const button = document.createElement('button');
      button.textContent = command.label;
      const group = command.id.split('-')[1];
      if (previousGroup && group !== previousGroup) button.classList.add('table-section');
      previousGroup = group;
      if (command.checked !== null) button.setAttribute('aria-pressed', String(command.checked));
      button.onmousedown = e => e.preventDefault();
      button.onclick = () => {
        close();
        command.execute();
        view.focus();
      };
      menu.append(button);
    }
    menu.onkeydown = e => {
      if (e.key === 'Escape') { close(); view.focus(); }
      else if (e.key === 'ArrowDown') (e.target.nextElementSibling ?? menu.firstChild).focus();
      else if (e.key === 'ArrowUp') (e.target.previousElementSibling ?? menu.lastChild).focus();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    menu.onfocusout = e => { if (!menu.contains(e.relatedTarget)) close(); };
    document.body.append(menu);
    menu.style.left = Math.max(0, Math.min(event.clientX, window.innerWidth - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(0, Math.min(event.clientY, window.innerHeight - menu.offsetHeight)) + 'px';
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', close);
    menu.querySelector('[aria-pressed=true]').focus();
  });
}
