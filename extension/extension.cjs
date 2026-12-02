// VS Code Trimmer extension host entry point.
//
// Everything expensive (disk scanning, process queries) runs in a short-lived
// forked worker, and sampling only happens while the window is focused, so the
// extension stays light itself. It activates on onStartupFinished, not "*".
'use strict';

const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const vscode = require('vscode');
const { buildAdvisories, memoryStatus, fmtBytes, KIND_LABEL } = require('./advisories.cjs');

const HISTORY_MAX = 288;
const ANALYSIS_MAX_AGE_MS = 10 * 60_000;
const NOTIFY_COOLDOWN_MS = 60 * 60_000;

/** @type {vscode.ExtensionContext} */
let ctx;
let statusItem;
let panel = null;
let timer = null;
let sampling = false;
let analysing = null; // in-flight promise
let analysis = null;
let analysedAt = 0;
let latest = null;
let history = [];
let advisories = [];
const notifiedAt = new Map();

// ---------------------------------------------------------------- settings

function config() {
  const c = vscode.workspace.getConfiguration('vscTrimmer');
  const warnMB = Math.max(200, c.get('memory.warnMB', 3000));
  return {
    monitor: c.get('monitor.enabled', true),
    intervalMs: Math.max(30, c.get('monitor.intervalSeconds', 300)) * 1000,
    statusBar: c.get('statusBar.enabled', true),
    notify: c.get('advisories.notify', true),
    thresholds: {
      warnMB,
      criticalMB: Math.max(warnMB + 1, c.get('memory.criticalMB', 5000)),
      extensionProcessMB: Math.max(50, c.get('advisories.extensionProcessMB', 500)),
    },
  };
}

// ------------------------------------------------------------------- paths

function locateCli(insiders) {
  const name = (insiders ? 'code-insiders' : 'code') + (process.platform === 'win32' ? '.cmd' : '');
  const root = vscode.env.appRoot;
  for (const rel of [['bin'], ['..', '..', 'bin'], ['..', '..', '..', 'bin']]) {
    const candidate = path.join(root, ...rel, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined; // fall back to PATH
}

function profilePaths() {
  // <userData>/User[/profiles/<id>]/globalStorage/<extension id>
  const profileDir = path.dirname(path.dirname(ctx.globalStorageUri.fsPath));
  let userDir = profileDir;
  while (path.basename(userDir) !== 'User' && path.dirname(userDir) !== userDir) userDir = path.dirname(userDir);
  const userDataDir = path.basename(userDir) === 'User' ? path.dirname(userDir) : undefined;

  const appRoot = vscode.env.appRoot.toLowerCase();
  const other = vscode.extensions.all.find(
    (e) => e.id !== ctx.extension.id && !e.packageJSON?.isBuiltin && !e.extensionPath.toLowerCase().startsWith(appRoot),
  );
  const extensionsDir = other
    ? path.dirname(other.extensionPath)
    : ctx.extensionMode === vscode.ExtensionMode.Production
      ? path.dirname(ctx.extensionPath)
      : undefined;

  const insiders = /insiders/i.test(vscode.env.appName);
  return {
    insiders,
    userDataDir,
    extensionsDir,
    settingsPath: userDataDir ? path.join(profileDir, 'settings.json') : undefined,
    cli: locateCli(insiders),
  };
}

// ------------------------------------------------------------------ worker

function runWorker(op, options, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = cp.fork(path.join(__dirname, 'worker.mjs'), [], { execArgv: [], stdio: 'ignore' });
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(kill);
      fn(value);
    };
    const kill = setTimeout(() => {
      child.kill();
      finish(reject, new Error(`${op} timed out`));
    }, timeoutMs);
    child.once('message', (msg) => (msg.ok ? finish(resolve, msg.result) : finish(reject, new Error(msg.error))));
    child.once('error', (err) => finish(reject, err));
    child.once('exit', (code) => finish(reject, new Error(`${op} worker exited with code ${code}`)));
    child.send({ op, paths: profilePaths(), options });
  });
}

// This process is the window's extension host; that is the one label the
// worker cannot work out for itself when `code --status` is unavailable.
const knownProcs = () => [{ pid: process.pid, name: 'extension-host', kind: 'extension-host' }];

