import { cellPosition } from './live-table.js';
import { appDialogOpen } from './menus.js';
import { noteLinkAt } from './note-links.js';

// App-wide keys: F6 pane cycling, tab switching, and the Ctrl/Cmd shortcuts the
// page must handle itself (on Windows, or when no native menu is installed).
export function createAppKeys({ document, navigator, view, tabs, isTauri, run, nativeMenus, tabShortcut, showTab,
  focusSidebar, previewVisible, follow, save }) {
  const byId = (id) => document.getElementById(id);
  // F6 and Shift+F6 move focus between the visible panes, as in browsers and
  // many editors, so keyboard users need not Tab through every toolbar button.
  function cyclePanes(backwards) {
    const main = document.querySelector('main');
    const panes = [
      [byId('tabbar'), () => byId(`tab-${tabs.active.id}`)?.focus()],
      !main.classList.contains('hide-outline') && [document.querySelector('main > aside'), focusSidebar],
      [byId('editor'), () => view.focus()],
      previewVisible() && [byId('preview'), () => byId('preview').focus()],
    ].filter(Boolean);
    const current = panes.findIndex(([pane]) => pane.contains(document.activeElement));
    const next = current === -1 ? (backwards ? panes.length - 1 : 0) : (current + (backwards ? panes.length - 1 : 1)) % panes.length;
    panes[next][1]();
  }
  function handle(event, { native = Boolean(nativeMenus()), platform = navigator.platform } = {}) {
    if (appDialogOpen(document)) return;
    if (event.key === 'F6' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      cyclePanes(event.shiftKey);
      return;
    }
    const switchTo = tabShortcut(event);
    if (switchTo) {
      event.preventDefault();
      event.stopPropagation();
      showTab(switchTo, { focus: !byId('tabbar').contains(document.activeElement) });
      return;
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    // Ctrl/Cmd+Alt+N: match the physical key, since Alt changes the character.
    if (event.altKey) {
      if (event.code !== 'KeyN' || event.shiftKey || (native && !/Win/.test(platform))) return;
      event.preventDefault();
      event.stopPropagation();
      byId('new-note').click();
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'enter' && !event.shiftKey && view.dom.contains(event.target)) {
      const position = cellPosition(event.target) ?? view.state.selection.main.head;
      const link = noteLinkAt(view.state, position);
      if (link) {
        // Handle before CodeMirror's default Mod+Enter (insert blank line).
        event.preventDefault();
        event.stopPropagation();
        void run(() => follow({ ...link, position }));
        return;
      }
      if (cellPosition(event.target) != null) event.preventDefault();
    }
    // Many layouts need Shift for +, which the Ctrl/Cmd+= menu shortcut misses.
    if (key === '+' && isTauri()) { event.preventDefault(); byId('zoom-in').click(); return; }
    // WebView2 can deliver these keys to the page without invoking the native
    // menu accelerator. Keep the capture handler as a fallback on Windows.
    // Keys consumed by Tauri's native accelerator loop never reach this handler.
    if (native && !/Win/.test(platform)) return;
    if (isTauri() && ['=', '-', '0'].includes(key)) {
      event.preventDefault();
      byId({ '=': 'zoom-in', '-': 'zoom-out', 0: 'zoom-reset' }[key]).click();
      return;
    }
    if (key === 'f' && event.shiftKey) {
      event.preventDefault(); event.stopPropagation(); byId('search-folder').click(); return;
    }
    if (!['n', 'o', 's', 'q', 'w', 'p'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'w') byId('close-tab').click();
    if (key === 'n') byId('new').click();
    if (key === 'o') byId('open').click();
    if (key === 'p') byId(event.shiftKey ? 'quick-search' : 'command-palette').click();
    if (key === 's') run(() => save(event.shiftKey));
    if (key === 'q') byId('quit').click();
  }
  return { handle };
}
