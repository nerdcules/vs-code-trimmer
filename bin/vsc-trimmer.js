#!/usr/bin/env node
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';

// node:sqlite prints an "experimental" warning on some Node versions; it is
// only used to read one value, so keep the report clean.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  if (String(warning?.message ?? warning).includes('SQLite')) return;
  emitWarning.call(process, warning, ...rest);
};

const { analyze } = await import('../src/analyze.js');
const { applySuggestions, selectSuggestions } = await import('../src/apply.js');
const { fmtBytes } = await import('../src/fsutil.js');
const { resolvePaths } = await import('../src/paths.js');
const { describeAction, makeStyle, renderReport, renderSuggestion, toJson } = await import('../src/report.js');
const { undo } = await import('../src/undo.js');

const HELP = `vsc-trimmer - examine VS Code's performance and trim its footprint

Usage
  vsc-trimmer analyze [--workspace <dir>]... [--json]
  vsc-trimmer apply   [--only <selection>] [--yes] [--dry-run] [--force]
  vsc-trimmer undo    [<backup-name>] [--force]

Commands
  analyze   Measure and report. Changes nothing. (default)
  apply     Re-run the analysis, let you choose suggestions, back up, apply.
  undo      Revert the most recent apply (or the named backup).

Options
  --workspace <dir>      Folder to scan for heavy directories (repeatable).
                         Default: your five most recently opened folders.
  --json                 Print the analysis as JSON.
  --only <selection>     Suggestions to apply without prompting: numbers or
                         ranges (1,3-5), ids (set:*, ext:publisher.name),
                         or the keywords safe / all.
  --yes                  Skip the confirmation prompt (requires --only).
  --dry-run              Show what apply would do; write nothing.
  --force                apply: delete caches without the "VS Code is closed"
                         check. undo: restore even if settings were edited since.
  --insiders             Target VS Code Insiders.
  --user-data-dir <dir>  Use a non-default VS Code user data directory.
  --extensions-dir <dir> Use a non-default extensions directory.
  --backup-dir <dir>     Where backups go (default ~/.vscode-trimmer/backups).
  -h, --help             Show this help.
`;

function fail(message) {
  console.error(`vsc-trimmer: ${message}`);
  process.exit(1);
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      workspace: { type: 'string', multiple: true, default: [] },
      json: { type: 'boolean', default: false },
      only: { type: 'string' },
      yes: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      insiders: { type: 'boolean', default: false },
      'user-data-dir': { type: 'string' },
      'extensions-dir': { type: 'string' },
      'backup-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
} catch (err) {
  fail(`${err.message}\nRun with --help for usage.`);
}
const { values: opt, positionals } = parsed;
const command = positionals[0] ?? 'analyze';

if (opt.help) {
  console.log(HELP);
  process.exit(0);
}

const paths = resolvePaths({
  insiders: opt.insiders,
  userDataDir: opt['user-data-dir'],
  extensionsDir: opt['extensions-dir'],
  backupDir: opt['backup-dir'],
});
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const style = makeStyle(color);
const progress = (msg) => {
  if (process.stderr.isTTY) process.stderr.write(`\x1b[2K\r${msg}...`);
};
const clearProgress = () => {
  if (process.stderr.isTTY) process.stderr.write('\x1b[2K\r');
};

async function runAnalysis() {
  const result = await analyze(paths, { workspaces: opt.workspace, progress });
  clearProgress();
  return result;
}

