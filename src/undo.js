import fs from 'node:fs';
import path from 'node:path';
import { extensionSpec, sha256 } from './apply.js';
import { runCode } from './exec.js';
import { listDirs, readJson, readText } from './fsutil.js';

export function listBackups(paths) {
  return listDirs(paths.backupRoot)
    .sort()
    .map((name) => ({ name, dir: path.join(paths.backupRoot, name), manifest: readJson(path.join(paths.backupRoot, name, 'manifest.json')) }))
    .filter((b) => b.manifest);
}

/**
 * Revert one apply run: restore settings.json and reinstall removed
 * extensions. Deleted caches and stale state are not restorable.
 */
export async function undo(paths, { name = null, force = false, deps = {} } = {}) {
  const runCli = deps.runCode ?? runCode;
  const backups = listBackups(paths).filter((b) => path.resolve(b.manifest.userDataDir) === paths.userDataDir);
  const backup = name ? backups.find((b) => b.name === name) : backups.filter((b) => !b.manifest.undoneAt).at(-1);
  if (!backup) {
    throw new Error(name ? `No backup named "${name}" for this profile in ${paths.backupRoot}` : `Nothing to undo for this profile (looked in ${paths.backupRoot})`);
  }
  const { manifest, dir } = backup;
  if (manifest.undoneAt && !force) throw new Error(`Backup ${backup.name} was already undone on ${manifest.undoneAt}. Use --force to run it again.`);

  const results = [];

  if (manifest.settings) {
    const current = readText(manifest.settings.path);
    if (current != null && sha256(current) !== manifest.settings.sha256After && !force) {
      results.push({
        what: 'settings.json',
        status: 'skipped',
        detail: 'It has been edited since the changes were applied; restoring would discard those edits. Use --force to restore anyway.',
      });
    } else if (manifest.settings.existed) {
      fs.copyFileSync(path.join(dir, 'settings.json'), manifest.settings.path);
      results.push({ what: 'settings.json', status: 'restored', detail: manifest.settings.keys.join(', ') });
    } else {
      fs.rmSync(manifest.settings.path, { force: true });
      results.push({ what: 'settings.json', status: 'restored', detail: 'removed (it did not exist before)' });
    }
  }

  for (const ext of manifest.uninstalled) {
    let res = await runCli(paths.cli, [...paths.cliArgs, '--install-extension', extensionSpec(ext.id, ext.version)], { timeout: 300_000 });
    let detail = `version ${ext.version}`;
    if (!res.ok) {
      // That exact version may no longer be published; the current one is the next best thing.
      res = await runCli(paths.cli, [...paths.cliArgs, '--install-extension', extensionSpec(ext.id)], { timeout: 300_000 });
      detail = `latest version (${ext.version} was not available)`;
    }
    results.push(
      res.ok
        ? { what: ext.id, status: 'reinstalled', detail }
        : { what: ext.id, status: 'failed', detail: (res.stderr || res.stdout || 'install failed').trim().split('\n').pop() },
    );
  }

  if (manifest.deleted.length) {
    results.push({ what: `${manifest.deleted.length} deleted folders`, status: 'not restorable', detail: 'caches and stale state are rebuilt by VS Code as needed' });
  }

  if (results.every((r) => r.status !== 'failed' && r.status !== 'skipped')) {
    manifest.undoneAt = new Date().toISOString();
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  }
  return { backup: backup.name, results };
}
