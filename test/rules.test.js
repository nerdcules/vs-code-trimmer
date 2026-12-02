import assert from 'node:assert/strict';
import test from 'node:test';
import { extensionRules } from '../src/rules/extensions.js';
import { processFindings } from '../src/rules/processes.js';
import { settingsRules } from '../src/rules/settings.js';

const MB = 1024 * 1024;
const rules = (value, tree = null) => Object.fromEntries(settingsRules({ settings: { value }, tree }).map((s) => [s.id, s]));

test('built-in AI: offered with measured agent memory, not offered once off', () => {
  const tree = { running: true, byKind: { 'agent-host': { count: 1, bytes: 169 * MB }, 'agent-child': { count: 1, bytes: 108 * MB } } };
  const s = rules({}, tree)['set:chat.disableAIFeatures'];
  assert.equal(s.action.value, true);
  assert.equal(s.impact.level, 'medium');
  assert.equal(s.risk, 'behaviour', 'never part of the low-risk batch');
  assert.match(s.evidence[1], /277 MB across 2 processes/);

  assert.equal(rules({})['set:chat.disableAIFeatures'].impact.level, 'low', 'no measurement, no claim');
  assert.equal(rules({ 'chat.disableAIFeatures': true }, tree)['set:chat.disableAIFeatures'], undefined);
});

test('YAML limit: only when raised above the default', () => {
  assert.equal(rules({ 'yaml.maxItemsComputed': 1_000_000 })['set:yaml.maxItemsComputed'].action.value, 5000);
  assert.equal(rules({ 'yaml.maxItemsComputed': 2000 })['set:yaml.maxItemsComputed'], undefined);
  assert.equal(rules({})['set:yaml.maxItemsComputed'], undefined);
});

test('Git parent folders: only when set to always', () => {
  assert.equal(rules({ 'git.openRepositoryInParentFolders': 'always' })['set:git.openRepositoryInParentFolders'].action.value, 'prompt');
  assert.equal(rules({ 'git.openRepositoryInParentFolders': 'never' })['set:git.openRepositoryInParentFolders'], undefined);
  assert.equal(rules({})['set:git.openRepositoryInParentFolders'], undefined);
});

test('Markdown preview associations are removed and the others kept', () => {
  const assoc = { '*.md': 'vscode.markdown.preview.editor', '*.copilotmd': 'vscode.markdown.preview.editor', '*.hex': 'hexEditor.hexedit' };
  const s = rules({ 'workbench.editorAssociations': assoc })['set:workbench.editorAssociations'];
  assert.deepEqual(s.action.value, { '*.hex': 'hexEditor.hexedit' });
  assert.equal(s.action.replace, true);
  assert.match(s.evidence[0], /\*\.md, \*\.copilotmd/);
  assert.equal(rules({ 'workbench.editorAssociations': { '*.hex': 'hexEditor.hexedit' } })['set:workbench.editorAssociations'], undefined);
});

test('developer shell as default terminal is flagged; ordinary shells are not', () => {
  const key = 'terminal.integrated.defaultProfile.windows';
  const tree = { running: true, byKind: { terminal: { count: 4, bytes: 264 * MB } } };
  const s = rules({ [key]: 'Developer PowerShell for Visual Studio ARM64' }, tree)[`set:${key}`];
  assert.equal(s.action.value, 'PowerShell');
  assert.match(s.evidence[1], /264 MB across 4 processes/);
  assert.ok(rules({ [key]: 'Developer Command Prompt for VS 2022' })[`set:${key}`]);
  assert.equal(rules({ [key]: 'Git Bash' })[`set:${key}`], undefined);
  assert.equal(rules({})[`set:${key}`], undefined);
});

test('TypeScript Nightly is redundant only while the native preview is switched on', () => {
  const ext = (id) => ({ id, version: '1.0.0', displayName: id, hasCode: true, eager: false, dependsOn: [], isPack: false, sizeBytes: 0, installedAt: null });
  const run = (ids, settings) =>
    extensionRules({ extensions: { installed: ids.map(ext) }, logs: { sessionsWithLogs: 0, activations: {} }, settings }).map((s) => s.id);
  const both = ['ms-vscode.vscode-typescript-next', 'typescriptteam.native-preview'];
  assert.deepEqual(run(both, { 'js/ts.experimental.useTsgo': true }), ['ext:ms-vscode.vscode-typescript-next']);
  assert.deepEqual(run(both, {}), []);
  assert.deepEqual(run(['ms-vscode.vscode-typescript-next'], { 'js/ts.experimental.useTsgo': true }), []);
});

test('a second window is called out with the cost per extension host', () => {
  const tree = { running: true, totalBytes: 4000 * MB, byKind: { 'extension-host': { count: 2, bytes: 624 * MB } } };
  const status = (n) => ({ available: true, processes: Array.from({ length: n }, (_, i) => ({ name: `window [${i + 1}] (x)` })) });
  assert.match(processFindings({ tree, status: status(2) })[0], /^2 windows are open.*average 312 MB each/);
  assert.deepEqual(processFindings({ tree, status: status(1) }), []);
});
