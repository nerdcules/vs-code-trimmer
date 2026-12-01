import { fmtBytes } from './fsutil.js';

const KIND_LABEL = {
  main: 'Main process',
  window: 'Windows (renderers, webviews)',
  'extension-host': 'Extension hosts',
  'extension-child': 'Started by extensions',
  gpu: 'GPU process',
  'shared-process': 'Shared process',
  'file-watcher': 'File watchers',
  'pty-host': 'Terminal host',
  terminal: 'Terminal shells and their children',
  'agent-host': 'Agent host',
  'agent-child': 'Started by agent host',
  utility: 'Utility processes',
  child: 'Other child processes',
};

const RISK_LABEL = {
  low: 'low',
  behaviour: 'changes behaviour',
  removes: 'removes something',
};

export function makeStyle(enabled) {
  const wrap = (code) => (s) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  return { bold: wrap(1), dim: wrap(2), red: wrap(31), yellow: wrap(33), green: wrap(32), cyan: wrap(36) };
}

function table(rows, aligns) {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
  return rows.map((r) =>
    '  ' + r.map((cell, c) => (aligns[c] === 'r' ? String(cell).padStart(widths[c]) : String(cell).padEnd(widths[c]))).join('  ').trimEnd(),
  );
}

export function describeAction(action) {
  if (!action) return 'Manual: no automatic action (see note).';
  if (action.type === 'setting') return `Set "${action.key}" in settings.json.`;
  if (action.type === 'uninstall') return `Uninstall ${action.id}.`;
  const bytes = action.targets.reduce((s, t) => s + t.sizeBytes, 0);
  return `Delete ${action.targets.length} folder${action.targets.length === 1 ? '' : 's'} (${fmtBytes(bytes)}).`;
}

/** `seen` lets a list print an explanation shared by many suggestions once. */
export function renderSuggestion(s, n, style, seen = new Set()) {
  const levelColour = { high: style.red, medium: style.yellow, low: style.dim }[s.impact.level];
  const lines = [];
  lines.push(`${style.bold(`${String(n).padStart(2)}. ${s.title}`)}`);
  lines.push(`    ${levelColour(`impact: ${s.impact.level} (${s.impact.kind})`)}   risk: ${RISK_LABEL[s.risk]}   ${style.dim(`id: ${s.id}`)}`);
  for (const e of s.evidence) lines.push(`    ${e}`);
  if (!seen.has(s.why)) lines.push(`    ${style.dim(s.why)}`);
  seen.add(s.why);
  lines.push(`    ${style.dim(`Side effect: ${s.riskNote}`)}`);
  lines.push(`    ${style.cyan(`Action: ${describeAction(s.action)}`)}`);
  return lines;
}

