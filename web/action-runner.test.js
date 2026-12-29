import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionRunner } from './action-runner.js';

test('close during a save shows feedback without closing; retry checks unsaved edits', async () => {
  let finishSave;
  let notices = 0;
  let checks = 0;
  let closed = false;
  let discard = false;
  const run = createActionRunner({ onBusy: () => notices++, onError: assert.fail });
  const saving = run(() => new Promise((resolve) => { finishSave = resolve; }));
  const close = async () => { checks++; if (discard) closed = true; };
  await run(close);
  await run(close);
  assert.equal(notices, 2);
  assert.equal(checks, 0);
  assert.equal(closed, false);
  finishSave();
  await saving;
  assert.equal(closed, false, 'close is not queued');
  await run(close);
  assert.equal(checks, 1);
  assert.equal(closed, false, 'unsaved edits can still block closing');
  discard = true;
  await run(close);
  assert.equal(closed, true);
});

test('a failed file operation reports its error and allows the next action', async () => {
  const error = new Error('Disk full');
  const reported = [];
  let retried = false;
  const run = createActionRunner({ onBusy: assert.fail, onError: (value) => reported.push(value) });
  await run(async () => { throw error; });
  await run(() => { retried = true; });
  assert.deepEqual(reported, [error]);
  assert.equal(retried, true);
});

test('native opens queue behind a write and preserve order after an error', async () => {
  let finish;
  const order = [], errors = [];
  let notices = 0;
  const run = createActionRunner({ onBusy: assert.fail, onError: (error) => errors.push(error.message), onQueued: () => notices++ });
  const saving = run(() => new Promise((resolve) => { finish = () => { order.push('saved'); resolve(); }; }));
  const first = run.enqueue(() => { order.push('first'); throw new Error('bad file'); });
  const second = run.enqueue(() => { order.push('second'); });
  assert.deepEqual(order, []);
  assert.equal(notices, 2);
  finish();
  await Promise.all([saving, first, second]);
  assert.deepEqual(order, ['saved', 'first', 'second']);
  assert.deepEqual(errors, ['bad file']);
});

test('DHD dispatches Save before queued recovery or a native open can take the runner', async () => {
  const order = [];
  const run = createActionRunner({ onBusy: assert.fail, onError: assert.fail });
  let select, finishSave;
  const palette = run(() => new Promise(resolve => { select = resolve; }), id => {
    assert.equal(id, 'save');
    void run(() => new Promise(resolve => {
      order.push('save');
      finishSave = resolve;
    }));
  });
  const recovery = run.enqueue(() => order.push('recovery'), { silent: true });
  const open = run.enqueue(() => order.push('open'));
  select('save');
  await palette;
  assert.deepEqual(order, ['save']);
  finishSave();
  await Promise.all([recovery, open]);
  assert.deepEqual(order, ['save', 'recovery', 'open']);
});

test('cancelling DHD releases queued work without dispatch', async () => {
  const run = createActionRunner({ onBusy: assert.fail, onError: assert.fail });
  let recovered = false;
  const palette = run(async () => null, assert.fail);
  const pending = run.enqueue(() => { recovered = true; }, { silent: true });
  await Promise.all([palette, pending]);
  assert.equal(recovered, true);
});

test('silent background tasks yield to user Save/Quit ahead of other queued work', async () => {
  const order = [];
  let finishCheckpoint, busyNotices = 0;
  const run = createActionRunner({ onBusy: () => busyNotices++, onError: assert.fail });
  const checkpoint = run.enqueue(() => new Promise((resolve) => {
    order.push('checkpoint-start');
    finishCheckpoint = () => { order.push('checkpoint-end'); resolve(); };
  }), { silent: true });
  const poll = run.enqueue(() => { order.push('poll'); }, { silent: true });
  const save = run(async () => { order.push('save'); });
  // A second overlapping user action while Save is already waiting still reports busy.
  await run(async () => { order.push('dropped-close'); });
  assert.equal(busyNotices, 1);
  finishCheckpoint();
  await Promise.all([checkpoint, save, poll]);
  assert.deepEqual(order, ['checkpoint-start', 'checkpoint-end', 'save', 'poll']);
});
