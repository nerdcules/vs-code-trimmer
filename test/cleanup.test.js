// The clean-up-on-close helper, run for real as a separate process against a
// throwaway profile (with the wait for VS Code to close switched off).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isCodeProcess } from '../src/collect/processes.js';

const helper = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'cleanup-on-exit.mjs');

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
}

test('the helper deletes only the selected items and reports what it freed', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vsct-cleanup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userDataDir = path.join(root, 'data');
  const extensionsDir = path.join(root, 'ext');
  const big = 'x'.repeat(11 * 1024 * 1024);

  // An old extension version marked obsolete, next to the current one.
  write(path.join(extensionsDir, 'acme.tool-2.0.0', 'package.json'), { publisher: 'acme', name: 'tool', version: '2.0.0' });
  write(path.join(extensionsDir, 'acme.tool-1.0.0', 'big.bin'), big);
  write(path.join(extensionsDir, 'extensions.json'), [{ identifier: { id: 'acme.tool' }, version: '2.0.0', relativeLocation: 'acme.tool-2.0.0' }]);
  write(path.join(extensionsDir, '.obsolete'), { 'acme.tool-1.0.0': true });
  // Stale workspace state, which is NOT selected below and must survive.
  const ws = path.join(userDataDir, 'User', 'workspaceStorage');
  write(path.join(ws, 'gone', 'workspace.json'), { folder: pathToFileURL(path.join(root, 'no-such-project')).href });
  write(path.join(ws, 'gone', 'state.bin'), big);

  const resultFile = path.join(root, 'out', 'cleanup-last.json');
  const request = {
    paths: { userDataDir, extensionsDir, backupDir: path.join(root, 'backups') },
    ids: ['del:obsolete-extensions'],
    resultFile,
    wait: false,
  };
  const run = spawnSync(process.execPath, [helper, JSON.stringify(request)], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr);

  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  assert.equal(result.status, 'done');
  assert.deepEqual(result.results.map((r) => [r.id, r.status]), [['del:obsolete-extensions', 'applied']]);
  assert.ok(result.freedBytes >= 11 * 1024 * 1024);
  assert.equal(fs.existsSync(path.join(extensionsDir, 'acme.tool-1.0.0')), false, 'obsolete version removed');
  assert.ok(fs.existsSync(path.join(extensionsDir, 'acme.tool-2.0.0')), 'current version kept');
  assert.ok(fs.existsSync(path.join(ws, 'gone')), 'unselected item untouched');
});

test('a helper running on the VS Code executable can exclude itself from the running check', () => {
  // Mirrors isCodeRunning's filter: the helper is a Code.exe process too.
  const procs = [{ pid: 500, name: 'Code.exe', cmd: 'Code.exe cleanup-on-exit.mjs' }];
  const running = (exclude) => procs.some((p) => !exclude.includes(p.pid) && isCodeProcess(p, { platform: 'win32' }));
  assert.equal(running([]), true);
  assert.equal(running([500]), false);
});
