import fs from 'node:fs';
import path from 'node:path';
import { listDirs, readText } from '../fsutil.js';

const ACTIVATE =
  /ExtensionService#_doActivateExtension (\S+), startup: (true|false), activationEvent: '([^']*)'(?:, root cause: (\S+))?/;

/** Extract activations from the text of one exthost.log. */
export function parseExthostLog(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = ACTIVATE.exec(line);
    if (m) out.push({ id: m[1].toLowerCase(), startup: m[2] === 'true', event: m[3], rootCause: m[4]?.toLowerCase() ?? null });
  }
  return out;
}

/**
 * Read the extension host logs VS Code retains (about the last ten sessions)
 * and summarise which extensions activated, and how.
 */
export function collectLogs(paths) {
  const sessions = listDirs(paths.logsDir).sort();
  const byId = {};
  let sessionsWithLogs = 0;
  let oldest = null;

  for (const session of sessions) {
    const sessionDir = path.join(paths.logsDir, session);
    let sawLog = false;
    for (const win of listDirs(sessionDir).filter((d) => /^window\d+$/.test(d))) {
      const text = readText(path.join(sessionDir, win, 'exthost', 'exthost.log'));
      if (text == null) continue;
      sawLog = true;
      for (const a of parseExthostLog(text)) {
        const rec = (byId[a.id] ??= { sessions: new Set(), startupSessions: new Set(), events: new Set() });
        rec.sessions.add(session);
        if (a.startup) rec.startupSessions.add(session);
        rec.events.add(a.event);
      }
    }
    if (sawLog) {
      sessionsWithLogs++;
      if (!oldest) {
        try {
          oldest = fs.statSync(sessionDir).birthtimeMs;
        } catch {
          /* ignore */
        }
      }
    }
  }

  const activations = {};
  for (const [id, rec] of Object.entries(byId)) {
    activations[id] = {
      sessions: rec.sessions.size,
      startupSessions: rec.startupSessions.size,
      events: [...rec.events],
    };
  }
  return { sessionsWithLogs, oldestSessionMs: oldest, activations };
}
