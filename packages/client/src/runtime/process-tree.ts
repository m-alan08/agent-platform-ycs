import type { ChildProcess } from 'node:child_process';

/**
 * Stops a child together with everything it started. The child must be spawned `detached`, so
 * that it leads its own process group. Signalling only the child leaves its descendants running,
 * and one that inherited stdout or stderr keeps the pipes open: `close` never fires, and neither
 * a timeout nor a cancellation would ever release the worker.
 *
 * Whatever is left of the group when the child exits is killed too. A descendant that moved to
 * another group can escape that, so the pipes are dropped shortly afterwards in any case.
 */
export function superviseTree(child: ChildProcess, graceMs: number): { stop: () => void } {
  const signal = (s: NodeJS.Signals) => {
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, s);
    } catch {
      /* the whole group is gone */
    }
  };
  let exited = false;
  child.once('exit', () => {
    exited = true;
    signal('SIGKILL');
    setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, 1000).unref();
  });
  return {
    stop: () => {
      if (exited) return;
      signal('SIGTERM');
      setTimeout(() => {
        if (!exited) signal('SIGKILL');
      }, graceMs).unref();
    },
  };
}
