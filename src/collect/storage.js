import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirSize, exists, listDirs, readJson } from '../fsutil.js';

// Folders VS Code rebuilds on demand. Clearing them frees disk, not memory.
export const CACHE_DIRS = ['Cache', 'CachedData', 'Code Cache', 'GPUCache', 'CachedExtensionVSIXs', 'DawnGraphiteCache', 'DawnWebGPUCache'];

function localPath(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('file://')) return null;
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

export function collectStorage(paths) {
  const caches = [];
  for (const name of CACHE_DIRS) {
    const p = path.join(paths.userDataDir, name);
    if (exists(p)) caches.push({ name, path: p, sizeBytes: dirSize(p).bytes });
  }

  const other = [];
  for (const [name, p] of [
    ['logs', paths.logsDir],
    ['User/History (local file history)', path.join(paths.userDataDir, 'User', 'History')],
    ['User/globalStorage', path.join(paths.userDataDir, 'User', 'globalStorage')],
  ]) {
    if (exists(p)) other.push({ name, path: p, sizeBytes: dirSize(p).bytes });
  }

  // Each workspaceStorage entry holds per-workspace state. An entry is stale
  // when it points at a local folder that no longer exists; remote and
  // unreadable entries are left alone.
  const workspaces = [];
  let workspaceStorageBytes = 0;
  for (const id of listDirs(paths.workspaceStorageDir)) {
    const dir = path.join(paths.workspaceStorageDir, id);
    const sizeBytes = dirSize(dir).bytes;
    workspaceStorageBytes += sizeBytes;
    const meta = readJson(path.join(dir, 'workspace.json'));
    const uri = meta?.folder ?? meta?.workspace ?? null;
    const target = localPath(uri);
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(dir).mtimeMs;
    } catch {
      /* ignore */
    }
    workspaces.push({
      id,
      path: dir,
      sizeBytes,
      uri,
      target,
      isFolder: Boolean(meta?.folder),
      // A missing folder on a drive that is itself missing (unplugged disk,
      // disconnected share) is not evidence the workspace is gone.
      stale: target != null && !exists(target) && exists(path.parse(target).root),
      mtimeMs,
    });
  }

  return { caches, other, workspaces, workspaceStorageBytes };
}

/** Local folders opened most recently, newest first. */
export function recentFolders(storage, limit = 5) {
  return storage.workspaces
    .filter((w) => w.isFolder && w.target && !w.stale)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit)
    .map((w) => w.target);
}
