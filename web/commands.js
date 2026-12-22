// Only these application menu actions are discoverable through DHD.
const aliases = new Map([
  ['new', ['blank document', 'new tab']],
  ['new-note', ['create note']],
  ['open', ['open file']],
  ['open-folder', ['workspace']],
  ['quick-search', ['filename', 'note ID']],
  ['save', ['write']],
  ['save-as', ['save copy']],
  ['search-folder', ['full text', 'search workspace']],
  ['find', ['find text']],
  ['view-live', ['rendered']],
  ['view-source', ['markdown', 'raw text']],
  ['toggle-preview', ['split view']],
  ['toggle-outline', ['toggle sidebar']],
  ['view-files', ['file browser']],
  ['view-outline', ['headings']],
  ['view-backlinks', ['incoming links']],
  ['view-link-health', ['broken links', 'missing images']],
  ['vim', ['keybindings', 'modal editing']],
  ['theme-info', ['palette', 'colors', 'colours', 'appearance']],
  ['shortcuts', ['keybindings', 'hotkeys']],
]);

// Take a fresh snapshot when opening the palette. The HTML menu remains
// the source of truth even when the native menu hides it.
export function listCommands(document) {
  const buttons = document.querySelectorAll('body > #menubar > details > .menu-popup > button');
  return Array.from(buttons).filter(button => aliases.has(button.id)).map(button => ({
    id: button.id,
    label: button.textContent.trim(),
    shortcut: button.dataset.shortcut ?? null,
    checked: button.hasAttribute('aria-pressed') ? button.getAttribute('aria-pressed') === 'true' : null,
    disabledReason: button.disabled
      ? (button.id === 'toggle-preview' ? 'Requires Source mode' : 'Currently unavailable')
      : null,
  }));
}

function normalize(text) {
  return text.trim().replace(/(?:…|\.\.\.)$/, '').trimEnd().toLowerCase();
}

export function searchCommands(commands, query) {
  const term = normalize(query);
  if (!term) return commands;

  // Append in menu order within each rank. Each command appears at most once.
  const exact = [], prefixes = [], substrings = [], synonyms = [];
  for (const command of commands) {
    const label = normalize(command.label);
    if (label === term) exact.push(command);
    else if (label.startsWith(term)) prefixes.push(command);
    else if (label.includes(term)) substrings.push(command);
    else if (aliases.get(command.id)?.some(alias => normalize(alias).includes(term))) synonyms.push(command);
  }
  return [...exact, ...prefixes, ...substrings, ...synonyms];
}
