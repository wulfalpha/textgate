import { listCommands, searchCommands } from './commands.js';
import { appDialogOpen } from './menus.js';

// Resolve with an action ID only after the dialog has released focus.
// The caller owns dispatch and any subsequent dialogs.
export function askCommand(document, contextual = []) {
  if (appDialogOpen(document)) return Promise.resolve(null);
  const $ = id => document.getElementById(id);
  const dialog = $('dhd-dialog'), input = $('dhd-input'), list = $('dhd-results');
  const previous = document.activeElement;
  const commands = listCommands(document).concat(contextual);
  const mac = /Mac/.test(document.defaultView.navigator.platform);
  const controller = new document.defaultView.AbortController();
  const { signal } = controller;
  let matches, selected;

  return new Promise(resolve => {
    function finish(id = null) {
      if (signal.aborted) return;
      controller.abort();
      if (dialog.open) dialog.close();
      const group = previous?.closest('#menubar details');
      const target = group && !group.open ? group.querySelector('summary')
        : previous?.isConnected ? previous : document.querySelector('#editor .cm-content');
      target?.focus({ preventScroll: true });
      resolve(id);
    }

    function select(index) {
      list.children[selected]?.setAttribute('aria-selected', 'false');
      selected = index;
      const row = list.children[index];
      if (!row) {
        input.removeAttribute('aria-activedescendant');
        return;
      }
      row.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', row.id);
      row.scrollIntoView?.({ block: 'nearest' });
    }

    function render() {
      matches = searchCommands(commands, input.value);
      list.replaceChildren(...matches.map(command => {
        const row = document.createElement('div');
        row.id = 'dhd-option-' + command.id;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-disabled', String(Boolean(command.disabledReason)));
        row.setAttribute('aria-selected', 'false');
        if (command.checked !== null) row.setAttribute('aria-checked', String(command.checked));
        row.textContent = (command.checked ? '✓ ' : '') + command.label;
        const detail = document.createElement('small');
        detail.textContent = command.disabledReason ?? command.shortcut?.replace('CmdOrCtrl', mac ? 'Cmd' : 'Ctrl') ?? '';
        row.append(detail);
        return row;
      }));
      const count = matches.length;
      const first = matches.findIndex(command => !command.disabledReason);
      $('dhd-status').textContent = count === 0 ? 'No matching commands'
        : count + (count === 1 ? ' command' : ' commands') + (first < 0 ? ' · None available' : '');
      list.scrollTop = 0;
      select(first);
    }

    input.addEventListener('input', render, { signal });
    input.addEventListener('keydown', event => {
      if (event.isComposing || !['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      if (event.key === 'Escape') return finish();
      if (selected < 0) return;
      if (event.key === 'Enter') {
        if (!event.repeat) finish(matches[selected].id);
        return;
      }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      let next = selected;
      do {
        next = (next + step + matches.length) % matches.length;
      } while (matches[next].disabledReason);
      select(next);
    }, { signal });
    list.addEventListener('mousedown', event => event.preventDefault(), { signal });
    list.addEventListener('click', event => {
      const row = event.target.closest('[role="option"]');
      if (!row) return;
      const command = matches[Array.from(list.children).indexOf(row)];
      if (command && !command.disabledReason) finish(command.id);
    }, { signal });
    $('dhd-cancel').addEventListener('click', () => finish(), { signal });
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(); }, { signal });
    // A previous invocation's queued close event can arrive after reopening.
    dialog.addEventListener('close', () => { if (!dialog.open) finish(); }, { signal });
    input.value = '';
    dialog.showModal();
    input.focus();
    render();
  });
}