export function renderReport(r, { color = false } = {}) {
  const style = makeStyle(color);
  const out = [];
  const h = (t) => out.push('', style.bold(t), style.dim('-'.repeat(t.length)));

  out.push(style.bold('VS Code Trimmer report'));
  if (r.status.available) {
    out.push(`VS Code ${(r.status.version ?? '(version unknown)').replace(/^Code\s+/, '')}`);
    if (r.status.memoryTotalGB) out.push(`System memory: ${r.status.memoryTotalGB} GB total, ${r.status.memoryFreeGB} GB free`);
  }
  out.push(style.dim(`Profile: ${r.paths.userDataDir}`));

  h('Memory in use right now');
  if (!r.tree) {
    out.push(`  Not measured (${r.status.error ?? 'process list unavailable'}).`);
  } else if (!r.tree.running) {
    out.push('  VS Code is not running, so there is nothing to measure. Start it and run this again.');
  } else {
    out.push(`  ${style.bold(fmtBytes(r.tree.totalBytes))} working set across ${r.tree.count} processes`);
    out.push(style.dim('  (working set counts shared pages once per process, so the true total is somewhat lower)'));
    out.push('');
    const kinds = Object.entries(r.tree.byKind).sort((a, b) => b[1].bytes - a[1].bytes);
    out.push(...table([['Group', 'Procs', 'Memory'], ...kinds.map(([k, v]) => [KIND_LABEL[k] ?? k, v.count, fmtBytes(v.bytes)])], ['l', 'r', 'r']));

    const ext = Object.entries(r.tree.byExtension).sort((a, b) => b[1].bytes - a[1].bytes);
    if (ext.length) {
      const rows = ext.map(([id, v]) => [id, v.count, fmtBytes(v.bytes)]);
      const all = r.tree.byKind['extension-child'] ?? { count: 0, bytes: 0 };
      const restCount = all.count - ext.reduce((s, [, v]) => s + v.count, 0);
      const restBytes = all.bytes - ext.reduce((s, [, v]) => s + v.bytes, 0);
      if (restCount > 0) rows.push(['(could not be tied to one extension)', restCount, fmtBytes(restBytes)]);
      out.push('', '  Background processes started by extensions:');
      out.push(...table([['Extension', 'Procs', 'Memory'], ...rows], ['l', 'r', 'r']));
    }
    out.push('', '  Largest processes:');
    out.push(
      ...table(
        [['PID', 'Memory', 'Process'], ...r.tree.procs.slice(0, 8).map((p) => [p.pid, fmtBytes(p.rssBytes), (p.extensionId ? `[${p.extensionId}] ` : '') + p.name.slice(0, 70)])],
        ['r', 'r', 'l'],
      ),
    );
    out.push(style.dim('  Memory used by each extension inside the shared extension host is only visible from'));
    out.push(style.dim('  within VS Code: run "Developer: Show Running Extensions" there.'));
  }

  h('Extensions');
  const inst = r.extensions.installed;
  const disabled = new Set(r.state.disabled);
  const withCode = inst.filter((e) => e.hasCode);
  const eager = withCode.filter((e) => e.eager && !disabled.has(e.id));
  out.push(`  ${inst.length} installed (${withCode.length} run code, ${inst.length - withCode.length} are declarative only), ${disabled.size} disabled`);
  out.push(`  ${fmtBytes(inst.reduce((s, e) => s + e.sizeBytes, 0))} on disk, plus ${fmtBytes(r.extensions.obsolete.reduce((s, o) => s + o.sizeBytes, 0))} in ${r.extensions.obsolete.length} obsolete folders`);
  if (eager.length) out.push(`  Load at every startup ("*"): ${eager.map((e) => e.id).join(', ')}`);
  if (r.logs.sessionsWithLogs) {
    const acts = Object.entries(r.logs.activations).filter(([id]) => !id.startsWith('vscode.'));
    const startup = acts.filter(([, a]) => a.startupSessions > 0).map(([id]) => id);
    out.push(`  Activation history from ${r.logs.sessionsWithLogs} logged sessions: ${acts.length} extensions activated, ${startup.length} of them during startup`);
  } else {
    out.push('  No extension host logs found, so activation history is unavailable.');
  }

  h('Disk');
  const disk = [
    ['Area', 'Size'],
    ...r.storage.caches.map((c) => [`cache: ${c.name}`, fmtBytes(c.sizeBytes)]),
    ['workspaceStorage', `${fmtBytes(r.storage.workspaceStorageBytes)} (${r.storage.workspaces.length} workspaces, ${r.storage.workspaces.filter((w) => w.stale).length} stale)`],
    ...r.storage.other.map((o) => [o.name, fmtBytes(o.sizeBytes)]),
  ];
  out.push(...table(disk, ['l', 'l']));

  if (r.workspaces.length) {
    out.push('', `  Workspaces scanned for heavy folders: ${r.workspaces.map((w) => w.root).join(', ')}`);
  }

  if (r.settings.error) {
    out.push('', style.red(`  settings.json could not be parsed (${r.settings.error}); settings suggestions are skipped.`));
  }

  if (r.findings.length) {
    h('Observations');
    for (const f of r.findings) out.push(`  - ${f}`);
  }

  h(`Suggestions (${r.suggestions.length})`);
  if (!r.suggestions.length) out.push('  Nothing to suggest.');
  const seen = new Set();
  r.suggestions.forEach((s, i) => {
    out.push(...renderSuggestion(s, i + 1, style, seen), '');
  });
  if (r.suggestions.length) {
    out.push(style.dim('Nothing has been changed. To choose suggestions to apply:  node bin/vsc-trimmer.js apply'));
    out.push(style.dim('Preview without writing:                              node bin/vsc-trimmer.js apply --dry-run'));
  }
  return out.join('\n');
}

/** JSON output: the same data, minus bulky raw fields. */
export function toJson(r) {
  return JSON.stringify(
    {
      ...r,
      tree: r.tree && { ...r.tree, procs: r.tree.procs.map(({ cmd, ...p }) => p) },
      settings: { path: r.settings.path, exists: r.settings.exists, error: r.settings.error },
    },
    null,
    2,
  );
}
