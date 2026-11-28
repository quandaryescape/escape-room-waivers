// The thread stats-runner.js starts: has its own database connection (read-only work) and answers
// "build the report for this period" messages.
import { parentPort } from 'node:worker_threads';

const { statsReport } = await import('./stats.js');

parentPort.on('message', ({ id, opts }) => {
  try {
    parentPort.postMessage({ id, result: statsReport(opts) });
  } catch (err) {
    parentPort.postMessage({ id, error: err.message });
  }
});
