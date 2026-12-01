import os from 'node:os';
import path from 'node:path';

/** Resolve every location the tool reads or writes, honouring overrides. */
export function resolvePaths(opts = {}) {
  const home = os.homedir();
  const insiders = Boolean(opts.insiders);
  const product = insiders ? 'Code - Insiders' : 'Code';

  let userDataDir = opts.userDataDir;
  if (!userDataDir) {
    if (process.platform === 'win32') {
      userDataDir = path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), product);
    } else if (process.platform === 'darwin') {
      userDataDir = path.join(home, 'Library', 'Application Support', product);
    } else {
      userDataDir = path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), product);
    }
  }
  userDataDir = path.resolve(userDataDir);

  const extensionsDir = path.resolve(
    opts.extensionsDir ?? path.join(home, insiders ? '.vscode-insiders' : '.vscode', 'extensions'),
  );

  // A custom profile is not the one the running VS Code uses, so live process
  // data would be misleading and the CLI must be told which profile to act on.
  // (`live` overrides this: the extension knows its own profile is the running one.)
  const custom = opts.live ? false : Boolean(opts.userDataDir || opts.extensionsDir);
  const cliArgs = [];
  if (opts.userDataDir) cliArgs.push('--user-data-dir', userDataDir);
  if (opts.extensionsDir) cliArgs.push('--extensions-dir', extensionsDir);

  return {
    insiders,
    custom,
    userDataDir,
    extensionsDir,
    settingsPath: opts.settingsPath ? path.resolve(opts.settingsPath) : path.join(userDataDir, 'User', 'settings.json'),
    stateDbPath: path.join(userDataDir, 'User', 'globalStorage', 'state.vscdb'),
    workspaceStorageDir: path.join(userDataDir, 'User', 'workspaceStorage'),
    logsDir: path.join(userDataDir, 'logs'),
    cli: opts.cli ?? (insiders ? 'code-insiders' : 'code'),
    cliArgs,
    backupRoot: path.resolve(
      opts.backupDir ?? process.env.VSC_TRIMMER_HOME ?? path.join(home, '.vscode-trimmer', 'backups'),
    ),
  };
}
