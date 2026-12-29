// Formatting toolbar, block-type selector, and link dialog wiring.
// Inline commands route to a focused Live table cell; block-only controls
// disable while a cell editor is open so they never mutate the outer cursor.
const cellInlineCommands = new Set(['bold', 'italic', 'strike', 'code']);
const cellBlockCommands = new Set(['bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock', 'table']);

export function createToolbar({ document, view, format, undo, redo, undoDepth, redoDepth, isCellFocused, toggleCellInline, setPressed }) {
  const $ = (id) => document.getElementById(id);
  const commands = {
    bold: () => format.toggleInline(view, 'bold'), italic: () => format.toggleInline(view, 'italic'),
    strike: () => format.toggleInline(view, 'strike'), code: () => format.toggleInline(view, 'code'),
    bulletList: () => format.toggleList(view, 'bullet'), orderedList: () => format.toggleList(view, 'ordered'),
    taskList: () => format.toggleList(view, 'task'), blockquote: () => format.toggleQuote(view),
    codeBlock: () => format.toggleCodeBlock(view), table: () => format.insertTable(view),
    undo: () => undo(view), redo: () => redo(view),
  };

  function update() {
    const inCell = isCellFocused(document.activeElement);
    const { active, heading } = format.activeFormats(view.state);
    for (const button of document.querySelectorAll('[data-command]')) {
      const command = button.dataset.command;
      if (command === 'undo') button.disabled = !undoDepth(view.state);
      else if (command === 'redo') button.disabled = !redoDepth(view.state);
      else {
        if (cellBlockCommands.has(command)) button.disabled = inCell;
        if (command !== 'table') setPressed(button, !inCell && active.has(command));
      }
    }
    $('block-type').disabled = inCell;
    $('block-type').value = heading ? String(heading) : 'paragraph';
    $('edit-link').disabled = inCell;
    setPressed($('edit-link'), !inCell && active.has('link'));
  }

  for (const button of document.querySelectorAll('[data-command]')) {
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.onclick = () => {
      const command = button.dataset.command;
      if (isCellFocused(document.activeElement)) {
        if (cellInlineCommands.has(command)) { toggleCellInline(document.activeElement, command); return; }
        if (cellBlockCommands.has(command)) return;
        view.focus();
      }
      commands[command]();
      view.focus();
    };
  }
  $('block-type').onchange = (event) => {
    if (isCellFocused(document.activeElement)) return;
    format.setHeading(view, event.target.value === 'paragraph' ? 0 : Number(event.target.value));
    view.focus();
  };
  $('edit-link').onclick = () => {
    if (isCellFocused(document.activeElement)) return;
    $('link-url').value = format.linkAt(view.state)?.href ?? '';
    $('link-error').textContent = '';
    $('link-dialog').showModal();
    $('link-url').focus();
  };
  $('link-cancel').onclick = () => $('link-dialog').close();
  $('link-remove').onclick = () => {
    format.removeLink(view);
    $('link-dialog').close();
    view.focus();
  };
  $('link-form').onsubmit = (event) => {
    event.preventDefault();
    const href = $('link-url').value.trim();
    if (!href || /^\s*(javascript|vbscript|data):/i.test(href)) {
      $('link-error').textContent = 'Enter a web address, mailto: link, #anchor, or relative path.';
      return;
    }
    if (!format.applyLink(view, href)) {
      $('link-error').textContent = 'This is a reference link; edit its definition in the document.';
      return;
    }
    $('link-dialog').close();
    view.focus();
  };

  return { update };
}
