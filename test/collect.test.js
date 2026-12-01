import assert from 'node:assert/strict';
import test from 'node:test';
import { parseExthostLog } from '../src/collect/logs.js';
import { buildTree, parsePs } from '../src/collect/processes.js';
import { kindOf, parseStatus } from '../src/collect/status.js';

const STATUS = [
  '',
  'Version:          Code 1.148.0 (661626d, 2026-11-24T11:26:34+01:00)',
  'OS Version:       Windows_NT arm64 10.0.26300',
  'Memory (System):  15.61GB (2.50GB free)',
  'GPU Status:       2d_canvas:                              enabled',
  '',
  'CPU %\tMem MB\t   PID\tProcess',
  '    0\t   154\t 11616\tcode',
  '    0\t    93\t 17296\tshared-process',
  '    1\t   213\t 19940\t   gpu-process',
  '    0\t   381\t 20664\twindow [1] (readme.md - proj - Visual Studio Code)',
  '    0\t   141\t 23832\t   window',
  '    3\t   350\t 38152\textension-host [1]',
  '    0\t   375\t 16140\t     electron-nodejs (bundle.js)',
  '    0\t    55\t 26344\tpty-host',
  '    0\t   116\t 24020\t     C:\\Program Files\\PowerShell\\pwsh.exe -noexit',
  '    0\t    88\t 37112\tfile-watcher [1]',
  '',
  'Workspace Stats: ',
  '|  Window (readme.md - proj - Visual Studio Code)',
  '|    Folder (proj): 12 files',
].join('\r\n');

test('parseStatus reads the header and the process table, and stops at workspace stats', () => {
  const s = parseStatus(STATUS);
  assert.equal(s.version, 'Code 1.148.0 (661626d, 2026-11-24T11:26:34+01:00)');
  assert.equal(s.memoryTotalGB, 15.61);
  assert.equal(s.memoryFreeGB, 2.5);
  assert.equal(s.processes.length, 10);
  assert.deepEqual(
    s.processes.map((p) => p.kind),
    ['main', 'shared-process', 'gpu', 'window', 'window', 'extension-host', 'child', 'pty-host', 'child', 'file-watcher'],
  );
  assert.deepEqual(s.processes[5], { cpu: 3, memMB: 350, pid: 38152, indent: 0, name: 'extension-host [1]', kind: 'extension-host' });
});

test('kindOf does not mistake a child command line for a VS Code process', () => {
  assert.equal(kindOf('code'), 'main');
  assert.equal(kindOf('code-insiders'), 'main');
  assert.equal(kindOf('codegraph-server --stdio'), 'child');
  assert.equal(kindOf('utility-network-service'), 'utility');
});

test('parseExthostLog extracts activations', () => {
  const log = [
    '2026-11-25 13:33:16.383 [info] Extension host with pid 12988 started',
    "2026-11-25 13:33:16.506 [info] ExtensionService#_doActivateExtension Anthropic.claude-code, startup: false, activationEvent: 'onWebviewPanel:claudeVSCodePanel'",
    "2026-11-25 13:33:17.594 [info] ExtensionService#_doActivateExtension ms-vscode.test-adapter-converter, startup: true, activationEvent: '*', root cause: hbenl.vscode-test-explorer",
  ].join('\n');
  assert.deepEqual(parseExthostLog(log), [
    { id: 'anthropic.claude-code', startup: false, event: 'onWebviewPanel:claudeVSCodePanel', rootCause: null },
    { id: 'ms-vscode.test-adapter-converter', startup: true, event: '*', rootCause: 'hbenl.vscode-test-explorer' },
  ]);
});

test('parsePs converts RSS from KB', () => {
  const [p] = parsePs('  412     1  20480 /usr/share/code/code --type=renderer\n');
  assert.deepEqual(p, { pid: 412, ppid: 1, name: 'code', rssBytes: 20480 * 1024, cmd: '/usr/share/code/code --type=renderer' });
});

