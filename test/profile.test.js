// End-to-end tests against a throwaway profile built in the temp directory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { analyze } from '../src/analyze.js';
import { applySuggestions, selectSuggestions } from '../src/apply.js';
import { parseJsonc } from '../src/jsonc.js';
import { resolvePaths } from '../src/paths.js';
import { renderReport, toJson } from '../src/report.js';
import { listBackups, undo } from '../src/undo.js';

const SETTINGS = `{
    // my settings
    "editor.fontSize": 13,
    "git.autofetch": true,
    "terminal.integrated.scrollback": 50000, // lots
    "search.followSymlinks": false
}
`;

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
}

function makeProfile() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vsct-test-'));
  const userData = path.join(root, 'data');
  const extDir = path.join(root, 'extensions');
  const old = Date.now() - 90 * 24 * 3600 * 1000;

  write(path.join(userData, 'User', 'settings.json'), SETTINGS);

  const ext = (id, version, pkg) => {
    const [publisher, name] = id.split('.');
    write(path.join(extDir, `${id}-${version}`, 'package.json'), { publisher, name, version, ...pkg });
    return { identifier: { id }, version, relativeLocation: `${id}-${version}`, metadata: { installedTimestamp: old } };
  };
  write(path.join(extDir, 'extensions.json'), [
    ext('acme.eager', '1.0.0', { main: './out/main.js', activationEvents: ['*'] }),
    ext('acme.used', '2.0.0', { main: './out/main.js', activationEvents: ['onLanguage:python'] }),
    ext('acme.unused', '3.0.0', { main: './out/main.js', activationEvents: ['onCommand:x'] }),
    ext('acme.base', '1.1.0', { main: './out/main.js' }),
    ext('acme.needs-base', '1.0.0', { main: './out/main.js', extensionDependencies: ['acme.base'] }),
    ext('acme.theme', '1.0.0', { contributes: { themes: [] } }),
    ext('CoenraadS.bracket-pair-colorizer', '1.0.62', { main: './out/main.js', activationEvents: ['onStartupFinished'] }),
  ]);
  // An old version left behind by an update.
  write(path.join(extDir, 'acme.used-1.9.0', 'big.bin'), 'x'.repeat(11 * 1024 * 1024));
  write(path.join(extDir, '.obsolete'), { 'acme.used-1.9.0': true });

  for (const session of ['20260101T000001', '20260102T000001', '20260103T000001']) {
    write(
      path.join(userData, 'logs', session, 'window1', 'exthost', 'exthost.log'),
      [
        "2026-01-01 00:00:01.000 [info] ExtensionService#_doActivateExtension acme.eager, startup: true, activationEvent: '*'",
        "2026-01-01 00:00:02.000 [info] ExtensionService#_doActivateExtension acme.used, startup: false, activationEvent: 'onLanguage:python'",
        "2026-01-01 00:00:03.000 [info] ExtensionService#_doActivateExtension acme.needs-base, startup: false, activationEvent: 'onCommand:y'",
        "2026-01-01 00:00:03.000 [info] ExtensionService#_doActivateExtension CoenraadS.bracket-pair-colorizer, startup: true, activationEvent: 'onStartupFinished'",
      ].join('\n'),
    );
  }

  // A real workspace with a heavy node_modules, and state for one that is gone.
  const project = path.join(root, 'project');
  for (let i = 0; i < 250; i++) write(path.join(project, 'node_modules', `pkg${i}`, 'index.js'), '');
  write(path.join(project, 'bin', 'cli.js'), '');
  const ws = path.join(userData, 'User', 'workspaceStorage');
  write(path.join(ws, 'aaa', 'workspace.json'), { folder: pathToFileURL(project).href });
  write(path.join(ws, 'bbb', 'workspace.json'), { folder: pathToFileURL(path.join(root, 'deleted-project')).href });
  write(path.join(ws, 'bbb', 'state.bin'), 'x'.repeat(11 * 1024 * 1024));
  write(path.join(ws, 'ccc', 'workspace.json'), { folder: 'vscode-remote://ssh-remote+box/home/me/app' });

  const paths = resolvePaths({ userDataDir: userData, extensionsDir: extDir, backupDir: path.join(root, 'backups') });
  return { root, paths, project };
}

