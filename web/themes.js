const starterLabels = new Map([
  ['dark.css', 'Naquda (dark.css)'],
  ['light.css', 'Abydos (light.css)'],
]);

const palette = new Set([
  'background', 'surface', 'sidebar', 'text', 'muted', 'border', 'border-soft',
  'hover', 'accent', 'on-accent', 'focus', 'warning', 'error', 'code-background',
  'gutter', 'selection', 'active-line', 'backdrop', 'syntax-keyword', 'syntax-string',
  'syntax-number',
].map(name => '--tg-' + name));

function validSetting(style, name, value) {
  if (name === 'color-scheme') return ['light', 'dark'].includes(value);
  // Only literal values can enter the generated stylesheet. Exclude escapes,
  // comments, rule delimiters, resource references and deferred substitutions.
  if (palette.has(name)) {
    if (!/^(?:#[\da-f]+|[a-z]+|(?:rgb|hsl)a?\([\d.,% +\-\/]+\))$/i.test(value)) return false;
    style.color = '';
    style.color = value;
    return Boolean(style.color);
  }
  if (!['--tg-font-ui', '--tg-font-mono', '--tg-font-document'].includes(name)) return false;
  if (!/^[\p{L}\p{N} _,'".-]+$/u.test(value)) return false;
  style.fontFamily = '';
  style.fontFamily = value;
  return Boolean(style.fontFamily);
}

// Theme files support a small subset of CSS. Rebuild rules from known settings
// so even !important selectors cannot override document formatting.
function themeSettings(document, source) {
  const style = document.createElement('span').style;
  const css = source.replace(/\/\*[\s\S]*?\*\//g, ' ').trim();
  const system = css.match(/^@media \(prefers-color-scheme: dark\) \{([\s\S]*)\}$/);
  const settings = [];
  let ignored = false;
  const rules = (system?.[1] ?? css).trim();
  const block = /([^{}]*)\{([^{}]*)\}\s*/y;
  let position = 0;
  while (position < rules.length) {
    const match = block.exec(rules);
    if (!match) { ignored = true; break; }
    position = block.lastIndex;
    const [, selector, body] = match;
    if (selector.trim() !== ':root') { ignored = true; continue; }
    for (const declaration of body.split(';')) {
      if (!declaration.trim()) continue;
      const split = declaration.indexOf(':');
      const name = declaration.slice(0, split).trim();
      const value = declaration.slice(split + 1).trim();
      if (split > 0 && validSetting(style, name, value)) settings.push(name + ': ' + value + ';');
      else ignored = true;
    }
  }
  const root = settings.length ? ':root { ' + settings.join(' ') + ' }' : '';
  return {
    css: system && root ? '@media (prefers-color-scheme: dark) { ' + root + ' }' : root,
    ignored,
  };
}

export function applyTheme(document, css) {
  let sheet = document.getElementById('custom-theme');
  if (!sheet) {
    sheet = document.createElement('style');
    sheet.id = 'custom-theme';
    document.head.append(sheet);
  }
  const theme = themeSettings(document, css);
  sheet.textContent = theme.css;
  return theme.ignored ? 'Unsupported theme rules ignored. Use starter colors and fonts in :root.' : null;
}

export function setupThemes({ document, desktop, invoke }) {
  const $ = (id) => document.getElementById(id);
  const picker = $('theme-select');
  const reload = $('theme-reload');
  let selected = '';
  let running = false;
  let resetQueued = false;
  async function update(selection = null, announce = true) {
    if (running) {
      if (selection === '') resetQueued = true;
      return;
    }
    running = true;
    picker.disabled = reload.disabled = true;
    try {
      const state = await invoke('theme_state', { selection });
      const options = [['', 'Default'], ['system', 'System (light or dark)'], ...state.themes.map((name) => [name, starterLabels.get(name) ?? name])];
      picker.replaceChildren(...options.map(([value, label]) => {
        const option = document.createElement('option');
        option.value = value; option.textContent = label; return option;
      }));
      selected = state.selected;
      picker.value = selected;
      const themeWarning = applyTheme(document, state.css);
      $('theme-directory').textContent = state.directory;
      if (state.warning || themeWarning || announce) $('status').textContent = state.warning ?? themeWarning ?? `Theme: ${picker.selectedOptions[0]?.textContent ?? 'Default'}`;
    } catch (error) {
      picker.value = selected;
      $('status').textContent = `Theme error: ${error.message ?? error}`;
    } finally {
      running = false;
      picker.disabled = reload.disabled = false;
      if (resetQueued) { resetQueued = false; await update(''); }
    }
  }
  picker.onchange = () => update(picker.value);
  reload.onclick = () => update();
  $('theme-info').onclick = () => $('theme-dialog').showModal();
  $('theme-close').onclick = () => $('theme-dialog').close();
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.altKey && event.code === 'Digit0') {
      event.preventDefault();
      // Recovery works even when custom CSS has hidden the controls.
      applyTheme(document, '');
      if (desktop) update('');
    }
  });
  if (!desktop) {
    picker.disabled = reload.disabled = true;
    $('theme-directory').textContent = 'CSS theme files are available in the desktop app (npm run tauri dev).';
    return Promise.resolve();
  }
  return update(null, false);
}
