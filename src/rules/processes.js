import { fmtBytes } from '../fsutil.js';

const MB = 1024 * 1024;

/** Observations about the running process tree. Nothing here is applied. */
export function processFindings({ tree, status }) {
  const out = [];
  if (!tree?.running) return out;
  const k = tree.byKind;
  const bytes = (kind) => k[kind]?.bytes ?? 0;
  const count = (kind) => k[kind]?.count ?? 0;

  const topWindows = status?.available ? status.processes.filter((p) => /^window \[\d+\]/.test(p.name)).length : null;
  if (topWindows != null && topWindows >= 2) {
    const hosts = count('extension-host');
    const perHost = hosts ? ` Extension hosts alone average ${fmtBytes(bytes('extension-host') / hosts)} each.` : '';
    out.push(
      `${topWindows} windows are open. Each has its own renderer, extension host and file watcher, so every extension is loaded ${topWindows} times.${perHost} Closing a window you are not using is the single quickest saving.`,
    );
  }
  if (count('extension-host') && bytes('extension-host') / count('extension-host') >= 600 * MB) {
    out.push(
      `Extension host memory is high (${fmtBytes(bytes('extension-host'))} across ${count('extension-host')}). Run "Developer: Show Running Extensions" in VS Code to see which extensions are responsible; that breakdown is not visible from outside.`,
    );
  }
  if (bytes('file-watcher') >= 200 * MB) {
    out.push(
      `The file watcher is using ${fmtBytes(bytes('file-watcher'))}, which usually means large folders are being watched. See the files.watcherExclude suggestion, or open a narrower folder.`,
    );
  }
  if (bytes('gpu') >= 500 * MB) {
    out.push(`The GPU process is using ${fmtBytes(bytes('gpu'))}. Fewer visible editors, terminals and webviews bring this down.`);
  }
  if (count('terminal') >= 8) {
    out.push(`${count('terminal')} processes are running under integrated terminals (${fmtBytes(bytes('terminal'))}). Close terminals you no longer need.`);
  }
  if (bytes('extension-child') >= 300 * MB) {
    out.push(
      `Processes started by extensions (language servers, helpers) account for ${fmtBytes(bytes('extension-child'))}. The per-extension breakdown is listed above.`,
    );
  }
  if (status?.available && status.memoryTotalGB && status.memoryFreeGB / status.memoryTotalGB < 0.15) {
    out.push(
      `The system has only ${status.memoryFreeGB} GB of ${status.memoryTotalGB} GB free, so VS Code's ${fmtBytes(tree.totalBytes)} is competing for memory.`,
    );
  }
  return out;
}
