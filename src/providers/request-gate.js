import { ProviderError } from '../provider-error.js';

const clock = {
  now: () => Date.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
};

// Preserve transport identity when research wraps fetch for response limits.
// Keep holds in memory without retaining queries, URLs, or response bodies.
export const originalFetch = Symbol('originalFetch');
const holds = new WeakMap();

function busy(ms) {
  const error = new ProviderError({}, 'busy');
  error.retry = Math.ceil(ms / 1000);
  return error;
}

export async function respectRetryAfter(owner, operation, scheduler = clock) {
  const remaining = holds.get(owner) - scheduler.now();
  if (remaining > 0) throw busy(remaining);
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ProviderError && error.retry > 0) {
      const until = scheduler.now() + error.retry * 1000;
      holds.set(owner, Math.max(holds.get(owner) ?? 0, until));
    }
    throw error;
  }
}

// One active request and at most one waiter per upstream. Check for a hold
// after the prior request completes, before waiting for the next start slot.
export function requestGate(intervalMs, scheduler = clock) {
  let tail = Promise.resolve();
  let pending = 0;
  let nextStart = 0;

  return function schedule(operation) {
    if (pending >= 2) return Promise.reject(busy(intervalMs));
    pending++;
    const run = async () => {
      const delay = nextStart - scheduler.now();
      if (delay > 0) await scheduler.sleep(delay);
      nextStart = scheduler.now() + intervalMs;
      try {
        return await operation();
      } catch (error) {
        if (error instanceof ProviderError && (error.status === 429 || error.kind === 'unavailable')) {
          error.retry ??= 60;
        }
        throw error;
      }
    };
    const result = tail.then(() => respectRetryAfter(schedule, run, scheduler))
      .finally(() => { pending--; });
    tail = result.catch(() => {});
    return result;
  };
}
