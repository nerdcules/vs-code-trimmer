import { spawn } from 'node:child_process';

/** Run a program and capture its output. Never rejects. */
export function run(cmd, args = [], { timeout = 30_000, shell = false } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      child = shell
        ? spawn(cmd, { shell: true, windowsHide: true })
        : spawn(cmd, args, { windowsHide: true });
    } catch (err) {
      resolve({ ok: false, code: null, stdout, stderr: String(err), timedOut });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, code: null, stdout, stderr: stderr + String(err), timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0 && !timedOut, code, stdout, stderr, timedOut });
    });
  });
}

const UNSAFE = /["%&|<>^`$!\r\n]/;

function quote(arg) {
  if (UNSAFE.test(arg)) throw new Error(`Refusing to pass unsafe argument to the shell: ${arg}`);
  return /\s/.test(arg) ? `"${arg}"` : arg;
}

/**
 * Run the VS Code command-line launcher. On Windows it is a .cmd file, which
 * Node can only start through a shell, so arguments are validated and quoted.
 */
export function runCode(cli, args, opts = {}) {
  if (process.platform === 'win32') {
    return run([cli, ...args].map(quote).join(' '), [], { ...opts, shell: true });
  }
  return run(cli, args, opts);
}
