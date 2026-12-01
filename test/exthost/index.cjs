// Runs inside a real VS Code extension host (see run.mjs). VS Code calls
// run(); a rejection makes the process exit non-zero.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vscode = require('vscode');

const log = (m) => fs.appendFileSync(process.env.VSCT_TEST_LOG, m + '\n');

async function step(name, fn) {
  try {
    await fn();
    log(`ok   ${name}`);
  } catch (err) {
    log(`FAIL ${name}\n     ${String(err.stack ?? err).split('\n').slice(0, 4).join('\n     ')}`);
    throw err;
  }
}

exports.run = async function run() {
  const ext = vscode.extensions.getExtension('local.vsc-trimmer');
  assert.ok(ext, 'extension is present');
  const api = await ext.activate();

  await step('commands are registered', async () => {
    const all = await vscode.commands.getCommands(true);
    for (const c of ['openDashboard', 'analyze', 'showAdvisories', 'applySafeTuning', 'revertTuning']) {
      assert.ok(all.includes(`vscTrimmer.${c}`), c);
    }
  });

  let state;
  await step('a sample measures this instance and labels its extension host', async () => {
    const s = await api.takeSample();
    assert.ok(s, 'sample returned');
    assert.equal(s.running, true);
    assert.ok(s.totalBytes > 100 * 1024 * 1024, `total ${s.totalBytes}`);
    assert.ok(s.byKind['extension-host']?.count >= 1, JSON.stringify(s.byKind));
    assert.ok(s.sys.totalBytes > s.sys.freeBytes);
    log(`     sample: ${Math.round(s.totalBytes / 1048576)} MB in ${s.count} processes; kinds: ${Object.keys(s.byKind).join(', ')}`);
  });

  await step('full analysis runs in the worker and yields tuning options', async () => {
    const analysis = await api.runAnalysis();
    assert.ok(analysis, 'analysis returned');
    assert.ok(Array.isArray(analysis.suggestions));
    state = api.getState();
    assert.ok(state.extensions, 'extension summary present');
    assert.ok(state.history.length >= 2, 'sample and analysis both recorded');
    assert.ok(state.tuning.length > 0, 'a fresh profile has settings to tune');
    assert.ok(Array.isArray(state.advisories));
    log(`     analysis: ${analysis.suggestions.length} suggestions, ${state.tuning.length} tuning items, ${state.advisories.length} advisories, status ${state.status}`);
    log(`     profile: ${analysis.paths.userDataDir}`);
  });

  await step('applying a tuning item changes the user setting, and revert restores it', async () => {
    const item = state.tuning.find((t) => t.key === 'search.followSymlinks');
    assert.ok(item, 'search.followSymlinks is offered');
    const read = () => vscode.workspace.getConfiguration().inspect('search.followSymlinks').globalValue;
    assert.equal(read(), undefined);
    assert.equal(await api.applyTuning(item.id), true);
    assert.equal(read(), false);
    const after = api.getState().tuning.find((t) => t.key === 'search.followSymlinks');
    assert.equal(after.state, 'applied');
    assert.equal(await api.revertTuning('search.followSymlinks'), true);
    assert.equal(read(), undefined);
    assert.equal(api.getState().tuning.find((t) => t.key === 'search.followSymlinks').state, 'available');
  });

  await step('the dashboard opens as a webview tab', async () => {
    await vscode.commands.executeCommand('vscTrimmer.openDashboard');
    await new Promise((r) => setTimeout(r, 1500));
    const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs);
    const tab = tabs.find((t) => t.label === 'VS Code Trimmer');
    assert.ok(tab, `tabs: ${tabs.map((t) => t.label).join(', ')}`);
    assert.ok(tab.input instanceof vscode.TabInputWebview);
  });
};
