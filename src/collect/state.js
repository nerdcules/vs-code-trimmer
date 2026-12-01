import { exists } from '../fsutil.js';

/**
 * Read which extensions the user has already disabled. VS Code keeps this in a
 * SQLite database; it is opened read-only and never written by this tool.
 */
export async function collectState(paths) {
  if (!exists(paths.stateDbPath)) return { available: false, disabled: [] };
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(paths.stateDbPath, { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM ItemTable WHERE key = 'extensionsIdentifiers/disabled'").get();
      const list = row?.value ? JSON.parse(String(row.value)) : [];
      return { available: true, disabled: list.map((e) => String(e.id).toLowerCase()) };
    } finally {
      db.close();
    }
  } catch (err) {
    return { available: false, disabled: [], error: String(err.message ?? err) };
  }
}
