import { HEAVY_DIRS } from '../collect/workspace.js';

// Each rule compares the effective value (user setting, else VS Code's
// default) against a leaner one and only fires when they differ.
const SIMPLE_RULES = [
  {
    key: 'workbench.editor.limit.enabled',
    def: false,
    want: true,
    when: (v) => v !== true,
    title: 'Cap the number of open editor tabs',
    why: 'Every open tab keeps its text model, undo history and language-service state in memory. With the limit on, VS Code closes the least recently used tab once the cap is reached (workbench.editor.limit.value, default 10).',
    impact: { level: 'medium', kind: 'memory' },
    risk: 'behaviour',
    riskNote: 'Older tabs close on their own. Tabs with unsaved changes are never closed.',
  },
  {
    key: 'editor.largeFileOptimizations',
    def: true,
    want: true,
    when: (v) => v === false,
    title: 'Re-enable large file optimisations',
    why: 'With this off, VS Code runs tokenisation, wrapping and folding on very large files, which is memory- and CPU-heavy.',
    impact: { level: 'medium', kind: 'memory' },
    risk: 'behaviour',
    riskNote: 'Very large files lose some editor features such as syntax colouring.',
  },
  {
    key: 'typescript.tsserver.maxTsServerMemory',
    def: 3072,
    want: 3072,
    when: (v) => typeof v === 'number' && v > 4096,
    title: 'Lower the TypeScript server memory ceiling',
    why: 'The TypeScript language server is allowed to grow to this many MB before it restarts.',
    impact: { level: 'medium', kind: 'memory' },
    risk: 'behaviour',
    riskNote: 'Very large TypeScript projects may need the higher ceiling and could restart the server more often.',
  },
  {
    key: 'search.followSymlinks',
    def: true,
    want: false,
    when: (v) => v !== false,
    title: 'Stop search from following symlinks',
    why: 'Following symlinks makes search and Quick Open crawl linked trees as well, sometimes the same files twice.',
    impact: { level: 'low', kind: 'cpu' },
    risk: 'low',
    riskNote: 'Files reachable only through a symlink no longer show up in search.',
  },
  {
    key: 'editor.minimap.enabled',
    def: true,
    want: false,
    when: (v) => v !== false,
    title: 'Turn off the minimap',
    why: 'The minimap renders a second, scaled copy of each visible editor.',
    impact: { level: 'low', kind: 'memory' },
    risk: 'behaviour',
    riskNote: 'The code overview strip at the right of the editor disappears.',
  },
  {
    key: 'git.autofetch',
    def: false,
    want: false,
    when: (v) => v === true || v === 'all',
    title: 'Turn off periodic git fetch',
    why: 'Auto-fetch starts git processes in the background for every open repository on a timer.',
    impact: { level: 'low', kind: 'cpu' },
    risk: 'behaviour',
    riskNote: 'Incoming-change counts update only when you fetch or pull yourself.',
  },
  {
    key: 'typescript.tsc.autoDetect',
    def: 'on',
    want: 'off',
    when: (v) => v !== 'off',
    title: 'Turn off TypeScript task auto-detection',
    why: 'VS Code scans the workspace for tsconfig files to offer build tasks.',
    impact: { level: 'low', kind: 'startup' },
    risk: 'behaviour',
    riskNote: 'tsc build/watch tasks are no longer listed automatically under Run Task; tasks.json entries still work.',
  },
  {
    key: 'npm.autoDetect',
    def: 'on',
    want: 'off',
    when: (v) => v !== 'off',
    title: 'Turn off npm script task auto-detection',
    why: 'VS Code reads every package.json in the workspace to offer npm scripts as tasks.',
    impact: { level: 'low', kind: 'startup' },
    risk: 'behaviour',
    riskNote: 'npm scripts are no longer listed automatically under Run Task; the NPM Scripts view and tasks.json still work.',
  },
  ...['gulp', 'grunt', 'jake'].map((tool) => ({
    key: `${tool}.autoDetect`,
    def: 'off',
    want: 'off',
    when: (v) => v === 'on',
    title: `Turn off ${tool} task auto-detection`,
    why: `VS Code runs ${tool} in the background to discover tasks.`,
    impact: { level: 'low', kind: 'startup' },
    risk: 'behaviour',
    riskNote: `${tool} tasks are no longer listed automatically under Run Task.`,
  })),
  {
    key: 'terminal.integrated.scrollback',
    def: 1000,
    want: 1000,
    when: (v) => typeof v === 'number' && v > 5000,
    title: 'Reduce terminal scrollback',
    why: 'Each terminal keeps this many lines in memory.',
    impact: { level: 'low', kind: 'memory' },
    risk: 'behaviour',
    riskNote: 'Terminals keep fewer lines of history.',
  },
  {
    key: 'window.restoreWindows',
    def: 'all',
    want: 'one',
    when: (v) => v !== 'one' && v !== 'none',
    title: 'Restore only the last window on startup',
    why: 'By default every window that was open is reopened at launch, each with its own renderer and extension host.',
    impact: { level: 'low', kind: 'startup' },
    risk: 'behaviour',
    riskNote: 'After a restart only the last active window comes back; reopen others from File > Open Recent.',
  },
];

const fmt = (v) => JSON.stringify(v);