// ------------------------------------------------------------- measurement

function systemMemory() {
  return { totalBytes: os.totalmem(), freeBytes: os.freemem() };
}

async function takeSample() {
  if (sampling) return latest;
  sampling = true;
  try {
    const labels = (analysis?.tree?.procs ?? []).filter((p) => p.isCode).map((p) => ({ pid: p.pid, name: p.name, kind: p.kind }));
    const extensions = (analysis?.extensions?.installed ?? []).map((e) => ({ id: e.id, folder: e.folder }));
    const s = await runWorker('sample', { labels, extensions, anchorPid: process.pid, knownProcs: knownProcs() }, 45_000);
    if (s?.running) record(s);
  } catch (err) {
    console.warn('[vsc-trimmer] sample failed:', err.message);
  } finally {
    sampling = false;
  }
  return latest;
}

function record(s) {
  latest = { ...s, sys: systemMemory() };
  history.push({ t: s.t, totalBytes: s.totalBytes });
  if (history.length > HISTORY_MAX) history = history.slice(-HISTORY_MAX);
  refresh();
}

function runAnalysis() {
  analysing ??= (async () => {
    postState();
    try {
      const r = await runWorker('analyze', { anchorPid: process.pid, knownProcs: knownProcs() }, 180_000);
      analysis = r;
      analysedAt = Date.now();
      if (r.tree?.running) {
        record({ t: analysedAt, running: true, totalBytes: r.tree.totalBytes, count: r.tree.count, byKind: r.tree.byKind, byExtension: r.tree.byExtension });
      }
    } catch (err) {
      vscode.window.showErrorMessage(`VS Code Trimmer: analysis failed. ${err.message}`);
    } finally {
      analysing = null;
      refresh();
    }
    return analysis;
  })();
  return analysing;
}

// --------------------------------------------------------- indicators

function refresh() {
  const cfg = config();
  advisories = buildAdvisories({ sample: latest, history, sys: latest?.sys ?? systemMemory(), thresholds: cfg.thresholds, analysis });
  updateStatusBar(cfg);
  postState();
  notify(cfg);
}

function updateStatusBar(cfg) {
  if (!cfg.statusBar) return statusItem.hide();
  if (!latest) {
    statusItem.text = '$(pulse) VS Code memory…';
    statusItem.backgroundColor = undefined;
    statusItem.tooltip = 'VS Code Trimmer: measuring…';
    return statusItem.show();
  }
  const status = memoryStatus(latest.totalBytes, cfg.thresholds);
  // Icon and colour change together, so the state never rests on colour alone.
  const icon = { good: '$(pulse)', warning: '$(warning)', critical: '$(error)' }[status];
  statusItem.text = `${icon} ${fmtBytes(latest.totalBytes)}`;
  statusItem.backgroundColor =
    status === 'critical'
      ? new vscode.ThemeColor('statusBarItem.errorBackground')
      : status === 'warning'
        ? new vscode.ThemeColor('statusBarItem.warningBackground')
        : undefined;

  const md = new vscode.MarkdownString(undefined, true);
  md.appendMarkdown(`**VS Code memory: ${fmtBytes(latest.totalBytes)}** across ${latest.count} processes  \n`);
  md.appendMarkdown(`Status: ${{ good: 'OK', warning: 'High', critical: 'Critical' }[status]} (warn ${cfg.thresholds.warnMB} MB, critical ${cfg.thresholds.criticalMB} MB)\n\n`);
  const groups = Object.entries(latest.byKind).sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 5);
  md.appendMarkdown('| Group | Memory |\n|---|---:|\n');
  for (const [k, v] of groups) md.appendMarkdown(`| ${KIND_LABEL[k] ?? k} | ${fmtBytes(v.bytes)} |\n`);
  const urgent = advisories.filter((a) => a.severity !== 'info').length;
  md.appendMarkdown(`\n${urgent ? `$(warning) ${urgent} advisor${urgent === 1 ? 'y' : 'ies'} need attention` : '$(check) No urgent advisories'}  \nClick to open the dashboard.`);
  statusItem.tooltip = md;
  statusItem.show();
}

