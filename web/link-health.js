// Open the source of an issue; never follow its broken destination or create it.
export async function openHealthIssue(entry, { findOpen, show, open, current, select }) {
  if (entry.document != null) {
    const tab = await findOpen(entry.document);
    if (!tab) throw new Error('The source tab closed. Refresh Link Health.');
    show(tab);
  } else await open(entry.path);
  if (!entry.line) return; // Duplicate-ID entries point at files, not link text.
  const doc = current();
  if (entry.line < 1 || entry.line > doc.lines) throw new Error('The source changed. Refresh Link Health.');
  const line = doc.line(entry.line), offset = entry.column - 1;
  if (offset < 0 || offset > line.length || !entry.context ||
      line.text.slice(entry.context_column, entry.context_column + entry.context.length) !== entry.context) {
    throw new Error('The source changed. Refresh Link Health.');
  }
  select({ anchor: line.from + offset });
}

export function renderLinkHealth({ document, container, status, warning, open, checkImages = false }, { busy, result, error }) {
  if (busy) {
    container.setAttribute('aria-busy', 'true');
    for (const button of container.querySelectorAll('button')) button.disabled = true;
    status.textContent = checkImages ? 'Checking note links and local images…' : 'Checking note links…';
    return;
  }
  container.setAttribute('aria-busy', 'false');
  const fingerprint = JSON.stringify([result, error, checkImages]);
  const unchanged = container.dataset.health === fingerprint;
  container.dataset.health = fingerprint;
  warning.textContent = result?.warnings?.length ? `Partial results: ${result.warnings.join(' ')}` : '';
  const checked = result && `${result.scanned} ${result.scanned === 1 ? 'note' : 'notes'} checked`;
  status.textContent = error ?? (result.entries.length
    ? `${result.entries.length} ${result.entries.length === 1 ? 'issue' : 'issues'} · ${checked}`
    : result.warnings.length ? 'No issues found in the links checked; the scan is incomplete.' : `No ${checkImages ? "link or image" : "note-link"} issues found · ${checked}`);
  if (unchanged) { for (const button of container.querySelectorAll('button')) button.disabled = false; return; }
  container.replaceChildren();
  const entries = result?.entries ?? [];
  const image = (entry) => entry.kind.endsWith('_image');
  const ordered = checkImages ? [...entries.filter((e) => !image(e)), ...entries.filter(image)] : entries;
  let group;
  for (const entry of ordered) {
    if (checkImages && group !== image(entry)) {
      group = image(entry);
      const heading = document.createElement('h3');
      heading.textContent = group ? 'Local images' : 'Note links';
      container.append(heading);
    }
    const button = document.createElement('button'); button.type = 'button';
    const title = document.createElement('span'), message = document.createElement('span');
    title.textContent = `${entry.label}${entry.line ? `:${entry.line}` : ''}`;
    message.textContent = entry.message;
    button.append(title, message);
    if (entry.context) { const context = document.createElement('span'); context.textContent = entry.context; button.append(context); }
    button.title = entry.path; button.onclick = () => open(entry);
    container.append(button);
  }
}
