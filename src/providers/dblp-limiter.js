import { requestGate } from './request-gate.js';

export const DBLP_MIN_START_INTERVAL_MS = 1000;
let schedule = requestGate(DBLP_MIN_START_INTERVAL_MS);

export function scheduleDblpRequest(operation) {
  return schedule(operation);
}

export function resetDblpRequestSchedulerForTest(scheduler) {
  if (scheduler !== undefined && (typeof scheduler?.now !== 'function' || typeof scheduler?.sleep !== 'function')) {
    throw new TypeError('scheduler must provide now() and sleep(ms)');
  }
  schedule = requestGate(DBLP_MIN_START_INTERVAL_MS, scheduler);
}