async function notify(cfg) {
  if (!cfg.notify) return;
  const mutedUntil = ctx.globalState.get('mutedUntil', 0);
  const now = Date.now();
  if (now < mutedUntil) return;
  const fresh = advisories.filter((a) => a.severity !== 'info' && now - (notifiedAt.get(a.id) ?? 0) > NOTIFY_COOLDOWN_MS);
  if (!fresh.length) return;
  for (const a of fresh) notifiedAt.set(a.id, now);
  const first = fresh[0];
  const more = fresh.length > 1 ? ` (+${fresh.length - 1} more)` : '';
  const show = first.severity === 'critical' ? vscode.window.showErrorMessage : vscode.window.showWarningMessage;
  const choice = await show(`${first.title}${more}`, 'Open Dashboard', 'Mute for 24 Hours');
  if (choice === 'Open Dashboard') openDashboard();
  else if (choice === 'Mute for 24 Hours') ctx.globalState.update('mutedUntil', Date.now() + 24 * 3600_000);
}

function schedule() {
  clearInterval(timer);
  timer = null;
  const cfg = config();
  if (!cfg.monitor) return;
  timer = setInterval(() => {
    // Nobody is looking at an unfocused window; skip the work.
    if (vscode.window.state.focused) takeSample();
  }, cfg.intervalMs);
}

// ------------------------------------------------------------------ tuning

const tuned = () => ctx.globalState.get('tuned', {});
const removed = () => ctx.globalState.get('removedExtensions', []);

/** Settings suggestions, re-checked against the live configuration. */
function tuningItems() {
  const applied = tuned();
  const cfg = vscode.workspace.getConfiguration();
  const items = [];
  for (const s of analysis?.suggestions ?? []) {
    if (s.action?.type !== 'setting' || applied[s.action.key]) continue;
    const info = cfg.inspect(s.action.key);
    // A setting this VS Code does not know (older version, extension gone)
    // cannot be written through the API, so do not offer it.
    if (!info || (info.defaultValue === undefined && info.globalValue === undefined)) continue;
    const target = desiredValue(s.action, info);
    const effective = info.globalValue ?? info.defaultValue;
    if (isDeepStrictEqual(effective, target)) continue; // already lean in this profile
    items.push({
      id: s.id,
      key: s.action.key,
      title: s.title,
      evidence: s.evidence,
      why: s.why,
      riskNote: s.riskNote,
      risk: s.risk,
      impact: s.impact,
      valueText: JSON.stringify(target),
      state: 'available',
    });
  }
  for (const [key, t] of Object.entries(applied)) {
    items.push({ id: `set:${key}`, key, title: t.title, evidence: [], why: '', riskNote: t.riskNote ?? '', risk: t.risk ?? 'behaviour', impact: t.impact ?? { level: 'low', kind: 'memory' }, valueText: JSON.stringify(t.value), state: 'applied' });
  }
  return items;
}

function desiredValue(action, info) {
  const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
  // Exclude maps are merged into whatever this profile already has. A
  // `replace` action removes entries, so its value is used as it stands.
  return isObject(action.value) && !action.replace ? { ...(isObject(info?.globalValue) ? info.globalValue : {}), ...action.value } : action.value;
}

async function applyTuning(id, { quiet = false } = {}) {
  const s = analysis?.suggestions.find((x) => x.id === id && x.action?.type === 'setting');
  if (!s) return false;
  const cfg = vscode.workspace.getConfiguration();
  const info = cfg.inspect(s.action.key);
  const value = desiredValue(s.action, info);
  try {
    await cfg.update(s.action.key, value, vscode.ConfigurationTarget.Global);
  } catch (err) {
    if (!quiet) vscode.window.showErrorMessage(`Could not set ${s.action.key}: ${err.message}`);
    return false;
  }
  const all = tuned();
  // Keep the earliest "before" value if the same key is applied twice.
  all[s.action.key] ??= { hadValue: info?.globalValue !== undefined, previous: info?.globalValue };
  Object.assign(all[s.action.key], { value, title: s.title, risk: s.risk, riskNote: s.riskNote, impact: s.impact, at: Date.now() });
  await ctx.globalState.update('tuned', all);
  refresh();
  return true;
}

