import { setTimeout as delay } from 'node:timers/promises';

// Retain ownership until the failed status is durable. The callback must only
// record an idempotent failure, never publish a result or dispatch another call.
// Cancellation commits its own status before aborting. Shutdown leaves any
// unfinished rows for interruption recovery.
export async function recordFailure(signal: AbortSignal, save: () => void) {
  let wait = 0;
  while (!signal.aborted) {
    try {
      save();
      return;
    } catch {
      // Retry a transient write failure once immediately, then back off.
      if (wait) {
        try { await delay(wait, undefined, { signal }); }
        catch { return; } // Cancellation or shutdown interrupted the delay.
      }
      wait = Math.min(5000, wait ? wait * 2 : 250);
    }
  }
}
