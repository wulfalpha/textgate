// User menu actions still reject overlaps visibly. Native file-open requests
// queue behind dialogs/writes so a second launch cannot silently lose its file.
export function createActionRunner({ onBusy, onError, onQueued = () => {} }) {
  let busy = false;
  const pending = [];
  async function execute(action, dispatch) {
    busy = true;
    let result;
    try { result = await action(); }
    catch (error) { onError(error); }
    finally {
      busy = false;
      // A palette selection belongs to the current interaction. Give its
      // synchronous menu click first use of the runner before draining work.
      try {
        if (result != null) dispatch?.(result);
      } catch (error) { onError(error); }
      // A dispatched file action drains the queue when it finishes.
      if (!busy && pending.length) {
        const next = pending.shift();
        void execute(next.action).finally(next.resolve);
      }
    }
  }
  const run = async (action, dispatch) => {
    if (busy) { onBusy(); return; }
    await execute(action, dispatch);
  };
  run.enqueue = (action, { silent = false } = {}) => new Promise((resolve) => {
    if (busy) { pending.push({ action, resolve }); if (!silent) onQueued(); }
    else void execute(action).finally(resolve);
  });
  return run;
}