async function revertTuning(key) {
  const all = tuned();
  const t = all[key];
  if (!t) return false;
  try {
    await vscode.workspace.getConfiguration().update(key, t.hadValue ? t.previous : undefined, vscode.ConfigurationTarget.Global);
  } catch (err) {
    vscode.window.showErrorMessage(`Could not restore ${key}: ${err.message}`);
    return false;
  }
  delete all[key];
  await ctx.globalState.update('tuned', all);
  refresh();
  return true;
}

async function applySafeTuning() {
  if (!analysis) await runAnalysis();
  const safe = tuningItems().filter((i) => i.state === 'available' && i.risk === 'low');
  let n = 0;
  for (const i of safe) if (await applyTuning(i.id, { quiet: true })) n++;
  vscode.window.showInformationMessage(
    n ? `VS Code Trimmer applied ${n} low-risk setting${n === 1 ? '' : 's'}. Revert any of them from the dashboard.` : 'VS Code Trimmer: no low-risk tuning left to apply.',
  );
  return n;
}

async function revertAllTuning() {
  let n = 0;
  for (const key of Object.keys(tuned())) if (await revertTuning(key)) n++;
  vscode.window.showInformationMessage(n ? `VS Code Trimmer restored ${n} setting${n === 1 ? '' : 's'}.` : 'VS Code Trimmer: nothing to revert.');
  return n;
}

// -------------------------------------------------------------- extensions

function extensionReviews() {
  const gone = new Set(removed().map((r) => r.id));
  return (analysis?.suggestions ?? [])
    .filter((s) => s.category === 'extensions' && !gone.has(s.id.slice(4)))
    .map((s) => ({
      id: s.id,
      extensionId: s.id.slice(4),
      title: s.title.replace(/^Review extension: /, ''),
      evidence: s.evidence,
      impact: s.impact,
      canUninstall: Boolean(s.action) && s.id.slice(4) !== ctx.extension.id.toLowerCase(),
      version: s.action?.version ?? null,
    }));
}

/** Uninstall one or several reviewed extensions behind a single confirmation. */
async function uninstallExtensions(extensionIds) {
  const own = ctx.extension.id.toLowerCase();
  const picked = [...new Set(extensionIds)]
    .filter((id) => id !== own)
    .map((id) => analysis?.suggestions.find((x) => x.id === `ext:${id}` && x.action?.type === 'uninstall'))
    .filter(Boolean);
  if (!picked.length) return 0;
  const names = picked.map((s) => s.action.id);
  const ok = await vscode.window.showWarningMessage(
    names.length === 1 ? `Uninstall ${names[0]}?` : `Uninstall ${names.length} extensions?`,
    {
      modal: true,
      detail: `${names.length > 1 ? names.join('\n') + '\n\n' : ''}Their settings are kept. You can reinstall from the VS Code Trimmer dashboard.`,
    },
    'Uninstall',
  );
  if (ok !== 'Uninstall') return 0;

  const done = [];
  const failed = [];
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Uninstalling extensions' }, async (progress) => {
    for (const s of picked) {
      progress.report({ message: s.action.id, increment: 100 / picked.length });
      try {
        await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', s.action.id);
        done.push({ id: s.action.id, version: s.action.version, at: Date.now() });
      } catch (err) {
        failed.push(`${s.action.id}: ${err.message}`);
      }
    }
  });
  if (done.length) {
    const gone = new Set(done.map((d) => d.id));
    await ctx.globalState.update('removedExtensions', [...removed().filter((r) => !gone.has(r.id)), ...done]);
  }
  refresh();
  if (failed.length) vscode.window.showErrorMessage(`Could not uninstall: ${failed.join('; ')}`);
  if (done.length) {
    const what = done.length === 1 ? done[0].id : `${done.length} extensions`;
    vscode.window.showInformationMessage(`Uninstalled ${what}. Reload the window to unload from memory.`, 'Reload Window').then((c) => {
      if (c) vscode.commands.executeCommand('workbench.action.reloadWindow');
    });
  }
  return done.length;
}

