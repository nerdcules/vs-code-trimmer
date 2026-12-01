import { runCode } from '../exec.js';

/** Classify a process name as printed by `code --status`. */
export function kindOf(name) {
  if (/^window\b/.test(name)) return 'window';
  if (/^extension-host\b/.test(name)) return 'extension-host';
  if (/^file-watcher\b/.test(name)) return 'file-watcher';
  if (/^pty-host\b/.test(name)) return 'pty-host';
  if (/^gpu-process\b/.test(name)) return 'gpu';
  if (/^shared-process\b/.test(name)) return 'shared-process';
  if (/^agent-host\b/.test(name)) return 'agent-host';
  if (/^(utility-|crashpad-handler)/.test(name)) return 'utility';
  if (/^code(-insiders)?$/.test(name)) return 'main';
  return 'child';
}

export function parseStatus(text) {
  const out = { version: null, os: null, memoryTotalGB: null, memoryFreeGB: null, processes: [] };
  let inTable = false;
  for (const line of text.split(/\r?\n/)) {
    if (!inTable) {
      let m;
      if ((m = /^Version:\s+(.*)$/.exec(line))) out.version = m[1].trim();
      else if ((m = /^OS Version:\s+(.*)$/.exec(line))) out.os = m[1].trim();
      else if ((m = /^Memory \(System\):\s+([\d.]+)GB \(([\d.]+)GB free\)/.exec(line))) {
        out.memoryTotalGB = Number(m[1]);
        out.memoryFreeGB = Number(m[2]);
      } else if (/^CPU %\s+Mem MB\s+PID\s+Process/.test(line)) inTable = true;
      continue;
    }
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\t(\s*)(.*)$/.exec(line);
    if (!m) {
      if (line.trim() === '') continue;
      break; // "Workspace Stats" and anything after the table
    }
    const name = m[5].trim();
    out.processes.push({
      cpu: Number(m[1]),
      memMB: Number(m[2]),
      pid: Number(m[3]),
      indent: m[4].length,
      name,
      kind: kindOf(name),
    });
  }
  return out;
}

export async function collectStatus(paths) {
  // Workspace stats at the end of the output can be slow on large folders; the
  // process table comes first, so a timeout still leaves usable output.
  const res = await runCode(paths.cli, ['--status'], { timeout: 25_000 });
  if (!res.stdout.includes('Mem MB')) {
    return { available: false, error: (res.stderr || 'no output from `code --status`').trim().split('\n')[0] };
  }
  return { available: true, ...parseStatus(res.stdout) };
}
