import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history, undoDepth } from '@codemirror/commands';
import { vim, getCM, Vim } from '@replit/codemirror-vim';
import { fullHeightVimCursor } from './vim-cursor.js';

// A real, single-line Vim buffer bounds operators, registers and motions to
// one cell. The outer editor still owns the saved document and its history.
export function vimCell(doc, label, atEnd, inline, onChange) {
  return new EditorView({
    doc, selection: { anchor: atEnd ? Math.max(0, doc.length - 1) : 0 },
    extensions: [
      vim(), fullHeightVimCursor, history(), EditorView.lineWrapping,
      EditorView.editorAttributes.of({ class: 'cm-lp-cell' }),
      EditorView.contentAttributes.of({ 'aria-label': label }),
      EditorState.transactionFilter.of(tr => {
        if (!tr.docChanged) return tr;
        const raw = tr.newDoc.toString(), value = inline(raw);
        if (value === raw) return tr;
        const anchor = inline(raw.slice(0, tr.newSelection.main.head)).length;
        return [tr, { sequential: true, changes: { from: 0, to: raw.length, insert: value },
          selection: { anchor: Math.min(value.length, anchor) } }];
      }),
      EditorView.updateListener.of(update => {
        if (!update.docChanged) return;
        const kind = update.transactions.some(tr => tr.isUserEvent('undo')) ? 'undo'
          : update.transactions.some(tr => tr.isUserEvent('redo')) ? 'redo' : 'edit';
        onChange(update.state.doc.toString(), {
          kind,
          beforeDepth: undoDepth(update.startState),
          afterDepth: undoDepth(update.state),
        });
      }),
    ],
  });
}

// Intercept only complete Visual-mode objects. Outside a table, leave Vim's
// tag objects and all pending commands alone.
export function visualObject(editor, event) {
  const state = getCM(editor)?.state.vim;
  if (!state?.visualMode || event.ctrlKey || event.metaKey || event.altKey ||
      !['c', 't'].includes(event.key)) return;
  const prefix = state.inputState.keyBuffer.join('');
  if (prefix === 'i' || prefix === 'a') return prefix + event.key;
}

export function selectObject(editor, from, to) {
  const cm = getCM(editor);
  if (cm?.state.vim.visualMode) Vim.handleKey(cm, '<Esc>', 'user');
  editor.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
  editor.focus();
}

// Don't intercept the motion in a command such as dh, 2j, or fL.
export function cellKey(editor, event) {
  const state = getCM(editor).state.vim;
  if (event.key === 'Tab') return 'Tab';
  if (state.insertMode || state.visualMode || state.status || state.inputState.operator ||
      state.inputState.keyBuffer.length || event.altKey) return;
  const { head } = editor.state.selection.main;
  const key = ({ h: 'ArrowLeft', j: 'ArrowDown', k: 'ArrowUp', l: 'ArrowRight' })[event.key] ?? event.key;
  if (key === 'ArrowLeft' && head > 0) return;
  if (key === 'ArrowRight' && head < editor.state.doc.length - 1) return;
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape', 'Enter'].includes(key)) return key;
}