async function reinstallExtension(extensionId) {
  const entry = removed().find((r) => r.id === extensionId);
  if (!entry) return false;
  try {
    try {
      await vscode.commands.executeCommand('workbench.extensions.installExtension', entry.version ? `${entry.id}@${entry.version}` : entry.id);
    } catch {
      // That exact version may no longer be published.
      await vscode.commands.executeCommand('workbench.extensions.installExtension', entry.id);
    }
  } catch (err) {
    vscode.window.showErrorMessage(`Could not reinstall ${extensionId}: ${err.message}`);
    return false;
  }
  await ctx.globalState.update('removedExtensions', removed().filter((r) => r.id !== extensionId));
  refresh();
  return true;
}

// ------------------------------------------------------------------ disk

function cleanupItems() {
  return (analysis?.suggestions ?? [])
    .filter((s) => s.action?.type === 'delete')
    .map((s) => ({
      id: s.id,
      title: s.title,
      evidence: s.evidence.slice(0, 5),
      bytes: s.action.targets.reduce((n, t) => n + t.sizeBytes, 0),
      // State for folders that no longer exist is not open in any window, so
      // it is safe to delete now. Caches and old extension versions may be in
      // use by this very process and have to wait until VS Code is closed.
      canRunHere: s.id === 'del:stale-workspace-storage',
    }));
}

function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

const cleanupResultFile = () => path.join(ctx.globalStorageUri.fsPath, 'cleanup-last.json');

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The pending clean-up-on-close, if its helper process is still waiting. */
function scheduledCleanup() {
  const s = ctx.globalState.get('scheduledCleanup', null);
  if (!s) return null;
  if (isAlive(s.pid)) return s;
  ctx.globalState.update('scheduledCleanup', undefined);
  return null;
}

async function deleteNow(suggestion) {
  const root = analysis.paths.userDataDir;
  let failed = 0;
  for (const t of suggestion.action.targets) {
    if (!isInside(root, t.path)) {
      failed++;
      continue;
    }
    try {
      await fs.promises.rm(t.path, { recursive: true, force: true });
    } catch {
      failed++;
    }
  }
  analysis.suggestions = analysis.suggestions.filter((x) => x !== suggestion);
  return failed;
}

/** Start the detached helper that deletes `ids` once every window is closed. */
function scheduleOnClose(ids, bytes) {
  const previous = scheduledCleanup();
  if (previous) {
    try {
      process.kill(previous.pid);
    } catch {
      /* already gone */
    }
    ids = [...new Set([...previous.ids, ...ids])];
  }
  const request = { paths: profilePaths(), ids, resultFile: cleanupResultFile() };
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const child = cp.spawn(process.execPath, [path.join(__dirname, 'cleanup-on-exit.mjs'), JSON.stringify(request)], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env,
  });
  child.unref();
  return ctx.globalState.update('scheduledCleanup', { pid: child.pid, ids, bytes, at: Date.now() });
}

/** Clean the chosen items: what is safe now, now; the rest when VS Code closes. */
async function cleanSelected(ids) {
  const items = cleanupItems().filter((c) => ids.includes(c.id));
  if (!items.length) return false;
  const now = items.filter((c) => c.canRunHere);
  const later = items.filter((c) => !c.canRunHere);
  const sum = (list) => list.reduce((n, c) => n + c.bytes, 0);

  const lines = [];
  if (now.length) lines.push(`Deleted now (${fmtBytes(sum(now))}):`, ...now.map((c) => `  ${c.title}`));
  if (later.length) {
    if (lines.length) lines.push('');
    lines.push(`Deleted after you close every VS Code window (${fmtBytes(sum(later))}):`, ...later.map((c) => `  ${c.title}`));
    lines.push('', 'These files are in use while VS Code is open. A small helper waits in the background and removes them once VS Code has closed. You can cancel it from the dashboard until then.');
  }
  lines.push('', 'Deleted files cannot be restored.');
  const label = later.length && !now.length ? 'Schedule' : 'Delete';
  const ok = await vscode.window.showWarningMessage(`Clean up ${fmtBytes(sum(items))}?`, { modal: true, detail: lines.join('\n') }, label);
  if (ok !== label) return false;

  let failed = 0;
  for (const c of now) {
    const s = analysis.suggestions.find((x) => x.id === c.id);
    if (s) failed += await deleteNow(s);
  }
  if (later.length) await scheduleOnClose(later.map((c) => c.id), sum(later));
  refresh();

  const parts = [];
  if (now.length) parts.push(failed ? `Deleted, except ${failed} folder(s) that could not be removed.` : `Freed ${fmtBytes(sum(now))}.`);
  if (later.length) parts.push(`${fmtBytes(sum(later))} will be cleared when VS Code closes.`);
  vscode.window.showInformationMessage(parts.join(' '));
  return true;
}