test('buildTree labels processes, attributes extension children and excludes this tool', () => {
  const MB = 1024 * 1024;
  const ext = 'C:\\Users\\me\\.vscode\\extensions';
  const all = [
    { pid: 1, ppid: 0, name: 'explorer.exe', rssBytes: 50 * MB, cmd: 'explorer.exe' },
    { pid: 10, ppid: 1, name: 'Code.exe', rssBytes: 100 * MB, cmd: '"C:\\VS\\Code.exe"' },
    { pid: 11, ppid: 10, name: 'Code.exe', rssBytes: 300 * MB, cmd: '"C:\\VS\\Code.exe" --type=renderer' },
    { pid: 12, ppid: 10, name: 'Code.exe', rssBytes: 200 * MB, cmd: '"C:\\VS\\Code.exe" --type=utility --utility-sub-type=node.mojom.NodeService' },
    // Language server run with VS Code's own executable acting as Node.
    { pid: 13, ppid: 12, name: 'Code.exe', rssBytes: 400 * MB, cmd: `"C:\\VS\\Code.exe" ${ext}\\acme.lang-1.2.3\\dist\\server.js --stdio` },
    { pid: 14, ppid: 13, name: 'helper.exe', rssBytes: 20 * MB, cmd: 'helper.exe --pipe' },
    { pid: 15, ppid: 12, name: 'dotnet.exe', rssBytes: 30 * MB, cmd: 'dotnet.exe build-server' },
    { pid: 20, ppid: 10, name: 'Code.exe', rssBytes: 40 * MB, cmd: '"C:\\VS\\Code.exe" --type=utility' },
    { pid: 21, ppid: 20, name: 'pwsh.exe', rssBytes: 60 * MB, cmd: 'pwsh.exe -noexit' },
    // This tool, started from that terminal, and something it spawned.
    { pid: 22, ppid: 21, name: 'node.exe', rssBytes: 70 * MB, cmd: 'node bin/vsc-trimmer.js' },
    { pid: 23, ppid: 22, name: 'pwsh.exe', rssBytes: 80 * MB, cmd: 'pwsh -Command Get-CimInstance' },
    { pid: 99, ppid: 1, name: 'chrome.exe', rssBytes: 900 * MB, cmd: 'chrome.exe' },
  ];
  const statusProcs = [
    { pid: 10, name: 'code', kind: 'main' },
    { pid: 11, name: 'window [1] (x)', kind: 'window' },
    { pid: 12, name: 'extension-host [1]', kind: 'extension-host' },
    { pid: 13, name: 'electron-nodejs (server.js)', kind: 'child' },
    { pid: 20, name: 'pty-host', kind: 'pty-host' },
  ];
  const tree = buildTree(all, {
    statusProcs,
    extensions: [{ id: 'acme.lang', folder: 'acme.lang-1.2.3' }],
    extensionsDir: ext,
    selfPid: 22,
    platform: 'win32',
  });

  assert.equal(tree.running, true);
  assert.deepEqual(tree.procs.map((p) => p.pid).sort((a, b) => a - b), [10, 11, 12, 13, 14, 15, 20, 21]);
  assert.equal(tree.totalBytes, (100 + 300 + 200 + 400 + 20 + 30 + 40 + 60) * MB);
  const kind = Object.fromEntries(tree.procs.map((p) => [p.pid, p.kind]));
  assert.deepEqual(kind, {
    10: 'main',
    11: 'window',
    12: 'extension-host',
    13: 'extension-child',
    14: 'extension-child',
    15: 'extension-child',
    20: 'pty-host',
    21: 'terminal',
  });
  // The server and its helper belong to acme.lang; dotnet cannot be attributed.
  assert.deepEqual(tree.byExtension, { 'acme.lang': { count: 2, bytes: 420 * MB } });
});

test('buildTree reports not running when there is no VS Code process', () => {
  const tree = buildTree([{ pid: 1, ppid: 0, name: 'explorer.exe', rssBytes: 1, cmd: 'explorer.exe' }], { platform: 'win32' });
  assert.equal(tree.running, false);
  assert.equal(tree.count, 0);
});
