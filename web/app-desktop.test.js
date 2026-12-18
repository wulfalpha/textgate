import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { installDom, closeDom } from './test-dom.js';

// Boot the app as the desktop build, with native commands mocked, to cover the
// start-up wiring the browser-mode tests skip: session restore and the pending
// rename warning.
test('desktop start-up restores the recorded session and shows a pending rename', async (t) => {
  const dom = installDom(readFileSync(new URL('../index.html', import.meta.url), 'utf8'));
  t.after(() => closeDom(dom));
  const $ = (id) => document.getElementById(id);
  globalThis.isTauri = true;
  t.after(() => { delete globalThis.isTauri; });
  const calls = [];
  let nextDocument = 1;
  mockWindows('main');
  mockIPC((command) => {
    calls.push(command);
    switch (command) {
      case 'new_document': return nextDocument++;
      case 'restore_session': return {
        tabs: [{ document: 40, path: '/notes/Draft.md', contents: 'Recovered text', dirty: true, anchor: 3, head: 3 }],
        active: 0, warnings: [],
      };
      case 'pending_note_rename': return { token: 'r1', from: '/notes/Old.md', to: '/notes/New.md', written: 1, pending: 2, error: null };
      case 'take_open_requests': return [];
      case 'plugin:menu|new': return [1, 'menu'];
      case 'workspace': return null;
      case 'theme_state': return { themes: [], selected: '', css: '', directory: '/config/themes' };
      // Never answer, so the recurring disk check does not keep the test running.
      case 'poll_disk_changes': return new Promise(() => {});
      default: return null;
    }
  });

  // Start-up tasks share one status line, so keep every message it shows.
  const statuses = [];
  new window.MutationObserver(() => statuses.push($('status').textContent))
    .observe($('status'), { childList: true, characterData: true, subtree: true });

  await import('./main.js');
  const deadline = Date.now() + 5000;
  while ($('rename-recovery-warning').hidden || !statuses.some((text) => /^Recovered/.test(text))) {
    if (Date.now() > deadline) assert.fail(`start-up did not finish; status messages: ${JSON.stringify(statuses)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.ok(statuses.includes('Recovered 1 unsaved tab. Save to keep the recovered text.'));
  assert.deepEqual(statuses.filter((text) => /error/i.test(text)), [], 'start-up reports no errors');
  const tabs = [...document.querySelectorAll('#tabbar [role="tab"]')];
  assert.equal(tabs.length, 1, 'the restored tab replaces the blank Untitled tab');
  assert.match(tabs[0].textContent, /^Draft\.md●/);
  assert.equal(document.querySelector('.cm-content').textContent, 'Recovered text');
  assert.equal($('recovery-warning').hidden, true);
  assert.match($('rename-recovery-text').textContent, /^Rename record: Old\.md → New\.md\. 1 files written; 2 pending\./);
  assert.equal($('rename-recovery-review').disabled, false);
  assert.ok(calls.indexOf('restore_session') < calls.indexOf('pending_note_rename'), 'the rename record is read after restore');
});