async function cancelScheduledCleanup() {
  const s = scheduledCleanup();
  if (!s) return false;
  try {
    process.kill(s.pid);
  } catch {
    /* already gone */
  }
  await ctx.globalState.update('scheduledCleanup', undefined);
  refresh();
  return true;
}

/** On start-up, say what a clean-up scheduled in the previous session did. */
function reportLastCleanup() {
  let result;
  try {
    result = JSON.parse(fs.readFileSync(cleanupResultFile(), 'utf8'));
  } catch {
    return;
  }
  if (!result?.at || result.at <= ctx.globalState.get('cleanupSeenAt', 0)) return;
  ctx.globalState.update('cleanupSeenAt', result.at);
  if (result.status === 'done') {
    const failed = result.results.filter((r) => r.status !== 'applied');
    vscode.window.showInformationMessage(
      `VS Code Trimmer cleared ${fmtBytes(result.freedBytes)} after VS Code closed.${failed.length ? ` ${failed.length} item(s) could not be cleared.` : ''}`,
    );
  } else if (result.status === 'failed') {
    vscode.window.showWarningMessage(`VS Code Trimmer: the scheduled clean-up failed. ${result.error}`);
  }
}

// --------------------------------------------------------------- dashboard

function buildState() {
  const cfg = config();
  const inst = analysis?.extensions?.installed ?? [];
  const disabled = new Set(analysis?.state?.disabled ?? []);
  const cleanup = cleanupItems();
  return {
    analysing: Boolean(analysing),
    analysedAt,
    version: vscode.version,
    sample: latest,
    sys: latest?.sys ?? systemMemory(),
    history,
    thresholds: cfg.thresholds,
    monitor: { enabled: cfg.monitor, intervalSeconds: cfg.intervalMs / 1000 },
    status: latest ? memoryStatus(latest.totalBytes, cfg.thresholds) : null,
    kindLabels: KIND_LABEL,
    extensions: analysis && {
      installed: inst.length,
      withCode: inst.filter((e) => e.hasCode).length,
      eager: inst.filter((e) => e.eager && e.hasCode && !disabled.has(e.id)).map((e) => e.id),
      sessions: analysis.logs?.sessionsWithLogs ?? 0,
    },
    reclaimableBytes: cleanup.reduce((n, c) => n + c.bytes, 0),
    advisories,
    tuning: tuningItems(),
    reviews: extensionReviews(),
    removed: removed(),
    cleanup,
    scheduledCleanup: scheduledCleanup(),
  };
}

function postState() {
  if (panel?.visible) panel.webview.postMessage({ type: 'state', state: buildState() });
}

