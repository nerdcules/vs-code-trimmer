// Deletes caches and old extension versions once VS Code has closed.
//
// Those files are in use while any window is open, so the extension starts
// this script as a detached process. It waits until no VS Code process is
// left, works out afresh what the chosen clean-up items cover, deletes them,
// and writes a result file the extension reads on the next start.
//
//   argv[2] = JSON: { paths, ids, resultFile, wait }
import fs from 'node:fs';
import path from 'node:path';
import { applySuggestions } from '../src/apply.js';
import { collectExtensions } from '../src/collect/extensions.js';
import { isCodeRunning } from '../src/collect/processes.js';
import { collectStorage } from '../src/collect/storage.js';
import { resolvePaths } from '../src/paths.js';
import { storageRules } from '../src/rules/storage.js';

const POLL_MS = 10_000;
const GIVE_UP_MS = 24 * 3600_000;

const req = JSON.parse(process.argv[2]);
const paths = resolvePaths({ ...req.paths, live: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function finish(result) {
  try {
    fs.mkdirSync(path.dirname(req.resultFile), { recursive: true });
    fs.writeFileSync(req.resultFile, JSON.stringify({ at: Date.now(), ...result }, null, 2));
  } catch {
    /* nowhere to report to */
  }
  process.exit(0);
}

if (req.wait !== false) {
  const started = Date.now();
  let quiet = 0;
  // Require two clear checks in a row, so a window that is merely
  // restarting (a reload, an update) is not mistaken for VS Code closing.
  while (quiet < 2) {
    if (Date.now() - started > GIVE_UP_MS) finish({ status: 'expired', results: [], freedBytes: 0 });
    await sleep(POLL_MS);
    const running = await isCodeRunning(paths, { excludePids: [process.pid] });
    quiet = running === false ? quiet + 1 : 0;
  }
}

try {
  const extensions = collectExtensions(paths);
  const storage = collectStorage(paths);
  const selected = storageRules({ extensions, storage }).filter((s) => req.ids.includes(s.id));
  // "Not running" was established above (or waived by the caller).
  const outcome = await applySuggestions(selected, paths, { deps: { isRunning: async () => false } });
  const freedBytes = outcome.results
    .filter((r) => r.status === 'applied')
    .reduce((n, r) => n + r.action.targets.reduce((m, t) => m + t.sizeBytes, 0), 0);
  finish({ status: 'done', freedBytes, results: outcome.results.map((r) => ({ id: r.id, title: r.title, status: r.status, detail: r.detail })) });
} catch (err) {
  finish({ status: 'failed', error: String(err?.message ?? err), results: [], freedBytes: 0 });
}
