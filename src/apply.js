import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isCodeRunning } from './collect/processes.js';
import { runCode } from './exec.js';
import { exists, isInside, readText } from './fsutil.js';
import { setTopLevel } from './jsonc.js';

export const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

const EXTENSION_ID = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9._-]*$/i;
const VERSION = /^[0-9A-Za-z.+-]+$/;

export function extensionSpec(id, version) {
  if (!EXTENSION_ID.test(id)) throw new Error(`Not a valid extension id: ${id}`);
  if (version != null && !VERSION.test(version)) throw new Error(`Not a valid extension version: ${version}`);
  return version ? `${id}@${version}` : id;
}

/**
 * Turn a selection into suggestion objects. Accepts list numbers and ranges
 * ("1,3-5"), suggestion ids (a trailing * matches a prefix), "safe" (low-risk
 * only), "all" or "none".
 */
export function selectSuggestions(suggestions, spec) {
  const actionable = suggestions.filter((s) => s.action);
  const picked = new Set();
  for (const raw of String(spec).split(/[,\s]+/).filter(Boolean)) {
    const token = raw.toLowerCase();
    if (token === 'none') return [];
    if (token === 'all') actionable.forEach((s) => picked.add(s));
    else if (token === 'safe') actionable.filter((s) => s.risk === 'low').forEach((s) => picked.add(s));
    else if (/^\d+(-\d+)?$/.test(token)) {
      const [a, b = a] = token.split('-').map(Number);
      for (let n = a; n <= b; n++) {
        const s = suggestions[n - 1];
        if (!s) throw new Error(`There is no suggestion number ${n}`);
        if (!s.action) throw new Error(`Suggestion ${n} has no automatic action`);
        picked.add(s);
      }
    } else {
      const matches = token.endsWith('*')
        ? actionable.filter((s) => s.id.toLowerCase().startsWith(token.slice(0, -1)))
        : actionable.filter((s) => s.id.toLowerCase() === token);
      if (!matches.length) throw new Error(`No actionable suggestion matches "${raw}"`);
      matches.forEach((s) => picked.add(s));
    }
  }
  return suggestions.filter((s) => picked.has(s));
}

function timestamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.vsc-trimmer-${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/**
 * Apply the selected suggestions. Returns one result per suggestion with
 * status "applied", "skipped", "failed", or "planned" (dry run).
 *
 * `deps` exists so tests can replace the VS Code CLI and the running check.
 */
export async function applySuggestions(selected, paths, { dryRun = false, force = false, deps = {} } = {}) {
  const runCli = deps.runCode ?? runCode;
  const isRunning = deps.isRunning ?? (() => isCodeRunning(paths));
  const results = [];
  const record = (s, status, detail = '') => results.push({ id: s.id, title: s.title, action: s.action, status, detail });

  const settingActs = selected.filter((s) => s.action?.type === 'setting');
  const uninstallActs = selected.filter((s) => s.action?.type === 'uninstall');
  const deleteActs = selected.filter((s) => s.action?.type === 'delete');

  // Validate everything before touching anything.
  const original = readText(paths.settingsPath);
  let newSettings = original ?? '';
  for (const s of settingActs) newSettings = setTopLevel(newSettings, s.action.key, s.action.value);
  for (const s of uninstallActs) extensionSpec(s.action.id, s.action.version);
  for (const s of deleteActs) {
    for (const t of s.action.targets) {
      if (!isInside(paths.userDataDir, t.path) && !isInside(paths.extensionsDir, t.path)) {
        throw new Error(`Refusing to delete a path outside the VS Code profile: ${t.path}`);
      }
    }
  }

  let deleteBlock = null;
  if (deleteActs.length && !force) {
    const running = await isRunning();
    if (running === true) deleteBlock = 'VS Code is running. Close every VS Code window and run this again.';
    else if (running == null) deleteBlock = 'Could not tell whether VS Code is running. Close it and re-run with --force.';
  }

  if (dryRun) {
    for (const s of selected) {
      if (s.action.type === 'delete' && deleteBlock) record(s, 'skipped', deleteBlock);
      else record(s, 'planned');
    }
    return { dryRun: true, backupDir: null, results, newSettings: settingActs.length ? newSettings : null };
  }

  let backupDir = path.join(paths.backupRoot, timestamp());
  for (let n = 2; exists(backupDir); n++) backupDir = path.join(paths.backupRoot, `${timestamp()}-${n}`);
  fs.mkdirSync(backupDir, { recursive: true });
  const manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    userDataDir: paths.userDataDir,
    extensionsDir: paths.extensionsDir,
    insiders: paths.insiders,
    settings: null,
    uninstalled: [],
    deleted: [],
    undoneAt: null,
  };
  const saveManifest = () => fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  saveManifest();

  if (settingActs.length) {
    try {
      if (original != null) fs.writeFileSync(path.join(backupDir, 'settings.json'), original);
      // Re-read just before writing: if the file changed while the user was
      // choosing, their edit must not be overwritten with a stale copy.
      if (readText(paths.settingsPath) !== original) throw new Error('settings.json changed while this was running; nothing written. Run apply again.');
      atomicWrite(paths.settingsPath, newSettings);
      manifest.settings = {
        path: paths.settingsPath,
        existed: original != null,
        keys: settingActs.map((s) => s.action.key),
        sha256After: sha256(newSettings),
      };
      saveManifest();
      for (const s of settingActs) record(s, 'applied');
    } catch (err) {
      for (const s of settingActs) record(s, 'failed', err.message);
    }
  }

  for (const s of uninstallActs) {
    const { id, version } = s.action;
    const res = await runCli(paths.cli, [...paths.cliArgs, '--uninstall-extension', extensionSpec(id)], { timeout: 120_000 });
    if (res.ok) {
      manifest.uninstalled.push({ id, version });
      saveManifest();
      record(s, 'applied');
    } else {
      record(s, 'failed', (res.stderr || res.stdout || 'the VS Code CLI reported an error').trim().split('\n').pop());
    }
  }

  for (const s of deleteActs) {
    if (deleteBlock) {
      record(s, 'skipped', deleteBlock);
      continue;
    }
    let failed = 0;
    for (const t of s.action.targets) {
      try {
        fs.rmSync(t.path, { recursive: true, force: true });
        manifest.deleted.push(t.path);
      } catch {
        failed++;
      }
    }
    saveManifest();
    if (failed) record(s, 'failed', `${failed} of ${s.action.targets.length} folders could not be deleted (in use?)`);
    else record(s, 'applied');
  }

  return { dryRun: false, backupDir, results, newSettings: null };
}
