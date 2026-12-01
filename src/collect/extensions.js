import path from 'node:path';
import { dirSize, listDirs, readJson } from '../fsutil.js';

/** Installed extensions, plus leftover folders VS Code has marked obsolete. */
export function collectExtensions(paths, { sizes = true } = {}) {
  const dir = paths.extensionsDir;
  const index = readJson(path.join(dir, 'extensions.json'));
  const obsoleteMap = readJson(path.join(dir, '.obsolete')) ?? {};
  const folders = listDirs(dir);

  let entries;
  if (Array.isArray(index)) {
    entries = index.map((e) => ({
      id: e.identifier?.id,
      version: e.version,
      folder: e.relativeLocation ?? path.basename(e.location?.path ?? ''),
      installedAt: e.metadata?.installedTimestamp ?? null,
    }));
  } else {
    // No index (older VS Code or a hand-made profile): fall back to the folders.
    entries = folders
      .filter((f) => !f.startsWith('.') && !obsoleteMap[f])
      .map((f) => ({ id: null, version: null, folder: f, installedAt: null }));
  }

  const installed = [];
  for (const e of entries) {
    if (!e.folder || !folders.includes(e.folder)) continue;
    const full = path.join(dir, e.folder);
    const pkg = readJson(path.join(full, 'package.json')) ?? {};
    const id = (e.id ?? (pkg.publisher && pkg.name ? `${pkg.publisher}.${pkg.name}` : e.folder)).toLowerCase();
    const events = Array.isArray(pkg.activationEvents) ? pkg.activationEvents : [];
    const size = sizes ? dirSize(full) : { bytes: 0, files: 0 };
    installed.push({
      id,
      version: e.version ?? pkg.version ?? null,
      displayName: typeof pkg.displayName === 'string' && !pkg.displayName.startsWith('%') ? pkg.displayName : pkg.name ?? id,
      folder: e.folder,
      installedAt: e.installedAt,
      hasCode: Boolean(pkg.main || pkg.browser),
      activationEvents: events,
      eager: events.includes('*'),
      startupFinished: events.includes('onStartupFinished'),
      dependsOn: [...(pkg.extensionDependencies ?? [])].map((d) => String(d).toLowerCase()),
      isPack: Array.isArray(pkg.extensionPack) && pkg.extensionPack.length > 0,
      sizeBytes: size.bytes,
      fileCount: size.files,
    });
  }

  const live = new Set(installed.map((e) => e.folder));
  const obsolete = [];
  for (const f of folders) {
    if (live.has(f) || obsoleteMap[f] !== true) continue;
    const size = sizes ? dirSize(path.join(dir, f)) : { bytes: 0, files: 0 };
    obsolete.push({ folder: f, path: path.join(dir, f), sizeBytes: size.bytes });
  }

  return { dir, installed, obsolete };
}
