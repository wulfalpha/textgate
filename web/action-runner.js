// User menu actions reject overlapping interactive actions visibly. Silent
// background work (checkpoints, disk polls) yields to the next user action so
// Save, Close and Quit are never dropped behind a background tick. Native
// file-open requests queue behind dialogs/writes so a second launch cannot
// silently lose its file.
export function createActionRunner({ onBusy, onError, onQueued = () => {} }) {
  let busy = false;
  let interactive = false;
  let interactiveQueued = false;
  const pending = [];
  async function execute(action, dispatch, foreground) {
    busy = true;
    interactive = foreground;
    let result;
    try { result = await action(); }
    catch (error) { onError(error); }
    finally {
      busy = false;
      interactive = false;
      // A palette selection belongs to the current interaction. Give its
      // synchronous menu click first use of the runner before draining work.
      try {
        if (result != null) dispatch?.(result);
      } catch (error) { onError(error); }
      // A dispatched file action drains the queue when it finishes.
      if (!busy && pending.length) {
        const next = pending.shift();
        if (next.interactive) interactiveQueued = false;
        void execute(next.action, next.dispatch, next.foreground).finally(next.resolve);
      }
    }
  }
  const run = async (action, dispatch) => {
    if (busy) {
      if (interactive || interactiveQueued) { onBusy(); return; }
      interactiveQueued = true;
      await new Promise((resolve) => {
        pending.unshift({ action, dispatch, foreground: true, interactive: true, resolve });
      });
      return;
    }
    await execute(action, dispatch, true);
  };
  run.enqueue = (action, { silent = false } = {}) => new Promise((resolve) => {
    const foreground = !silent;
    if (busy) { pending.push({ action, foreground, interactive: false, resolve }); if (!silent) onQueued(); }
    else void execute(action, undefined, foreground).finally(resolve);
  });
  return run;
}
