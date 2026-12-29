// One native scan at a time. Typing, refreshing and closing invalidate older
// responses; no stale result can become an Enter/click target.
export function askQuickSearch(document, { query, delay = 150, interval = 5000, content = false, capture = () => ({ unchanged: () => true }) }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('quick-search-dialog'), input = $('quick-search-input'), list = $('quick-search-results');
  const previousFocus = document.activeElement;
  $('quick-search-title').textContent = content ? 'Search Folder' : 'Quick Note Search';
  document.querySelector('label[for="quick-search-input"]').textContent = content ? 'Text in notes (ignores case)' : 'Filename or note ID';
  list.setAttribute('aria-label', content ? 'Matching text' : 'Matching notes');
  let painted = null;
  const identity = (entry) => JSON.stringify([entry.path, entry.from ?? null, entry.to ?? null]);
  let timer, revision = 0, running = false, queued = false, settled = false, busy = true, entries = [], selected = 0;
  input.value = ''; list.replaceChildren(); input.removeAttribute('aria-activedescendant');
  $('quick-search-warning').textContent = '';
  return new Promise((resolve) => {
    const finish = (entry = null) => {
      if (settled) return; settled = true; clearTimeout(timer);
      input.oninput = input.onkeydown = null;
      $('quick-search-cancel').onclick = $('quick-search-refresh').onclick = null;
      dialog.removeEventListener('cancel', cancel); dialog.removeEventListener('close', closed);
      if (dialog.open) dialog.close();
      const target = previousFocus?.isConnected ? previousFocus : document.querySelector('#editor .cm-content');
      target?.focus?.();
      resolve(entry);
    };
    const cancel = (event) => { event.preventDefault(); finish(); };
    const closed = () => finish();
    const select = (index) => {
      selected = index;
      [...list.children].forEach((row, i) => row.setAttribute('aria-selected', String(i === selected)));
      if (entries.length) {
        input.setAttribute('aria-activedescendant', `quick-note-${selected}`);
        list.children[selected]?.scrollIntoView?.({ block: 'nearest' });
      } else input.removeAttribute('aria-activedescendant');
    };
    const choose = (index) => {
      if (painted && !painted.unchanged()) { invalidate(); return; }
      if (!busy && entries[index]) finish(entries[index]);
    };
    const schedule = (wait) => { clearTimeout(timer); if (!settled) timer = setTimeout(scan, wait); };
    const invalidate = () => {
      painted = null; revision++; busy = true; entries = []; list.replaceChildren(); input.removeAttribute('aria-activedescendant');
      list.setAttribute('aria-busy', 'true'); $('quick-search-status').textContent = 'Searching notes…';
      $('quick-search-warning').textContent = ''; schedule(delay);
    };
    async function scan() {
      if (settled) return;
      if (running) { queued = true; return; }
      running = true; queued = false;
      const version = revision, text = input.value;
      let snapshot;
      try {
        snapshot = capture();
        const result = await query(text, snapshot);
        if (settled || version !== revision || input.value !== text) return;
        if (!snapshot.unchanged()) { invalidate(); return; }
        painted = snapshot;
        // Selection can change while a periodic scan is running. Preserve the
        // currently highlighted path, not the one highlighted when it started.
        const previous = entries[selected] && identity(entries[selected]);
        entries = result.entries; busy = false; list.replaceChildren();
        $('quick-search-warning').textContent = result.warnings.length ? `Partial results: ${result.warnings.join(' ')}` : '';
        $('quick-search-status').textContent = entries.length ? `${entries.length} ${content ? (entries.length === 1 ? 'match' : 'matches') : (entries.length === 1 ? 'note' : 'notes')}. ↑/↓ to select, Enter to open.`
          : content && !text ? 'Type text to search note contents.' : result.warnings.length ? 'No matches in the notes checked.' : content ? 'No matching text.' : 'No matching notes.';
        entries.forEach((entry, i) => {
          const row = document.createElement('div'); row.id = `quick-note-${i}`; row.setAttribute('role', 'option');
          row.title = entry.path;
          if (content) {
            const title = document.createElement('span'), context = document.createElement('span');
            title.textContent = `${entry.label}:${entry.line}`;
            context.className = 'search-context';
            const start = entry.from - entry.context_from, end = entry.to - entry.context_from;
            const mark = document.createElement('mark'); mark.textContent = entry.context.slice(start, end);
            context.append(entry.context.slice(0, start), mark, entry.context.slice(end));
            row.append(title, context);
          } else row.textContent = entry.label;
          row.onmousedown = (event) => event.preventDefault();
          row.onclick = () => choose(i); list.append(row);
        });
        select(Math.max(0, entries.findIndex((entry) => identity(entry) === previous)));
      } catch (error) {
        if (!settled && version === revision && snapshot && !snapshot.unchanged()) { invalidate(); return; }
        if (!settled && version === revision) {
          busy = true; entries = []; list.replaceChildren(); input.removeAttribute('aria-activedescendant');
          $('quick-search-status').textContent = error?.message ?? String(error);
        }
      } finally {
        running = false;
        if (!settled) {
          list.setAttribute('aria-busy', String(busy));
          if (queued || version !== revision) schedule(0);
          else if (!content || input.value || entries.length) schedule(interval);
        }
      }
    }
    input.oninput = invalidate;
    input.onkeydown = (event) => {
      if (event.isComposing) return;
      if (['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) event.preventDefault();
      if (event.key === 'Escape') finish();
      else if (event.key === 'Enter') choose(selected);
      else if (!busy && entries.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) select((selected + (event.key === 'ArrowDown' ? 1 : entries.length - 1)) % entries.length);
    };
    $('quick-search-refresh').onclick = invalidate;
    $('quick-search-cancel').onclick = () => finish();
    dialog.addEventListener('cancel', cancel); dialog.addEventListener('close', closed);
    dialog.showModal(); input.focus(); invalidate();
  });
}
