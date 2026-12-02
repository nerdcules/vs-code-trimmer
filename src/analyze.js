import path from 'node:path';
import { collectExtensions } from './collect/extensions.js';
import { collectLogs } from './collect/logs.js';
import { buildTree, listProcesses } from './collect/processes.js';
import { collectSettings } from './collect/settings.js';
import { collectState } from './collect/state.js';
import { collectStatus } from './collect/status.js';
import { collectStorage, recentFolders } from './collect/storage.js';
import { collectWorkspaces } from './collect/workspace.js';
import { exists } from './fsutil.js';
import { extensionRules } from './rules/extensions.js';
import { processFindings } from './rules/processes.js';
import { settingsRules } from './rules/settings.js';
import { storageRules } from './rules/storage.js';

const LEVEL_ORDER = { high: 0, medium: 1, low: 2 };
const KIND_ORDER = { memory: 0, startup: 1, cpu: 2, disk: 3 };

/** `code --status` labels win; `known` fills in processes it did not list. */
function mergeKnown(statusProcs, known) {
  const have = new Set(statusProcs.map((p) => p.pid));
  return [...statusProcs, ...known.filter((p) => !have.has(p.pid))];
}

/**
 * A cheap measurement for periodic monitoring: one process snapshot, no disk
 * scanning. `labels` are process labels remembered from the last full run.
 */
export async function sample(paths, { extensions = [], labels = [], anchorPid = null, knownProcs = [] } = {}) {
  const all = await listProcesses();
  if (!all) return null;
  const tree = buildTree(all, {
    statusProcs: mergeKnown(labels, knownProcs),
    extensions,
    extensionsDir: paths.extensionsDir,
    insiders: paths.insiders,
    anchorPid,
  });
  return { t: Date.now(), running: tree.running, totalBytes: tree.totalBytes, count: tree.count, byKind: tree.byKind, byExtension: tree.byExtension };
}

/** Gather everything (read-only) and derive suggestions. */
export async function analyze(paths, { workspaces: workspaceArgs = [], progress = () => {}, anchorPid = null, knownProcs = [] } = {}) {
  progress('Reading extensions');
  const extensions = collectExtensions(paths);

  let status = { available: false, error: 'skipped for a custom profile' };
  let tree = null;
  if (!paths.custom) {
    progress('Querying running VS Code processes');
    const [st, all] = await Promise.all([collectStatus(paths), listProcesses()]);
    status = st;
    if (all) {
      tree = buildTree(all, {
        statusProcs: mergeKnown(st.available ? st.processes : [], knownProcs),
        extensions: extensions.installed,
        extensionsDir: paths.extensionsDir,
        insiders: paths.insiders,
        anchorPid,
      });
    }
  }

  progress('Reading logs, settings and storage');
  const logs = collectLogs(paths);
  const state = await collectState(paths);
  const settings = collectSettings(paths);
  const storage = collectStorage(paths);

  const roots = workspaceArgs.length
    ? workspaceArgs.map((w) => path.resolve(w)).filter((w) => exists(w))
    : recentFolders(storage);
  progress(`Scanning ${roots.length} workspace folder${roots.length === 1 ? '' : 's'}`);
  const workspaces = collectWorkspaces(roots);

  const windowCount = status.available ? status.processes.filter((p) => /^window \[\d+\]/.test(p.name)).length : null;

  const suggestions = [
    ...(settings.error ? [] : settingsRules({ settings, workspaces, windowCount, tree })),
    ...extensionRules({ extensions, logs, state, tree, settings: settings.value }),
    ...storageRules({ extensions, storage }),
  ].sort(
    (a, b) =>
      LEVEL_ORDER[a.impact.level] - LEVEL_ORDER[b.impact.level] ||
      KIND_ORDER[a.impact.kind] - KIND_ORDER[b.impact.kind] ||
      a.id.localeCompare(b.id),
  );

  return {
    generatedAt: new Date().toISOString(),
    paths: { userDataDir: paths.userDataDir, extensionsDir: paths.extensionsDir, settingsPath: paths.settingsPath },
    status,
    tree,
    extensions,
    logs,
    state,
    settings: { path: settings.path, exists: settings.exists, error: settings.error, value: settings.value },
    storage,
    workspaces,
    findings: processFindings({ tree, status }),
    suggestions,
  };
}