const cliCalls = [];
const deps = (running) => ({
  isRunning: async () => running,
  runCode: async (cli, args) => {
    cliCalls.push(args);
    return { ok: true, stdout: '', stderr: '' };
  },
});

test('analyze -> apply -> undo on a fixture profile', async (t) => {
  const { root, paths } = makeProfile();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = await analyze(paths);
  const byId = Object.fromEntries(result.suggestions.map((s) => [s.id, s]));

  await t.test('settings rules fire only where the value differs', () => {
    assert.ok(byId['set:git.autofetch']);
    assert.equal(byId['set:terminal.integrated.scrollback'].action.value, 1000);
    assert.equal(byId['set:search.followSymlinks'], undefined, 'already set to the lean value');
    assert.ok(byId['set:editor.minimap.enabled'], 'default differs from the lean value');
  });

  await t.test('heavy folders in recent workspaces produce exclude suggestions', () => {
    const watcher = byId['set:files.watcherExclude'];
    assert.deepEqual(watcher.action.value, { '**/node_modules/**': true });
    assert.equal(watcher.risk, 'low');
    assert.equal(byId['set:search.exclude'], undefined, 'node_modules is excluded from search by default');
  });

  await t.test('extension rules', () => {
    assert.match(byId['ext:acme.eager'].evidence[0], /Activated at startup in 3 of the last 3/);
    assert.equal(byId['ext:acme.eager'].impact.level, 'medium');
    assert.match(byId['ext:acme.unused'].evidence[0], /Never activated/);
    assert.deepEqual(byId['ext:acme.unused'].action, { type: 'uninstall', id: 'acme.unused', version: '3.0.0' });
    assert.equal(byId['ext:acme.used'], undefined);
    assert.equal(byId['ext:acme.theme'], undefined, 'declarative extensions cost nothing at runtime');
    assert.match(byId['ext:coenraads.bracket-pair-colorizer'].evidence[0], /Built in/);
    // Never activated, but something depends on it: reported without an action.
    assert.equal(byId['ext:acme.base'].action, null);
  });

  await t.test('storage rules ignore remote and existing workspaces', () => {
    assert.equal(byId['del:stale-workspace-storage'].action.targets.length, 1);
    assert.ok(byId['del:stale-workspace-storage'].action.targets[0].path.endsWith('bbb'));
    assert.equal(byId['del:obsolete-extensions'].action.targets.length, 1);
  });

  await t.test('report and JSON render', () => {
    const text = renderReport(result);
    assert.match(text, /Suggestions \(\d+\)/);
    assert.ok(!text.includes('\x1b['), 'no colour codes unless asked');
    assert.equal(JSON.parse(toJson(result)).suggestions.length, result.suggestions.length);
  });

  await t.test('selection syntax', () => {
    const s = result.suggestions;
    assert.deepEqual(selectSuggestions(s, 'none'), []);
    assert.ok(selectSuggestions(s, 'safe').every((x) => x.risk === 'low'));
    assert.ok(selectSuggestions(s, 'safe').length >= 1);
    assert.ok(selectSuggestions(s, 'set:*').every((x) => x.action.type === 'setting'));
    assert.deepEqual(selectSuggestions(s, '1-2').map((x) => x.id), [s[0].id, s[1].id]);
    assert.throws(() => selectSuggestions(s, '999'), /no suggestion number/);
    assert.throws(() => selectSuggestions(s, 'ext:nope.nope'), /No actionable suggestion/);
    assert.throws(() => selectSuggestions(s, String(s.indexOf(byId['ext:acme.base']) + 1)), /no automatic action/);
  });

  const pick = selectSuggestions(result.suggestions, 'set:*,ext:acme.unused,del:*');

  await t.test('dry run writes nothing', async () => {
    const out = await applySuggestions(pick, paths, { dryRun: true, deps: deps(false) });
    assert.ok(out.results.every((r) => r.status === 'planned'));
    assert.equal(parseJsonc(out.newSettings).value['git.autofetch'], false);
    assert.equal(fs.readFileSync(paths.settingsPath, 'utf8'), SETTINGS);
    assert.equal(fs.existsSync(paths.backupRoot), false);
    assert.equal(cliCalls.length, 0);
  });

  await t.test('apply while VS Code is running skips deletions but does the rest', async () => {
    const out = await applySuggestions(pick, paths, { deps: deps(true) });
    const status = Object.fromEntries(out.results.map((r) => [r.id, r.status]));
    assert.equal(status['set:git.autofetch'], 'applied');
    assert.equal(status['ext:acme.unused'], 'applied');
    assert.equal(status['del:stale-workspace-storage'], 'skipped');
    assert.equal(status['del:obsolete-extensions'], 'skipped');
    assert.ok(fs.existsSync(path.join(paths.workspaceStorageDir, 'bbb')));

    const text = fs.readFileSync(paths.settingsPath, 'utf8');
    const value = parseJsonc(text).value;
    assert.equal(value['git.autofetch'], false);
    assert.equal(value['terminal.integrated.scrollback'], 1000);
    assert.equal(value['editor.fontSize'], 13);
    assert.deepEqual(value['files.watcherExclude'], { '**/node_modules/**': true });
    assert.ok(text.includes('// my settings') && text.includes('// lots'), 'comments survive');

    assert.deepEqual(cliCalls.at(-1).slice(-2), ['--uninstall-extension', 'acme.unused']);
    assert.ok(cliCalls.at(-1).includes('--extensions-dir'), 'the CLI is pointed at the custom profile');
    assert.equal(fs.readFileSync(path.join(out.backupDir, 'settings.json'), 'utf8'), SETTINGS);
  });

  await t.test('undo refuses to clobber later edits unless forced', async () => {
    const edited = fs.readFileSync(paths.settingsPath, 'utf8') + '\n';
    fs.writeFileSync(paths.settingsPath, edited);
    const out = await undo(paths, { deps: deps(true) });
    assert.equal(out.results.find((r) => r.what === 'settings.json').status, 'skipped');
    assert.equal(fs.readFileSync(paths.settingsPath, 'utf8'), edited);
    assert.equal(listBackups(paths)[0].manifest.undoneAt, null);
  });

  await t.test('undo restores settings byte for byte and reinstalls the extension', async () => {
    const out = await undo(paths, { force: true, deps: deps(true) });
    assert.equal(fs.readFileSync(paths.settingsPath, 'utf8'), SETTINGS);
    assert.deepEqual(cliCalls.at(-1).slice(-2), ['--install-extension', 'acme.unused@3.0.0']);
    assert.equal(out.results.find((r) => r.what === 'acme.unused').status, 'reinstalled');
    assert.ok(listBackups(paths)[0].manifest.undoneAt);
    await assert.rejects(undo(paths, { deps: deps(true) }), /Nothing to undo/);
  });

  await t.test('with VS Code closed, deletions go ahead and stay inside the profile', async () => {
    const del = selectSuggestions(result.suggestions, 'del:*');
    const out = await applySuggestions(del, paths, { deps: deps(false) });
    assert.ok(out.results.every((r) => r.status === 'applied'));
    assert.equal(fs.existsSync(path.join(paths.workspaceStorageDir, 'bbb')), false);
    assert.equal(fs.existsSync(path.join(paths.extensionsDir, 'acme.used-1.9.0')), false);
    assert.ok(fs.existsSync(path.join(paths.workspaceStorageDir, 'aaa')));
    assert.ok(fs.existsSync(path.join(paths.extensionsDir, 'acme.used-2.0.0')));

    const outside = [{ id: 'del:x', title: 'x', risk: 'removes', action: { type: 'delete', targets: [{ path: os.homedir(), sizeBytes: 0 }] } }];
    await assert.rejects(applySuggestions(outside, paths, { deps: deps(false) }), /outside the VS Code profile/);
    const profileItself = [{ id: 'del:y', title: 'y', risk: 'removes', action: { type: 'delete', targets: [{ path: paths.userDataDir, sizeBytes: 0 }] } }];
    await assert.rejects(applySuggestions(profileItself, paths, { deps: deps(false) }), /outside the VS Code profile/);
  });
});

test('a settings file that cannot be parsed is reported, never rewritten', async (t) => {
  const { root, paths } = makeProfile();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(paths.settingsPath, '{ "a": }');
  const result = await analyze(paths);
  assert.ok(result.settings.error);
  assert.ok(result.suggestions.every((s) => s.action?.type !== 'setting'));
  assert.match(renderReport(result), /could not be parsed/);
});