if (command === 'analyze') {
  const result = await runAnalysis();
  console.log(opt.json ? toJson(result) : renderReport(result, { color }));
} else if (command === 'apply') {
  if (opt.yes && !opt.only) fail('--yes needs --only so that nothing is applied by accident (for example --only safe).');
  const result = await runAnalysis();
  const suggestions = result.suggestions;
  if (!suggestions.some((s) => s.action)) {
    console.log('Nothing to apply.');
    process.exit(0);
  }

  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  let rl = null;
  const ask = async (q) => {
    rl ??= readline.createInterface({ input: process.stdin, output: process.stdout });
    return (await rl.question(q)).trim();
  };

  let selected;
  try {
    if (opt.only) {
      selected = selectSuggestions(suggestions, opt.only);
    } else {
      if (!interactive) fail('Not running in a terminal, so there is no way to ask. Pass --only <selection>.');
      const seen = new Set();
      suggestions.forEach((s, i) => console.log(renderSuggestion(s, i + 1, style, seen).join('\n') + '\n'));
      const answer = await ask('Apply which? Numbers (1,3-5), "safe" for low-risk only, "all", or Enter for none: ');
      selected = answer ? selectSuggestions(suggestions, answer) : [];
    }
  } catch (err) {
    rl?.close();
    fail(err.message);
  }
  if (!selected.length) {
    rl?.close();
    console.log('Nothing selected; nothing changed.');
    process.exit(0);
  }

  console.log(style.bold(opt['dry-run'] ? '\nDry run - this is what would happen:' : '\nAbout to:'));
  for (const s of selected) {
    console.log(`  - ${describeAction(s.action)}  ${style.dim(s.title)}`);
    if (s.action.type === 'setting') {
      const before = s.action.previous === undefined ? '(not set)' : JSON.stringify(s.action.previous);
      console.log(style.dim(`      ${before} -> ${JSON.stringify(s.action.value)}`));
    }
  }
  const deleting = selected.filter((s) => s.action.type === 'delete');
  if (deleting.length) {
    const bytes = deleting.flatMap((s) => s.action.targets).reduce((n, t) => n + t.sizeBytes, 0);
    console.log(style.yellow(`  Deleting ${fmtBytes(bytes)} cannot be undone.`));
  }

  if (!opt['dry-run'] && !opt.yes) {
    if (!interactive) {
      rl?.close();
      fail('Add --yes to apply without a prompt, or --dry-run to preview.');
    }
    const answer = await ask('Proceed? [y/N] ');
    if (!/^y(es)?$/i.test(answer)) {
      rl?.close();
      console.log('Cancelled; nothing changed.');
      process.exit(0);
    }
  }
  rl?.close();

  let outcome;
  try {
    outcome = await applySuggestions(selected, paths, { dryRun: opt['dry-run'], force: opt.force });
  } catch (err) {
    fail(err.message);
  }
  console.log('');
  for (const r of outcome.results) {
    const mark = { applied: style.green('applied'), planned: style.cyan('would apply'), skipped: style.yellow('skipped'), failed: style.red('FAILED') }[r.status];
    console.log(`  ${mark}  ${r.title}${r.detail ? `\n           ${r.detail}` : ''}`);
  }
  if (outcome.dryRun) {
    if (outcome.newSettings != null) console.log(`\nThe settings above would be written to ${paths.settingsPath}`);
    console.log('Dry run: nothing was written.');
  } else {
    console.log(`\nBackup: ${outcome.backupDir}`);
    console.log('To revert: node bin/vsc-trimmer.js undo');
    if (outcome.results.some((r) => r.status === 'applied' && r.action.type !== 'delete')) {
      console.log('Settings take effect immediately; restart VS Code for extension changes.');
    }
    if (outcome.results.some((r) => r.status === 'failed')) process.exitCode = 1;
  }
} else if (command === 'undo') {
  try {
    const outcome = await undo(paths, { name: positionals[1] ?? null, force: opt.force });
    console.log(`Undo of backup ${outcome.backup}:`);
    for (const r of outcome.results) console.log(`  ${r.status}  ${r.what}${r.detail ? ` - ${r.detail}` : ''}`);
    if (outcome.results.some((r) => r.status === 'failed' || r.status === 'skipped')) process.exitCode = 1;
  } catch (err) {
    fail(err.message);
  }
} else {
  fail(`Unknown command "${command}". Run with --help for usage.`);
}