function openDashboard() {
  if (panel) {
    panel.reveal();
  } else {
    const media = vscode.Uri.joinPath(ctx.extensionUri, 'media');
    panel = vscode.window.createWebviewPanel('vscTrimmer.dashboard', 'VS Code Trimmer', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [media],
    });
    const nonce = crypto.randomBytes(16).toString('base64');
    const uri = (f) => panel.webview.asWebviewUri(vscode.Uri.joinPath(media, f));
    panel.webview.html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${uri('dashboard.css')}">
<title>VS Code Trimmer</title>
</head>
<body>
<div id="app" class="viz-root"></div>
<div id="tooltip" role="tooltip" hidden></div>
<script nonce="${nonce}" src="${uri('dashboard.js')}"></script>
</body>
</html>`;
    panel.webview.onDidReceiveMessage(onMessage, null, ctx.subscriptions);
    panel.onDidChangeViewState(() => postState(), null, ctx.subscriptions);
    panel.onDidDispose(() => (panel = null), null, ctx.subscriptions);
  }
  if (!analysis || Date.now() - analysedAt > ANALYSIS_MAX_AGE_MS) runAnalysis();
  else postState();
}

async function onMessage(msg) {
  switch (msg.type) {
    case 'ready':
      return postState();
    case 'refresh':
      return runAnalysis();
    case 'apply':
      return applyTuning(msg.id);
    case 'revert':
      return revertTuning(msg.key);
    case 'applySafe':
      return applySafeTuning();
    case 'revertAll':
      return revertAllTuning();
    case 'uninstall':
      return uninstallExtensions(Array.isArray(msg.extensionIds) ? msg.extensionIds.map(String) : [String(msg.extensionId)]);
    case 'reinstall':
      return reinstallExtension(msg.extensionId);
    case 'clean':
      return cleanSelected(Array.isArray(msg.ids) ? msg.ids.map(String) : []);
    case 'cancelClean':
      return cancelScheduledCleanup();
    case 'openSetting':
      return vscode.commands.executeCommand('workbench.action.openSettings', String(msg.key));
    case 'showExtension':
      return vscode.commands.executeCommand('workbench.extensions.search', `@installed ${msg.extensionId}`);
    case 'command':
      // Only a fixed set of built-in commands may be triggered from the page.
      if (['workbench.action.showRuntimeExtensions', 'workbench.action.reloadWindow', 'workbench.action.openProcessExplorer'].includes(msg.command)) {
        return vscode.commands.executeCommand(msg.command);
      }
  }
}

async function showAdvisories() {
  if (!latest) await takeSample();
  if (!advisories.length) return vscode.window.showInformationMessage('VS Code Trimmer: no advisories right now.');
  const icon = { critical: '$(error)', warning: '$(warning)', info: '$(info)' };
  const pick = await vscode.window.showQuickPick(
    advisories.map((a) => ({ label: `${icon[a.severity]} ${a.title}`, detail: a.detail, advisory: a })),
    { title: 'VS Code Trimmer advisories', placeHolder: 'Select one to open the dashboard', matchOnDetail: true },
  );
  if (pick) openDashboard();
}

// ---------------------------------------------------------------- lifecycle

function activate(context) {
  ctx = context;
  statusItem = vscode.window.createStatusBarItem('vscTrimmer.memory', vscode.StatusBarAlignment.Right, 90);
  statusItem.name = 'VS Code Trimmer';
  statusItem.command = 'vscTrimmer.openDashboard';
  statusItem.accessibilityInformation = { label: 'VS Code memory use. Open the VS Code Trimmer dashboard.' };

  context.subscriptions.push(
    statusItem,
    vscode.commands.registerCommand('vscTrimmer.openDashboard', openDashboard),
    vscode.commands.registerCommand('vscTrimmer.analyze', () => runAnalysis()),
    vscode.commands.registerCommand('vscTrimmer.showAdvisories', showAdvisories),
    vscode.commands.registerCommand('vscTrimmer.applySafeTuning', applySafeTuning),
    vscode.commands.registerCommand('vscTrimmer.revertTuning', revertAllTuning),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('vscTrimmer')) schedule();
      refresh();
    }),
    vscode.window.onDidChangeWindowState((s) => {
      // Catch up when the window comes back after a long time unfocused.
      if (s.focused && config().monitor && (!latest || Date.now() - latest.t > config().intervalMs)) takeSample();
    }),
    { dispose: () => clearInterval(timer) },
  );

  updateStatusBar(config());
  schedule();
  reportLastCleanup();
  if (config().monitor) setTimeout(takeSample, 4000);

  // Returned for tests and for other extensions; not a stability promise.
  return {
    takeSample,
    runAnalysis,
    getState: buildState,
    applyTuning,
    revertTuning,
  };
}

function deactivate() {
  clearInterval(timer);
}

module.exports = { activate, deactivate };
