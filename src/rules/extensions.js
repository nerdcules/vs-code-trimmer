import { fmtBytes } from '../fsutil.js';

// Extensions whose job VS Code now does itself, or that their authors retired.
export const SUPERSEDED = {
  'coenraads.bracket-pair-colorizer': 'Built in: editor.bracketPairColorization.enabled.',
  'coenraads.bracket-pair-colorizer-2': 'Built in: editor.bracketPairColorization.enabled.',
  '2gua.rainbow-brackets': 'Built in: editor.bracketPairColorization.enabled.',
  'formulahendry.auto-close-tag': 'Built in for HTML and JSX: html.autoClosingTags and the JS/TS autoClosingTags settings.',
  'msjsdiag.debugger-for-chrome': 'Deprecated: the built-in JavaScript debugger debugs Chrome.',
  'msjsdiag.debugger-for-edge': 'Deprecated: the built-in JavaScript debugger debugs Edge.',
  'hookyqr.beautify': 'Deprecated by its author; VS Code ships formatters for JS, CSS and HTML.',
  'eg2.tslint': 'Deprecated along with TSLint itself; ESLint replaces it.',
  'ms-vscode.vscode-typescript-tslint-plugin': 'Deprecated along with TSLint itself; ESLint replaces it.',
  'shan.code-settings-sync': 'Built in: Settings Sync.',
  'hbenl.vscode-test-explorer': 'Deprecated by its author in favour of VS Code\'s built-in Testing view.',
};

const CHILD_PROCESS_MIN = 150 * 1024 * 1024;
const RECENT_INSTALL_MS = 14 * 24 * 3600 * 1000;
const LEVELS = ['low', 'medium', 'high'];
const higher = (a, b) => (LEVELS.indexOf(a) >= LEVELS.indexOf(b) ? a : b);

export function extensionRules({ extensions, logs, state, tree, settings = {}, now = Date.now() }) {
  const disabled = new Set(state?.disabled ?? []);
  const installed = extensions.installed;
  const ids = new Set(installed.map((e) => e.id));
  // With the native TypeScript preview switched on, the nightly JS/TS
  // language service is installed but never the one in use.
  const tsgoActive = settings['js/ts.experimental.useTsgo'] === true && ids.has('typescriptteam.native-preview');
  const dependedOn = new Map();
  for (const e of installed) {
    for (const d of e.dependsOn) {
      if (!dependedOn.has(d)) dependedOn.set(d, []);
      dependedOn.get(d).push(e.id);
    }
  }
  const sessions = logs?.sessionsWithLogs ?? 0;
  const out = [];

  for (const e of installed) {
    if (disabled.has(e.id)) continue;
    const reasons = [];
    let level = 'low';
    let kind = 'startup';
    const act = logs?.activations?.[e.id];

    const child = tree?.byExtension?.[e.id];
    if (child && child.bytes >= CHILD_PROCESS_MIN) {
      reasons.push(
        `Its own background process${child.count === 1 ? '' : 'es'} (${child.count}) ${child.count === 1 ? 'is' : 'are'} using ${fmtBytes(child.bytes)} right now.`,
      );
      level = higher(level, child.bytes >= 400 * 1024 * 1024 ? 'high' : 'medium');
      kind = 'memory';
    }

    if (e.eager && e.hasCode) {
      let line = 'Declares activation event "*", so it loads into every window at startup whether or not it is needed.';
      if (act && sessions) line += ` Activated at startup in ${act.startupSessions} of the last ${sessions} logged sessions.`;
      reasons.push(line);
      level = higher(level, 'medium');
    }

    if (SUPERSEDED[e.id]) {
      reasons.push(SUPERSEDED[e.id]);
      level = higher(level, e.hasCode ? 'medium' : 'low');
    }

    if (e.id === 'ms-vscode.vscode-typescript-next' && tsgoActive) {
      reasons.push('Redundant: "js/ts.experimental.useTsgo" is on, so the native TypeScript preview provides the language service instead.');
    }

    const recentlyInstalled = e.installedAt != null && now - e.installedAt < RECENT_INSTALL_MS;
    const installedBeforeLogs = e.installedAt == null || logs?.oldestSessionMs == null || e.installedAt < logs.oldestSessionMs;
    if (e.hasCode && !act && sessions >= 3 && !recentlyInstalled && installedBeforeLogs && !e.isPack) {
      reasons.push(
        `Never activated in the last ${sessions} logged sessions on this machine (remote/WSL/container sessions log elsewhere and are not counted).`,
      );
    }

    if (!reasons.length) continue;

    const dependants = dependedOn.get(e.id) ?? [];
    const evidence = [...reasons, `Installed size ${fmtBytes(e.sizeBytes)}.`];
    if (dependants.length) evidence.push(`Required by: ${dependants.join(', ')} (so it cannot be removed on its own).`);

    out.push({
      id: `ext:${e.id}`,
      category: 'extensions',
      title: `Review extension: ${e.displayName} (${e.id})`,
      evidence,
      why: 'An extension that is not earning its keep costs startup time, extension-host memory, and sometimes whole background processes. Uninstall it, or keep it and disable it per workspace (Extensions view > gear > Disable (Workspace)).',
      impact: { level, kind },
      risk: 'removes',
      riskNote: `Uninstalls the extension. Undo reinstalls ${e.id}@${e.version}; its settings are kept.`,
      action: dependants.length ? null : { type: 'uninstall', id: e.id, version: e.version },
    });
  }
  return out;
}
