// Turns measurements into advisories. No VS Code API here, so it can be
// tested with plain Node.
'use strict';

const MB = 1024 * 1024;
const RANK = { critical: 0, warning: 1, info: 2 };

const KIND_LABEL = {
  main: 'Main process',
  window: 'Windows',
  'extension-host': 'Extension host',
  'extension-child': 'Started by extensions',
  gpu: 'GPU process',
  'shared-process': 'Shared process',
  'file-watcher': 'File watcher',
  'pty-host': 'Terminal host',
  terminal: 'Terminals',
  'agent-host': 'Agent host',
  'agent-child': 'Started by agent host',
  utility: 'Utility processes',
  child: 'Other child processes',
};

function fmtBytes(n) {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 1 : 2)} GB`;
  if (n >= MB) return `${Math.round(n / MB)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** 'good' | 'warning' | 'critical' for a memory total against the thresholds (in MB). */
function memoryStatus(totalBytes, thresholds) {
  const mb = totalBytes / MB;
  if (mb >= thresholds.criticalMB) return 'critical';
  if (mb >= thresholds.warnMB) return 'warning';
  return 'good';
}

function largestGroup(sample) {
  const top = Object.entries(sample.byKind ?? {}).sort((a, b) => b[1].bytes - a[1].bytes)[0];
  return top ? `${KIND_LABEL[top[0]] ?? top[0]} (${fmtBytes(top[1].bytes)})` : null;
}

/**
 * @param sample      latest measurement, or null
 * @param history     [{ t, totalBytes }] oldest first
 * @param sys         { totalBytes, freeBytes } for the machine
 * @param thresholds  { warnMB, criticalMB, extensionProcessMB }
 * @param analysis    last full analysis, or null
 */
function buildAdvisories({ sample, history = [], sys, thresholds, analysis = null, now = Date.now() }) {
  const out = [];

  if (sample?.running) {
    const status = memoryStatus(sample.totalBytes, thresholds);
    if (status !== 'good') {
      const limit = status === 'critical' ? thresholds.criticalMB : thresholds.warnMB;
      const group = largestGroup(sample);
      out.push({
        id: `memory-${status}`,
        severity: status,
        title: `VS Code is using ${fmtBytes(sample.totalBytes)}`,
        detail: `That is above your ${status} threshold of ${limit.toLocaleString('en')} MB.${group ? ` Largest group: ${group}.` : ''}`,
      });
    }

    for (const [id, v] of Object.entries(sample.byExtension ?? {}).sort((a, b) => b[1].bytes - a[1].bytes)) {
      if (v.bytes / MB < thresholds.extensionProcessMB) continue;
      out.push({
        id: `extension-process:${id}`,
        severity: 'warning',
        title: `${id} is using ${fmtBytes(v.bytes)} in background processes`,
        detail: `${v.count} process${v.count === 1 ? '' : 'es'} started by this extension. Restarting its language server, or disabling it in workspaces that do not need it, releases this.`,
        extensionId: id,
      });
    }

    // Sustained growth suggests a leak; a window reload is the usual cure.
    const base = history.find((h) => now - h.t <= 90 * 60_000);
    if (base && now - base.t >= 30 * 60_000) {
      const grew = sample.totalBytes - base.totalBytes;
      if (grew >= 500 * MB && grew / base.totalBytes >= 0.25) {
        out.push({
          id: 'memory-growth',
          severity: 'warning',
          title: `Memory has grown by ${fmtBytes(grew)} in the last ${Math.round((now - base.t) / 60_000)} minutes`,
          detail: 'Steady growth without new work usually means something is leaking. "Developer: Reload Window" resets the window and its extension host.',
        });
      }
    }
  }

  if (sys?.totalBytes) {
    const freeShare = sys.freeBytes / sys.totalBytes;
    if (freeShare < 0.1) {
      out.push({
        id: 'system-memory-low',
        severity: freeShare < 0.05 ? 'critical' : 'warning',
        title: `System memory is nearly full: ${fmtBytes(sys.freeBytes)} of ${fmtBytes(sys.totalBytes)} free`,
        detail: 'When the machine runs short, everything slows down as memory is paged to disk. Closing VS Code windows or other large applications helps most.',
      });
    }
  }

  if (analysis) {
    if (analysis.settings?.error) {
      out.push({
        id: 'settings-unreadable',
        severity: 'warning',
        title: 'settings.json could not be read',
        detail: `${analysis.settings.error}. Settings tuning is unavailable until this is fixed.`,
      });
    }
    (analysis.findings ?? []).forEach((text, i) => {
      // The system-memory observation is covered live above.
      if (/system has only/i.test(text)) return;
      out.push({ id: `observation:${i}`, severity: 'info', title: text.split('. ')[0] + '.', detail: text.split('. ').slice(1).join('. ') });
    });
    for (const s of analysis.suggestions ?? []) {
      if (s.category !== 'extensions' || s.impact.level === 'low') continue;
      out.push({
        id: `review:${s.id}`,
        severity: 'info',
        title: s.title,
        detail: s.evidence.slice(0, -1).join(' '),
        extensionId: s.id.slice(4),
      });
    }
  }

  return out.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}

module.exports = { buildAdvisories, memoryStatus, fmtBytes, KIND_LABEL, MB };
