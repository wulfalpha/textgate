import { tabLabels } from './tabs.js';

// The tab bar: one ARIA tab per open document. `close` and `show` act on a tab;
// `beforeRender` runs when the bar's contents change.
export function createTabBar({ document, bar, tabs, dirty, show, close, run, focusEditor, beforeRender = () => {},
  mac = /Mac/.test(document.defaultView.navigator.platform) }) {
  // The tab bar is rebuilt only when a label, unsaved marker or the active tab changes.
  let key = '';
  function render() {
    const labels = tabLabels(tabs.list);
    const entries = tabs.list.map((tab) => ({ tab, label: labels.get(tab), changed: dirty(tab), active: tab === tabs.active }));
    const next = JSON.stringify(entries.map(({ tab, label, changed, active }) => [tab.id, label, tab.path, changed, active]));
    if (next === key) return;
    key = next;
    beforeRender();
    const focused = bar.contains(document.activeElement);
    const element = (tag, attributes, ...children) => {
      const node = document.createElement(tag);
      for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
      node.append(...children);
      return node;
    };
    bar.replaceChildren(...entries.map(({ tab, label, changed, active }) => element('div', { class: `tab-item${active ? ' active' : ''}`, role: 'presentation', 'data-tab': tab.id },
      element('button', { class: 'tab', role: 'tab', id: `tab-${tab.id}`, 'aria-selected': String(active), 'aria-controls': 'editor', tabindex: active ? '0' : '-1', title: tab.deleted ? `${tab.path} (moved to the trash; save to recreate)` : tab.path ?? 'Not saved yet' },
        element('span', { class: 'tab-label' }, label),
        ...(changed ? [element('span', { class: 'tab-dirty', 'aria-hidden': 'true' }, '●'), element('span', { class: 'visually-hidden' }, ', unsaved changes')] : [])),
      element('button', { class: 'tab-close', tabindex: '-1', 'aria-label': `Close ${label}`, title: 'Close tab' }, '×'))));
    const current = document.getElementById(`tab-${tabs.active.id}`);
    if (focused) current.focus();
    current.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
  const tabFor = (target) => tabs.list.find((tab) => String(tab.id) === target.closest('[data-tab]')?.dataset.tab);
  bar.addEventListener('click', (event) => {
    const tab = tabFor(event.target);
    if (!tab) return;
    if (event.target.closest('.tab-close')) run(() => close(tab));
    else show(tab);
  });
  // Middle-click closes, as in browsers.
  bar.addEventListener('auxclick', (event) => {
    const tab = event.button === 1 && tabFor(event.target);
    if (tab) { event.preventDefault(); run(() => close(tab)); }
  });
  bar.addEventListener('mousedown', (event) => { if (event.button === 1) event.preventDefault(); });
  // Arrow keys move between tabs and show each one; Delete closes; Enter or
  // Escape returns to the editor.
  bar.addEventListener('keydown', (event) => {
    const tab = tabFor(event.target);
    if (!tab) return;
    const list = tabs.list;
    const at = list.indexOf(tab);
    const target = { ArrowLeft: list[(at + list.length - 1) % list.length], ArrowRight: list[(at + 1) % list.length], Home: list[0], End: list.at(-1) }[event.key];
    if (target) {
      show(target, { focus: false });
      render();
      document.getElementById(`tab-${target.id}`).focus();
    } else if (event.key === 'Delete') run(() => close(tab));
    else if (['Enter', ' ', 'Escape'].includes(event.key)) { show(tab); focusEditor(); }
    else return;
    event.preventDefault();
  });
  // Tab switching keys, as in browsers: Ctrl+Tab and Ctrl+PageDown/PageUp, plus
  // Cmd+Shift+] / [ on macOS; Ctrl/Cmd+1-8 go to a tab and 9 to the last.
  function shortcut(event) {
    const mod = mac ? event.metaKey : event.ctrlKey;
    if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Tab') return tabs.step(event.shiftKey ? -1 : 1);
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && ['PageDown', 'PageUp'].includes(event.key)) return tabs.step(event.key === 'PageDown' ? 1 : -1);
    if (mac && event.metaKey && event.shiftKey && !event.altKey && ['BracketRight', 'BracketLeft'].includes(event.code)) return tabs.step(event.code === 'BracketRight' ? 1 : -1);
    const digit = /^Digit([1-9])$/.exec(event.code);
    if (mod && digit && !event.shiftKey && !event.altKey) return tabs.at(Number(digit[1])) ?? tabs.active;
    return null;
  }
  return { render, shortcut };
}
