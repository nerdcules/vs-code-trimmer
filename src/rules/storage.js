import { fmtBytes } from '../fsutil.js';

const MB = 1024 * 1024;
const NOT_UNDOABLE = 'Deleted files cannot be restored by undo. VS Code must be closed first.';

export function storageRules({ extensions, storage }) {
  const out = [];

  const obsolete = extensions.obsolete;
  const obsoleteBytes = obsolete.reduce((s, o) => s + o.sizeBytes, 0);
  if (obsolete.length && obsoleteBytes >= 10 * MB) {
    out.push({
      id: 'del:obsolete-extensions',
      category: 'storage',
      title: `Delete ${obsolete.length} superseded extension folder${obsolete.length === 1 ? '' : 's'}`,
      evidence: [
        `${fmtBytes(obsoleteBytes)} in folders VS Code has marked obsolete (old versions left behind by updates):`,
        ...obsolete.slice(0, 8).map((o) => `${o.folder} (${fmtBytes(o.sizeBytes)})`),
        ...(obsolete.length > 8 ? [`…and ${obsolete.length - 8} more`] : []),
      ],
      why: 'VS Code normally removes these itself at startup; they linger when a window was holding the old version open.',
      impact: { level: 'low', kind: 'disk', bytes: obsoleteBytes },
      risk: 'removes',
      riskNote: NOT_UNDOABLE,
      action: { type: 'delete', targets: obsolete.map((o) => ({ path: o.path, sizeBytes: o.sizeBytes })) },
    });
  }

  const stale = storage.workspaces.filter((w) => w.stale);
  const staleBytes = stale.reduce((s, w) => s + w.sizeBytes, 0);
  if (stale.length && staleBytes >= 10 * MB) {
    out.push({
      id: 'del:stale-workspace-storage',
      category: 'storage',
      title: `Delete saved state for ${stale.length} workspace${stale.length === 1 ? '' : 's'} that no longer exist`,
      evidence: [
        `${fmtBytes(staleBytes)} of per-workspace state whose folder is gone from disk:`,
        ...[...stale]
          .sort((a, b) => b.sizeBytes - a.sizeBytes)
          .slice(0, 8)
          .map((w) => `${w.target} (${fmtBytes(w.sizeBytes)})`),
        ...(stale.length > 8 ? [`…and ${stale.length - 8} more`] : []),
      ],
      why: 'Each entry holds editor layout, extension state and caches for one workspace.',
      impact: { level: 'low', kind: 'disk', bytes: staleBytes },
      risk: 'removes',
      riskNote: `${NOT_UNDOABLE} If a folder is on a drive that is merely unplugged, its saved state would be lost too.`,
      action: { type: 'delete', targets: stale.map((w) => ({ path: w.path, sizeBytes: w.sizeBytes })) },
    });
  }

  const cacheBytes = storage.caches.reduce((s, c) => s + c.sizeBytes, 0);
  if (cacheBytes >= 300 * MB) {
    out.push({
      id: 'del:caches',
      category: 'storage',
      title: 'Clear VS Code caches',
      evidence: [
        `${fmtBytes(cacheBytes)} in caches VS Code rebuilds on demand:`,
        ...storage.caches.filter((c) => c.sizeBytes >= MB).map((c) => `${c.name} (${fmtBytes(c.sizeBytes)})`),
      ],
      why: 'This frees disk space only. It does not reduce memory use, and the first launch afterwards is slower while caches rebuild.',
      impact: { level: 'low', kind: 'disk', bytes: cacheBytes },
      risk: 'removes',
      riskNote: NOT_UNDOABLE,
      action: { type: 'delete', targets: storage.caches.map((c) => ({ path: c.path, sizeBytes: c.sizeBytes })) },
    });
  }

  return out;
}
