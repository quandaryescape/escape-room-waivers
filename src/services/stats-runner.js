// Runs the Stats report in its own thread, so opening Stats never holds up guests signing waivers
// (the report reads the whole history and takes up to a second or two on a small server).
// Results are kept for a minute; an import clears them.

import { Worker } from 'node:worker_threads';
import { statsReport } from './stats.js';

let worker = null;
let seq = 0;
const waiting = new Map();
const cache = new Map();
const TTL = 60_000;

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./stats-thread.js', import.meta.url));
  worker.on('message', ({ id, result, error }) => {
    const w = waiting.get(id);
    if (!w) return;
    waiting.delete(id);
    if (error) w.reject(new Error(error)); else w.resolve(result);
  });
  const fail = (err) => {
    for (const w of waiting.values()) w.reject(err || new Error('Stats thread stopped.'));
    waiting.clear();
    worker = null;
  };
  worker.on('error', fail);
  worker.on('exit', () => fail());
  worker.unref();
  return worker;
}

function inThread(opts) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ id, opts });
    setTimeout(() => { if (waiting.delete(id)) reject(new Error('Stats took too long.')); }, 120_000).unref();
  });
}

export async function statsReportAsync(opts = {}) {
  const key = JSON.stringify(opts);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.result;
  let result;
  try {
    result = await inThread(opts);
  } catch (err) {
    console.error('stats thread:', err.message);
    result = statsReport(opts); // fall back to running it here
  }
  cache.set(key, { at: Date.now(), result });
  if (cache.size > 30) cache.delete(cache.keys().next().value);
  return result;
}

export function clearStatsCache() { cache.clear(); }
