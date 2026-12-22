import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { undoDepth, redoDepth } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';
import { ensureSyntaxTree, forceParsing } from '@codemirror/language';
import { closeSearchPanel } from '@codemirror/search';
import { fencedLanguage } from './source-language.js';
import { installDom, closeDom } from './test-dom.js';

// Exercise the actual app wiring in a DOM. Native file dialogs remain a desktop check.
// main.js starts once per process, so these steps share one app and run in order.
test('app wiring', async (t) => {
  const dom = installDom(readFileSync(new URL('../index.html', import.meta.url), 'utf8'));
  t.after(() => closeDom(dom));
  const $ = (id) => document.getElementById(id);
  const { flushDetails, handleAppKeydown, approveQuit } = await import('./main.js');
  const view = EditorView.findFromDOM(document.querySelector('.cm-editor'));
  assert.ok(forceParsing(view, view.state.doc.length, 1000));
  const text = () => view.state.doc.toString();
  const replace = (insert) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } });
  const original = text();
  const press = (key, keyCode, options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true, ...options });
    view.contentDOM.dispatchEvent(event);
    return event;
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const tabButtons = () => [...document.querySelectorAll('#tabbar [role="tab"]')];
  const selected = () => tabButtons().map((button) => button.getAttribute('aria-selected'));
  const nativeKey = (key, platform = 'Win32', shiftKey = false) => {
    const event = new window.KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey, cancelable: true });
    handleAppKeydown(event, { native: true, platform });
    return event;
  };
  const key = (init) => {
    const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    view.contentDOM.dispatchEvent(event);
    return event;
  };
  let first;

  await t.test('starts in Live mode and switches sidebar views', async () => {
    assert.equal(document.querySelector('main').dataset.mode, 'live');
    assert.ok(view.dom.classList.contains('cm-live'));
    assert.ok(view.contentDOM.querySelector('.tok-strikethrough'), 'strikethrough is styled');
    assert.equal($('dirty').textContent, '');
    assert.equal($('vim').disabled, false);
    assert.equal($('editor-status').textContent, 'Live');
    assert.equal($('toggle-preview').disabled, true);
    $('toggle-outline').click();
    assert.ok(document.querySelector('main').classList.contains('hide-outline'));
    $('toggle-outline').click();
    // The sidebar shows Files or Outline; folders need the desktop app.
    assert.equal($('outline-panel').hidden, false);
    $('sidebar-files').click();
    assert.equal($('files-panel').hidden, false);
    assert.equal($('outline-panel').hidden, true);
    assert.equal($('view-files').getAttribute('aria-pressed'), 'true');
    assert.match($('files-empty').textContent, /desktop app/);
    $('sidebar-backlinks').click();
    assert.equal($('backlinks-panel').hidden, false);
    assert.equal($('files-panel').hidden, true);
    assert.equal($('view-backlinks').getAttribute('aria-pressed'), 'true');
    assert.equal(window.localStorage.getItem('textgate.sidebar.v2'), 'backlinks');
    assert.equal(window.localStorage.getItem('textgate.sidebar'), 'outline', 'older builds retain a recognized sidebar choice');
    $('sidebar-backlinks').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.equal($('sidebar-link-health').getAttribute('aria-selected'), 'true');
    assert.equal($('link-health-panel').hidden, false);
    assert.equal($('backlinks-panel').hidden, true);
    assert.equal($('view-link-health').getAttribute('aria-pressed'), 'true');
    assert.equal(window.localStorage.getItem('textgate.sidebar'), 'outline');
    $('sidebar-link-health').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.equal($('sidebar-files').getAttribute('aria-selected'), 'true');
    $('view-outline').click();
    assert.equal($('outline-panel').hidden, false);
    assert.equal($('sidebar-outline').getAttribute('aria-selected'), 'true');
  });

  const palette = $('dhd-dialog'), query = $('dhd-input');
  palette.showModal = () => { palette.open = true; };
  palette.close = () => { palette.open = false; };
  const openPalette = value => {
    assert.ok(press('p', 80, { ctrlKey: true }).defaultPrevented);
    assert.equal(document.activeElement, query);
    query.value = value;
    query.dispatchEvent(new window.Event('input'));
  };
  const paletteKey = async key => {
    query.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
    await tick();
    assert.equal(palette.open, false);
  };

  await t.test('DHD switches modes and reflects Preview availability and changes on reopen', async () => {
    openPalette('split view');
    assert.equal($('dhd-option-toggle-preview').getAttribute('aria-disabled'), 'true');
    await paletteKey('Escape');
    openPalette('source');
    await paletteKey('Enter');
    assert.equal($('view-source').getAttribute('aria-pressed'), 'true');
    for (const checked of ['true', 'false']) {
      openPalette('split view');
      assert.equal($('dhd-option-toggle-preview').getAttribute('aria-checked'), checked);
      await paletteKey('Enter');
      assert.equal(document.querySelector('main').classList.contains('hide-preview'), checked === 'true');
    }
    openPalette('live');
    await paletteKey('Enter');
    assert.equal(text(), original);
  });

  await t.test('switching modes leaves the Markdown unchanged', async () => {
    $('mode-source').click();
    assert.ok(!view.dom.classList.contains('cm-live'));
    assert.equal($('view-source').getAttribute('aria-pressed'), 'true');
    assert.equal(text(), original);
    await flushDetails();
    assert.match($('preview').textContent, /Welcome to Textgate/);
    $('toggle-preview').click();
    assert.ok(document.querySelector('main').classList.contains('hide-preview'));
    $('toggle-preview').click();
    $('mode-live').click();
    assert.equal(text(), original);
  });

  await t.test('edits in either mode share one undo history', async () => {
    // Edits made in either mode share one history.
    view.dispatch({ changes: { from: 2, insert: 'Edited ' } });
    $('mode-source').click();
    assert.match(text(), /^# Edited Welcome/);
    // The dot is decoration; screen readers get words instead.
    assert.equal($('dirty').querySelector('[aria-hidden="true"]').textContent, '●');
    assert.equal($('dirty').querySelector('.visually-hidden').textContent, 'Unsaved changes');
    await flushDetails();
    assert.match($('outline').textContent, /Edited Welcome/);
    assert.match($('preview').textContent, /Edited Welcome/);
    $('mode-live').click();
    $('edit-undo').click();
    assert.equal(text(), original);
    assert.equal($('dirty').textContent, '');
    $('edit-redo').click();
    assert.match(text(), /# Edited Welcome/);
    $('edit-undo').click();
  });

  await t.test('line-ending changes mark the tab unsaved and can be undone', async () => {
    // Format-only changes must participate in dirty tracking and Undo/Redo.
    const endingsDialog = $('line-endings-dialog');
    endingsDialog.showModal = () => endingsDialog.setAttribute('open', '');
    endingsDialog.close = () => endingsDialog.removeAttribute('open');
    $('normalize-endings').click();
    assert.ok(endingsDialog.hasAttribute('open'));
    assert.equal($('line-ending-style').value, 'lf');
    $('line-ending-style').value = 'crlf';
    $('apply-line-endings').click();
    assert.equal(text(), original);
    assert.ok(!endingsDialog.hasAttribute('open'));
    assert.match($('dirty').textContent, /Unsaved changes/);
    $('edit-undo').click();
    assert.equal($('dirty').textContent, '');
    $('edit-redo').click();
    assert.match($('dirty').textContent, /Unsaved changes/);
    $('edit-undo').click();
    assert.equal($('dirty').textContent, '');
  });

  await t.test('toolbar commands edit only their markup', async () => {
    // Toolbar commands edit only their markup.
    replace('Title\n=====\n\n__Hello__ there\n\n* untouched\n');
    view.dispatch({ selection: { anchor: text().indexOf('there'), head: text().indexOf('there') + 5 } });
    document.querySelector('[data-command="bold"]').click();
    assert.equal(text(), 'Title\n=====\n\n__Hello__ **there**\n\n* untouched\n');
    assert.equal(document.querySelector('[data-command="bold"]').getAttribute('aria-pressed'), 'true');
    $('block-type').value = '2';
    $('block-type').dispatchEvent(new window.Event('change'));
    assert.equal(text(), 'Title\n=====\n\n## __Hello__ **there**\n\n* untouched\n');
  });

  await t.test('toolbar lists start on an empty document in both modes', async () => {
    // Starting a list from the toolbar works before any text has been typed,
    // with the caret after the new marker in either editor mode.
    for (const mode of ['live', 'source']) {
      $(`mode-${mode}`).click();
      for (const [command, marker] of [['bulletList', '- '], ['orderedList', '1. '], ['taskList', '- [ ] ']]) {
        replace('');
        document.querySelector(`[data-command="${command}"]`).click();
        assert.equal(text(), marker);
        assert.equal(view.state.selection.main.head, marker.length);
        assert.ok(view.hasFocus);
      }
      replace('');
      document.querySelector('[data-command="orderedList"]').click();
      view.dispatch(view.state.replaceSelection('first'));
      const enter = new window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
      view.contentDOM.dispatchEvent(enter);
      assert.equal(enter.defaultPrevented, true);
      assert.equal(text(), '1. first\n2. ');
      view.dispatch(view.state.replaceSelection('second'));
      $('mode-source').click();
      await flushDetails();
      assert.deepEqual([...$('preview').querySelectorAll('ol > li')].map((item) => item.textContent), ['first', 'second']);
    }
    $('mode-live').click();
  });

  await t.test('Find and Replace open the search panel', async () => {
    $('find').click();
    assert.equal(document.querySelector('main').dataset.mode, 'live');
    assert.ok(document.querySelector('.cm-search input[name="search"]'));
    $('replace').click();
    assert.equal(document.activeElement.getAttribute('name'), 'replace');
    closeSearchPanel(view);
  });

  await t.test('HTML, footnotes and front matter survive mode switches', async () => {
    // HTML, footnotes and front matter are ordinary text in both modes.
    const rich = '---\ntitle: Keep\n---\n<!-- preserve -->\n\nNote[^1].\n\n[^1]: Text\n';
    replace(rich);
    $('mode-source').click();
    $('mode-live').click();
    assert.equal(text(), rich);
  });

  await t.test('document content cannot take over the app', async () => {
    // Document content can't take over app elements, block shortcuts, or throw.
    $('mode-source').click();
    replace('<span id="status">Doc</span>\n\n<dialog open>Trap</dialog>\n\n[bad](#%E0%A4%A) [jump](#target)\n\n<span id="target">Target</span>\n');
    await flushDetails();
    assert.ok($('status').closest('footer'));
    assert.equal($('preview').querySelector('dialog'), null);
    const errors = [];
    window.addEventListener('error', (event) => errors.push(event.message));
    $('preview').querySelector('a[href^="#%E0"]').click();
    assert.deepEqual(errors, []);
    assert.equal($('status').textContent, 'Link: #%E0%A4%A');
    let scrolled = null;
    window.HTMLElement.prototype.scrollIntoView = function () { scrolled = this.id; };
    $('preview').querySelector('a[href="#target"]').click();
    assert.equal(scrolled, 'user-content-target');
    const save = new window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(save);
    assert.equal(save.defaultPrevented, true);
  });

  await t.test('fenced code is highlighted and Tab indents in Source mode', async () => {
    $('mode-source').click();
    assert.equal(fencedLanguage('unknown-language'), null);
    assert.equal(fencedLanguage(''), null);
    assert.equal(fencedLanguage('rust').name, 'Rust');
    for (const label of ['python', 'py', 'Python']) {
      replace('```' + label + '\ndef greet():\n    return "hello"\n```');
      // Wait for the same lazy language description used by the Markdown parser.
      await fencedLanguage(label).load();
      ensureSyntaxTree(view.state, view.state.doc.length, 1000);
      forceParsing(view, view.state.doc.length, 1000);
      assert.ok([...view.contentDOM.querySelectorAll('.tok-keyword')].some((el) => el.textContent === 'def'));
      assert.ok([...view.contentDOM.querySelectorAll('.tok-string')].some((el) => el.textContent.includes('hello')));
    }
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
    assert.equal(press('Tab', 9).defaultPrevented, true);
    assert.equal(view.state.doc.line(2).text, '  def greet():');
    assert.equal(press('Tab', 9, { shiftKey: true }).defaultPrevented, true);
    assert.equal(view.state.doc.line(2).text, 'def greet():');
    assert.equal(document.activeElement, view.contentDOM);

    view.dispatch({ selection: { anchor: view.state.doc.line(2).from, head: view.state.doc.line(3).to } });
    press('Tab', 9);
    assert.equal(view.state.doc.line(2).text, '  def greet():');
    assert.equal(view.state.doc.line(3).text, '      return "hello"');
    press('Tab', 9, { shiftKey: true });
    assert.equal(view.state.doc.line(3).text, '    return "hello"');
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
  });

  await t.test('cancelling DHD preserves unsaved CodeMirror selections and history in both modes', async () => {
    for (const mode of ['live', 'source']) {
      $('mode-' + mode).click();
      view.focus();
      view.dispatch({ selection: { anchor: 9, head: 2 } });
      const before = view.state;
      assert.ok($('dirty').textContent);
      openPalette('save');
      await paletteKey('Escape');
      assert.equal(document.activeElement, view.contentDOM);
      assert.equal(view.state.doc, before.doc);
      assert.ok(view.state.selection.eq(before.selection));
      assert.equal(undoDepth(view.state), undoDepth(before));
      assert.equal(redoDepth(view.state), redoDepth(before));
      assert.ok($('dirty').textContent);
    }
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
  });

  await t.test('Vim works in Live mode', async () => {
    // Vim works in both modes.
    $('mode-live').click();
    $('vim').click();
    assert.match($('editor-status').textContent, /^Live · Vim NORMAL/);
    openPalette('themes');
    await paletteKey('Escape');
    assert.match($('editor-status').textContent, /^Live · Vim NORMAL/);
    press('i', 73);
    await tick();
    assert.equal(getCM(view).state.vim.insertMode, true);
    assert.match($('editor-status').textContent, /^Live · Vim INSERT/, 'before opening');
    openPalette('save');
    await paletteKey('Escape');
    assert.equal(getCM(view).state.vim.insertMode, true);
    assert.match($('editor-status').textContent, /^Live · Vim INSERT/);
    assert.equal(press('Tab', 9).defaultPrevented, true);
    assert.match(view.state.doc.line(2).text, /^\s+def greet/);
    press('Escape', 27);
    $('vim').click();
  });

  await t.test('relative line numbers toggle in place and survive mode changes', async () => {
    // Relative line numbers switch on and off in place and survive a mode change.
    $('relative-numbers').click();
    assert.equal($('relative-numbers').getAttribute('aria-pressed'), 'true');
    assert.ok(view.dom.classList.contains('cm-relative-numbers'));
    assert.ok(view.dom.querySelector('.cm-lineNumber-current'));
    $('mode-source').click();
    assert.ok(view.dom.classList.contains('cm-relative-numbers'));
    $('mode-live').click();
    $('relative-numbers').click();
    assert.ok(!view.dom.classList.contains('cm-relative-numbers'));
    assert.equal(view.dom.querySelector('.cm-lineNumber-current'), null);
  });

  await t.test('Escape then Tab leaves the editor', async () => {
    // Escape then Tab is CodeMirror's built-in keyboard-focus escape hatch.
    press('Escape', 27);
    const beforeTab = text();
    assert.equal(press('Tab', 9).defaultPrevented, false);
    assert.equal(text(), beforeTab);
  });

  await t.test('F6 and Shift+F6 cycle the visible panes', async () => {
    // F6 cycles tabs → outline → editor → preview; Shift+F6 goes back; hidden panes are skipped.
    await flushDetails();
    const f6 = (shiftKey = false) => {
      const event = new window.KeyboardEvent('keydown', { key: 'F6', shiftKey, bubbles: true, cancelable: true });
      document.activeElement.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
    };
    view.focus();
    f6();
    assert.equal(document.activeElement.getAttribute('role'), 'tab', 'Live mode has no preview pane');
    assert.equal(document.activeElement.getAttribute('aria-selected'), 'true');
    f6();
    assert.ok($('outline').contains(document.activeElement));
    f6();
    assert.ok(view.hasFocus);
    $('mode-source').click();
    view.focus();
    f6();
    assert.equal(document.activeElement, $('preview'));
    f6(true);
    assert.ok(view.hasFocus);
    $('toggle-outline').click();
    f6(true);
    assert.equal(document.activeElement.getAttribute('role'), 'tab', 'a hidden outline is skipped');
    $('toggle-outline').click();
    $('mode-live').click();
  });

  await t.test('large documents render the preview on request', async () => {
    // Large documents keep preview rendering explicit, and the outline is complete
    // even when headings lie beyond CodeMirror's currently parsed viewport.
    $('mode-source').click();
    replace('# Large\n\n' + 'ordinary words '.repeat(72000) + '\n\n# Last heading\n');
    await flushDetails();
    assert.match($('preview-note').textContent, /updates on request/);
    assert.match($('outline').textContent, /Last heading/);
    await $('refresh-preview').onclick();
    assert.equal($('preview-note').hidden, true);
    assert.match($('preview').textContent, /Last heading/);
    const firstOutlineButton = $('outline').firstChild;
    await flushDetails();
    assert.equal($('outline').firstChild, firstOutlineButton, 'unchanged outline buttons are retained');
    replace('small again');
    await flushDetails();
    assert.equal($('preview-note').hidden, true);
    assert.equal($('preview').textContent.trim(), 'small again');
  });

  await t.test('new tabs have their own document and undo history; settings are global', async () => {
    // Tabs. New opens a tab with its own document and undo history.
    first = text();
    assert.equal(tabButtons().length, 1);
    assert.match(tabButtons()[0].textContent, /^Untitled\.md●, unsaved changes$/);
    $('new').click();
    assert.deepEqual(selected(), ['false', 'true']);
    assert.equal(text(), '');
    assert.equal(tabButtons()[1].textContent, 'Untitled-2.md');
    assert.equal(document.querySelector('[data-command="undo"]').disabled, true, 'a new tab has no undo history');
    $('new').click();
    assert.equal(tabButtons().length, 2, 'an empty Untitled tab is reused');
    replace('second tab');
    // Settings are global: they follow every tab.
    $('mode-source').click();
    $('relative-numbers').click();
    assert.equal(key({ key: 'Tab', ctrlKey: true }).defaultPrevented, true);
    assert.equal(text(), first, 'Ctrl+Tab wraps to the first tab');
    assert.ok(!view.dom.classList.contains('cm-live'));
    assert.ok(view.dom.classList.contains('cm-relative-numbers'));
    assert.ok(view.hasFocus);
    $('edit-undo').click();
    assert.notEqual(text(), first, 'undo history stays with its tab');
    $('edit-redo').click();
    assert.equal(text(), first);
    key({ key: 'PageDown', ctrlKey: true });
    assert.equal(text(), 'second tab');
    key({ key: '1', code: 'Digit1', ctrlKey: true });
    assert.equal(text(), first);
    key({ key: '9', code: 'Digit9', ctrlKey: true });
    assert.equal(text(), 'second tab', '9 is the last tab');
    $('relative-numbers').click();
    $('mode-live').click();
  });

  await t.test('arrow keys in the tab bar switch tabs', async () => {
    // Arrow keys in the tab bar show each tab and keep focus in the bar.
    tabButtons()[1].focus();
    tabButtons()[1].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    assert.equal(text(), first);
    assert.equal(document.activeElement, tabButtons()[0]);
    assert.deepEqual(selected(), ['true', 'false']);
    assert.equal(document.title, '• Untitled.md — Textgate');
  });

  await t.test('app shortcuts reach their actions on each platform', async () => {
    // Windows keeps a page fallback even after native menus have been installed.
    // macOS/Linux continue to leave these keys to their native accelerators.
    assert.equal(nativeKey('s', 'MacIntel').defaultPrevented, false);
    assert.equal(nativeKey('s', 'Linux x86_64').defaultPrevented, false);
    assert.equal(nativeKey('s').defaultPrevented, true);
    await tick();
    assert.match($('status').textContent, /desktop|tauri dev/, 'Ctrl+S reaches the save action');
    assert.equal($('quick-search').dataset.shortcut, 'CmdOrCtrl+Shift+P');
    assert.equal(nativeKey('P', 'MacIntel', true).defaultPrevented, false);
    assert.equal(nativeKey('P', 'Linux x86_64', true).defaultPrevented, false);
    assert.equal(nativeKey('P', 'Win32', true).defaultPrevented, true);
    await tick();
    assert.match($('status').textContent, /desktop app to search/, 'Ctrl+Shift+P reaches Quick Note Search');
    assert.equal($('search-folder').dataset.shortcut, 'CmdOrCtrl+Shift+F');
    for (const platform of ['Win32', 'MacIntel', 'Linux x86_64']) {
      const event = new window.KeyboardEvent('keydown', { key: 'F', ctrlKey: true, shiftKey: true, cancelable: true });
      handleAppKeydown(event, { native: true, platform });
      assert.equal(event.defaultPrevented, platform === 'Win32');
    }
    await tick();
    assert.match($('status').textContent, /desktop app to search workspace contents/);
    // Ctrl/Cmd+Alt+N matches the physical N key, since Alt changes the character.
    const noteKey = (platform, options = {}) => {
      const event = new window.KeyboardEvent('keydown', { key: '˜', code: 'KeyN', ctrlKey: true, altKey: true, cancelable: true, ...options });
      handleAppKeydown(event, { native: true, platform });
      return event;
    };
    assert.equal(noteKey('MacIntel').defaultPrevented, false, 'the native accelerator handles it');
    assert.equal(noteKey('Win32', { shiftKey: true }).defaultPrevented, false);
    assert.equal(noteKey('Win32', { code: 'KeyM' }).defaultPrevented, false);
    assert.equal(noteKey('Win32').defaultPrevented, true);
    await tick();
    assert.match($('status').textContent, /create notes in a folder/, 'Ctrl+Alt+N reaches New Note');
  });

  await t.test('DHD routes shortcuts, releases the runner and rechecks enabled state', async () => {
    const dialog = $('dhd-dialog'), input = $('dhd-input');
    const choose = query => {
      input.value = query;
      input.dispatchEvent(new window.Event('input'));
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    };
    for (const platform of ['MacIntel', 'Linux x86_64', 'Win32']) {
      const mac = platform === 'MacIntel';
      const event = new window.KeyboardEvent('keydown', {
        key: 'p', ctrlKey: !mac, metaKey: mac, cancelable: true,
      });
      handleAppKeydown(event, { native: true, platform });
      assert.equal(event.defaultPrevented, platform === 'Win32');
      assert.equal(dialog.open, platform === 'Win32');
    }
    $('status').textContent = '';
    choose('quick note');
    await tick();
    assert.equal(dialog.open, false);
    assert.match($('status').textContent, /desktop app to search/);

    const themes = $('theme-dialog');
    let opened = 0;
    themes.showModal = () => {
      assert.equal(dialog.open, false);
      opened++;
      themes.open = true;
    };
    assert.ok(press('p', 80, { metaKey: true }).defaultPrevented);
    choose('colors');
    choose('colors');
    await tick();
    assert.equal(opened, 1);
    assert.equal(themes.open, true);
    press('p', 80, { ctrlKey: true });
    assert.equal(dialog.open, false);
    themes.open = false;
    $('command-palette').click();
    assert.equal(dialog.open, true);
    $('theme-info').disabled = true;
    choose('colors');
    await tick();
    $('theme-info').disabled = false;
    assert.equal(opened, 1);
  });

  await t.test('closing a tab with unsaved changes asks first', async () => {
    // Closing a tab with unsaved changes asks first; the right-hand tab is shown next.
    window.confirm = () => false;
    assert.equal(nativeKey('w').defaultPrevented, true);
    await tick();
    assert.equal(tabButtons().length, 2);
    assert.equal(text(), first);
    window.confirm = () => true;
    assert.equal(nativeKey('w').defaultPrevented, true);
    await tick();
    assert.equal(tabButtons().length, 1);
    assert.equal(text(), 'second tab');
  });

  await t.test('quit during a close gives feedback; closing the last tab leaves Untitled', async () => {
    // Quit arriving while a close is still settling must give feedback.
    $('close-tab').click();
    $('quit').click();
    assert.match($('status').textContent, /file operation is still in progress/);
    await tick();
    // Closing the last tab leaves an empty Untitled one.
    assert.equal(tabButtons().length, 1);
    assert.equal(text(), '');
    assert.equal($('dirty').textContent, '');
    assert.equal(document.querySelector('[data-command="undo"]').disabled, true);
  });

  await t.test('the close button closes a tab', async () => {
    // The close button and middle-click close a tab as well.
    $('new').click();
    replace('third');
    $('new').click();
    assert.equal(tabButtons().length, 2);
    document.querySelector('#tabbar .tab-close').click();
    await tick();
    assert.equal(tabButtons().length, 1);
    await flushDetails();
  });

  await t.test('a tab changed during the quit prompt needs its own approval', async () => {
    // A tab that becomes dirty while a quit prompt is open needs its own approval.
    replace('first unsaved tab');
    let quitPrompts = 0;
    window.confirm = () => {
      quitPrompts++;
      if (quitPrompts === 1) { $('new').click(); replace('second unsaved tab'); }
      return true;
    };
    assert.equal(await approveQuit(), true);
    assert.equal(quitPrompts, 2);
  });

  await t.test('wiki links use the app handler instead of navigating', async () => {
    // Wiki links render without changing source, and both click and keyboard
    // activation use the app handler rather than navigating the webview.
    $('mode-source').click();
    replace('[[Next note|Alias]]');
    await flushDetails();
    const wiki = $('preview').querySelector('a[data-wikilink="true"]');
    assert.equal(wiki.textContent, 'Alias');
    wiki.click();
    await tick();
    assert.match($('status').textContent, /desktop app/);
    view.dispatch({ selection: { anchor: 5 } });
    const follow = new window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(follow);
    await tick();
    assert.equal(follow.defaultPrevented, true);
    assert.equal(text(), '[[Next note|Alias]]');
    await flushDetails();
  });

  view.destroy();
});
