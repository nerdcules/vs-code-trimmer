import { readText } from '../fsutil.js';
import { parseJsonc } from '../jsonc.js';

export function collectSettings(paths) {
  const text = readText(paths.settingsPath);
  if (text == null) return { path: paths.settingsPath, exists: false, text: '', value: {}, error: null };
  try {
    const { value } = parseJsonc(text);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { path: paths.settingsPath, exists: true, text, value: {}, error: 'settings.json is not a JSON object' };
    }
    return { path: paths.settingsPath, exists: true, text, value, error: null };
  } catch (err) {
    return { path: paths.settingsPath, exists: true, text, value: {}, error: err.message };
  }
}