function globCovers(globs, name) {
  const re = new RegExp(`(^|/)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(/|$)`);
  return Object.entries(globs ?? {}).some(([glob, on]) => on === true && re.test(glob));
}

function excludeRules(settings, workspaces) {
  const totals = new Map();
  const all = workspaces.flatMap((ws) => ws.heavy).sort((a, b) => b.files - a.files);
  for (const h of all) {
    // A folder like bin/ or build/ holding a handful of files is probably
    // source, not build output, so it is not evidence.
    if (HEAVY_DIRS[h.name].ambiguous && h.files < 200) continue;
    const t = totals.get(h.name) ?? { files: 0, capped: false, paths: [] };
    t.files += h.files;
    t.capped ||= h.capped;
    t.paths.push(h.path);
    totals.set(h.name, t);
  }
  const candidates = [...totals.entries()]
    .filter(([name, t]) => t.files >= (HEAVY_DIRS[name].ambiguous ? 1000 : 200))
    .sort((a, b) => b[1].files - a[1].files);
  if (!candidates.length) return [];
  const isAmbiguous = (name) => Boolean(HEAVY_DIRS[name].ambiguous);

  const evidenceFor = (names) =>
    names.map((name) => {
      const t = totals.get(name);
      const more = t.paths.length > 1 ? ` (+${t.paths.length - 1} more)` : '';
      return `${name}: ${t.capped ? 'over ' : ''}${t.files.toLocaleString('en')} files, e.g. ${t.paths[0]}${more}`;
    });

  const out = [];

  const watcherCur = settings['files.watcherExclude'];
  const watcherAdd = candidates.map(([n]) => n).filter((n) => !globCovers(watcherCur, n));
  if (watcherAdd.length) {
    const files = watcherAdd.reduce((s, n) => s + totals.get(n).files, 0);
    out.push({
      id: 'set:files.watcherExclude',
      category: 'settings',
      title: 'Stop the file watcher tracking generated folders',
      evidence: [
        'Found in your recently opened workspaces and not covered by files.watcherExclude:',
        ...evidenceFor(watcherAdd),
      ],
      why: 'The file-watcher process holds state for every folder it watches and wakes up on every change inside them (installs, builds).',
      impact: { level: files >= 5000 ? 'medium' : 'low', kind: 'memory' },
      // The globs apply to every workspace. Names such as bin/ or build/ can
      // also be real source folders elsewhere, so that case is not "safe".
      risk: watcherAdd.some(isAmbiguous) ? 'behaviour' : 'low',
      riskNote:
        'Changes made inside these folders by other tools no longer refresh the Explorer automatically.' +
        (watcherAdd.some(isAmbiguous)
          ? ` This applies in every workspace, including any where ${watcherAdd.filter(isAmbiguous).join('/, ')}/ holds source code (editing and saving there still works).`
          : ''),
      action: {
        type: 'setting',
        key: 'files.watcherExclude',
        previous: watcherCur,
        value: { ...(watcherCur ?? {}), ...Object.fromEntries(watcherAdd.map((n) => [`**/${n}/**`, true])) },
      },
    });
  }

  const searchCur = settings['search.exclude'];
  const searchEffective = { '**/node_modules': true, '**/bower_components': true, ...(searchCur ?? {}) };
  // Hiding source from search is worse than not watching it, so ambiguous
  // names are never added here.
  const searchAdd = candidates.map(([n]) => n).filter((n) => !isAmbiguous(n) && !globCovers(searchEffective, n));
  if (searchAdd.length) {
    out.push({
      id: 'set:search.exclude',
      category: 'settings',
      title: 'Leave generated folders out of search and Quick Open',
      evidence: ['Not covered by search.exclude:', ...evidenceFor(searchAdd)],
      why: 'Search and Quick Open index and scan these folders on every query.',
      impact: { level: 'low', kind: 'cpu' },
      risk: 'behaviour',
      riskNote: 'Files in these folders stop appearing in search results and Quick Open (they stay visible in the Explorer).',
      action: {
        type: 'setting',
        key: 'search.exclude',
        previous: searchCur,
        value: { ...(searchCur ?? {}), ...Object.fromEntries(searchAdd.map((n) => [`**/${n}`, true])) },
      },
    });
  }
  return out;
}

export function settingsRules({ settings, workspaces = [], windowCount = null }) {
  const value = settings.value;
  const out = [];
  for (const rule of SIMPLE_RULES) {
    const has = Object.hasOwn(value, rule.key);
    const current = has ? value[rule.key] : rule.def;
    if (!rule.when(current)) continue;
    const evidence = [`Currently ${fmt(current)}${has ? '' : ' (VS Code default)'}; suggested ${fmt(rule.want)}.`];
    if (rule.key === 'window.restoreWindows' && windowCount != null) {
      evidence.push(`${windowCount} window${windowCount === 1 ? '' : 's'} open right now.`);
    }
    out.push({
      id: `set:${rule.key}`,
      category: 'settings',
      title: rule.title,
      evidence,
      why: rule.why,
      impact: rule.impact,
      risk: rule.risk,
      riskNote: rule.riskNote,
      action: { type: 'setting', key: rule.key, previous: has ? value[rule.key] : undefined, value: rule.want },
    });
  }
  out.push(...excludeRules(value, workspaces));
  return out;
}
