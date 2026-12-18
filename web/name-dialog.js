// Asks for a name in an app dialog. `submit(name)` may throw to show why and
// keep the dialog open; resolves with its result, or null if cancelled.
export function askName(document, { title, label = 'Name', value = '', hint = '', action = 'Create', selection = null, submit }) {
  const byId = (id) => document.getElementById(id);
  const dialog = byId('name-dialog');
  byId('name-title').textContent = title;
  byId('name-label').textContent = label;
  byId('name-hint').textContent = hint;
  byId('name-submit').textContent = action;
  byId('name-error').textContent = '';
  byId('name-input').value = value;
  return new Promise((resolve) => {
    let settled = false;
    let busy = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      byId('name-form').onsubmit = byId('name-cancel').onclick = null;
      dialog.removeEventListener('close', cancelled);
      if (dialog.open) dialog.close();
      resolve(result);
    };
    const cancelled = () => done(null);
    byId('name-form').onsubmit = async (event) => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      try { done(await submit(byId('name-input').value)); }
      catch (error) { byId('name-error').textContent = error?.message ?? String(error); busy = false; }
    };
    byId('name-cancel').onclick = cancelled;
    dialog.addEventListener('close', cancelled);
    dialog.showModal();
    byId('name-input').focus();
    if (selection) byId('name-input').setSelectionRange(...selection);
    else byId('name-input').select();
  });
}
