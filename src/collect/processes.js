import path from 'node:path';
import { run } from '../exec.js';

const WIN_QUERY =
  'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,CommandLine | ConvertTo-Json -Compress';

/** Snapshot of every process on the machine: { pid, ppid, name, rssBytes, cmd }. */
export async function listProcesses() {
  if (process.platform === 'win32') {
    for (const shell of ['pwsh', 'powershell']) {
      const res = await run(shell, ['-NoProfile', '-NonInteractive', '-Command', WIN_QUERY], { timeout: 30_000 });
      if (!res.ok) continue;
      try {
        const rows = JSON.parse(res.stdout);
        return (Array.isArray(rows) ? rows : [rows]).map((r) => ({
          pid: r.ProcessId,
          ppid: r.ParentProcessId,
          name: r.Name ?? '',
          rssBytes: Number(r.WorkingSetSize) || 0,
          cmd: r.CommandLine ?? '',
        }));
      } catch {
        /* try the next shell */
      }
    }
    return null;
  }
  const res = await run('ps', ['-axo', 'pid=,ppid=,rss=,command='], { timeout: 15_000 });
  if (!res.ok) return null;
  return parsePs(res.stdout);
}

export function parsePs(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const cmd = m[4];
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      name: path.basename(cmd.split(' ')[0]),
      rssBytes: Number(m[3]) * 1024,
      cmd,
    });
  }
  return out;
}

export function isCodeProcess(p, { insiders = false, platform = process.platform } = {}) {
  if (platform === 'win32') {
    return p.name.toLowerCase() === (insiders ? 'code - insiders.exe' : 'code.exe');
  }
  if (platform === 'darwin') {
    return p.cmd.includes(insiders ? '/Visual Studio Code - Insiders.app/' : '/Visual Studio Code.app/');
  }
  const exe = p.cmd.split(' ')[0];
  return new RegExp(`/${insiders ? 'code-insiders' : 'code'}$`).test(exe) && !exe.includes('/bin/');
}

function kindFromCommandLine(cmd) {
  const type = /--type=([\w-]+)/.exec(cmd)?.[1];
  if (!type) return 'main';
  if (type === 'renderer') return 'window';
  if (type === 'gpu-process') return 'gpu';
  return 'utility';
}

/**
 * Pick out VS Code's process tree from a machine-wide snapshot and label it.
 *
 * `statusProcs` (from `code --status`) supplies VS Code's own names for its
 * processes; `extensions` lets child processes started from an extension's
 * folder (language servers and the like) be attributed to that extension.
 */
export function buildTree(all, { statusProcs = [], extensions = [], extensionsDir, insiders = false, selfPid = process.pid, anchorPid = null, platform } = {}) {
  const byPid = new Map(all.map((p) => [p.pid, p]));
  const children = new Map();
  for (const p of all) {
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p);
  }
  const descendants = (pid, into = new Set()) => {
    for (const c of children.get(pid) ?? []) {
      if (into.has(c.pid) || c.pid === pid) continue;
      into.add(c.pid);
      descendants(c.pid, into);
    }
    return into;
  };

  // This tool (and anything it spawned) should not count against VS Code.
  const self = selfPid == null ? new Set() : descendants(selfPid);
  if (selfPid != null) self.add(selfPid);

  // With an anchor (a process known to belong to one VS Code instance, such
  // as its extension host) only that instance is measured. Otherwise every
  // running instance is.
  let roots = all.filter((p) => isCodeProcess(p, { insiders, platform }));
  if (anchorPid != null) {
    let cur = byPid.get(anchorPid);
    const seen = new Set();
    while (cur && !seen.has(cur.pid)) {
      seen.add(cur.pid);
      const parent = byPid.get(cur.ppid);
      if (!parent || !isCodeProcess(parent, { insiders, platform })) break;
      cur = parent;
    }
    roots = cur && isCodeProcess(cur, { insiders, platform }) ? [cur] : [];
  }

  const inTree = new Set();
  for (const p of roots) {
    inTree.add(p.pid);
    for (const d of descendants(p.pid)) inTree.add(d);
  }
  for (const pid of self) inTree.delete(pid);

  const statusByPid = new Map(statusProcs.map((s) => [s.pid, s]));
  const norm = (s) => s.replace(/\\/g, '/').toLowerCase();
  const extRoot = extensionsDir ? norm(extensionsDir).replace(/\/$/, '') + '/' : null;
  const folderToId = new Map(extensions.map((e) => [e.folder.toLowerCase(), e.id]));

  const procs = [];
  for (const pid of inTree) {
    const p = byPid.get(pid);
    const st = statusByPid.get(pid);
    const isCode = isCodeProcess(p, { insiders, platform });
    // VS Code's own label wins. Its executable also runs as plain Node for
    // extension helpers (language servers); `code --status` lists those as
    // ordinary children, so only fall back to the command line without it.
    const kind = st ? st.kind : isCode ? kindFromCommandLine(p.cmd) : 'child';

    let extensionId = null;
    if (extRoot) {
      const cmd = norm(p.cmd);
      const at = cmd.indexOf(extRoot);
      if (at >= 0) {
        const folder = cmd.slice(at + extRoot.length).split(/[/"' ]/)[0];
        extensionId = folderToId.get(folder) ?? folder.replace(/-\d+\.\d+\.\d+.*$/, '');
      }
    }
    procs.push({
      pid,
      ppid: p.ppid,
      name: st?.name && isCode ? st.name : p.name,
      kind,
      isCode,
      rssBytes: p.rssBytes,
      cmd: p.cmd,
      extensionId,
    });
  }

  // Non-VS Code processes inherit context from the nearest labelled ancestor.
  const procByPid = new Map(procs.map((p) => [p.pid, p]));
  for (const p of procs) {
    if (p.kind !== 'child') continue;
    let cur = procByPid.get(p.ppid);
    const seen = new Set([p.pid]);
    while (cur && !seen.has(cur.pid)) {
      seen.add(cur.pid);
      if (!p.extensionId && cur.extensionId) p.extensionId = cur.extensionId;
      if (cur.kind !== 'child') {
        p.kind = { 'pty-host': 'terminal', 'extension-host': 'extension-child', 'agent-host': 'agent-child' }[cur.kind] ?? 'child';
        break;
      }
      cur = procByPid.get(cur.ppid);
    }
    if (p.extensionId) p.kind = 'extension-child';
  }

  const byKind = {};
  const byExtension = {};
  let totalBytes = 0;
  for (const p of procs) {
    totalBytes += p.rssBytes;
    (byKind[p.kind] ??= { count: 0, bytes: 0 }).count++;
    byKind[p.kind].bytes += p.rssBytes;
    if (p.extensionId && p.kind === 'extension-child') {
      (byExtension[p.extensionId] ??= { count: 0, bytes: 0 }).count++;
      byExtension[p.extensionId].bytes += p.rssBytes;
    }
  }
  procs.sort((a, b) => b.rssBytes - a.rssBytes);
  return { running: procs.some((p) => p.isCode), totalBytes, count: procs.length, byKind, byExtension, procs };
}

/**
 * `excludePids` is for a helper that itself runs on VS Code's executable (as
 * plain Node) and must not mistake itself for a running VS Code.
 */
export async function isCodeRunning(paths, { excludePids = [] } = {}) {
  const all = await listProcesses();
  if (!all) return null; // unknown
  return all.some((p) => !excludePids.includes(p.pid) && isCodeProcess(p, { insiders: paths.insiders }));
}
