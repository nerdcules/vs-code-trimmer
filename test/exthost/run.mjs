// Launches VS Code with a throwaway profile, loads this extension from source
// and runs test/exthost/index.cjs inside the extension host.
//
//   node test/exthost/run.mjs [path-to-Code-executable]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function findCode() {
  if (process.argv[2]) return process.argv[2];
  const candidates =
    process.platform === 'win32'
      ? [path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'Code.exe'), 'C:\\Program Files\\Microsoft VS Code\\Code.exe']
      : process.platform === 'darwin'
        ? ['/Applications/Visual Studio Code.app/Contents/MacOS/Electron']
        : ['/usr/share/code/code', '/usr/bin/code'];
  return candidates.find((c) => fs.existsSync(c));
}

const exe = findCode();
if (!exe) {
  console.error('Could not find the VS Code executable; pass its path as the first argument.');
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vsct-exthost-'));
const logFile = path.join(tmp, 'test.log');
fs.writeFileSync(logFile, '');

const env = { ...process.env, VSCT_TEST_LOG: logFile };
// When started from a VS Code terminal these would make the new process
// behave as a Node script or attach to the parent window.
for (const k of Object.keys(env)) if (k === 'ELECTRON_RUN_AS_NODE' || k.startsWith('VSCODE_')) delete env[k];

const child = spawn(
  exe,
  [
    `--extensionDevelopmentPath=${root}`,
    `--extensionTestsPath=${path.join(root, 'test', 'exthost', 'index.cjs')}`,
    `--user-data-dir=${path.join(tmp, 'data')}`,
    `--extensions-dir=${path.join(tmp, 'ext')}`,
    '--disable-workspace-trust',
    '--skip-welcome',
    '--skip-release-notes',
    '--disable-gpu',
    '--new-window',
  ],
  { env, stdio: 'ignore' },
);

const timeout = setTimeout(() => {
  console.error('Timed out after 4 minutes.');
  child.kill();
}, 240_000);

child.on('exit', (code) => {
  clearTimeout(timeout);
  process.stdout.write(fs.readFileSync(logFile, 'utf8'));
  console.log(code === 0 ? 'Extension host tests passed.' : `Extension host tests failed (exit code ${code}).`);
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {
    /* VS Code may still be releasing files */
  }
  process.exit(code === 0 ? 0 : 1);
});
