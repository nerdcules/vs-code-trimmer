# VS Code Trimmer

Shows where VS Code's memory and startup time go, warns when memory climbs, and tunes settings and extensions to trim it. It comes as a VS Code extension and as a command-line tool; both use the same analysis.

## The extension

Install the packaged file, then reload VS Code:

```
npm run package
code --install-extension vsc-trimmer-0.4.0.vsix
```

To try it without installing, open this folder in VS Code and press F5.

### Indicators

- **Status bar.** Total memory of this VS Code instance. The icon and background change together at your warning and critical thresholds. Hover for the top process groups; click to open the dashboard.
- **Dashboard** (`VS Code Trimmer: Open Dashboard`). Stat tiles with meters for VS Code and system memory, a trend line for the session, ranked bars for memory by process group and by extension-started processes. Hover any bar or the trend line for exact figures.

### Advisories

Raised from live measurements and listed in the dashboard and under `VS Code Trimmer: Show Advisories`:

| Advisory | Raised when |
|---|---|
| VS Code memory high / critical | The total crosses `vscTrimmer.memory.warnMB` / `criticalMB` |
| Extension background processes | One extension's processes exceed `vscTrimmer.advisories.extensionProcessMB` |
| Memory growth | The total rises by 500 MB and 25% over 30 to 90 minutes |
| System memory low | Less than 10% of the machine's memory is free (critical under 5%) |
| Notes | Many windows open, extensions that load at every startup, deprecated extensions |

Warnings and critical advisories also appear as a notification, at most once an hour each, with a 24-hour mute. Turn them off with `vscTrimmer.advisories.notify`.

### Tuning

The dashboard lists each setting worth changing with its evidence, impact and side effect.

- **What it checks:** open-editor limits, file watcher and search excludes, task auto-detection, window restore, the built-in AI features (with the memory their processes are using), Markdown files set to open as previews, a Visual Studio developer shell as the default terminal, a raised YAML outline limit, and Git opening repositories in parent folders. An option only appears when your current value differs from the lean one.
- **Apply / Revert** per setting. Changes go to your user settings through VS Code, and the previous value is remembered so Revert restores it exactly.
- **Apply low-risk** applies only the changes with no visible effect. Also available as `VS Code Trimmer: Apply Low-Risk Tuning`; `Revert All Tuning` undoes everything.
- **Extensions to review** lists each flagged extension with a checkbox. Tick several (or Select all) and use **Uninstall selected** to remove them behind one confirmation; each can be reinstalled from the same list afterwards.
- **Disk clean-up** works the same way: tick items and use **Clean selected**. State for workspaces that no longer exist is deleted straight away. Caches and old extension versions are in use while VS Code is open, so for those a small background helper waits until every VS Code window has closed, deletes them, and the extension reports the result next time it starts. A scheduled clean-up can be cancelled from the dashboard until then.

### Settings

| Setting | Default | |
|---|---|---|
| `vscTrimmer.monitor.enabled` | `true` | Measure in the background while the window is focused |
| `vscTrimmer.monitor.intervalSeconds` | `300` | Time between measurements |
| `vscTrimmer.statusBar.enabled` | `true` | Show the status bar indicator |
| `vscTrimmer.memory.warnMB` | `3000` | Warning threshold |
| `vscTrimmer.memory.criticalMB` | `5000` | Critical threshold |
| `vscTrimmer.advisories.notify` | `true` | Notify on new warnings |
| `vscTrimmer.advisories.extensionProcessMB` | `500` | Per-extension process threshold |

### Its own footprint

The extension activates after startup has finished, not during it. Measurements and disk scans run in a short-lived helper process, never in the extension host, and background sampling pauses while the window is unfocused. On Windows each measurement briefly starts PowerShell, which is why the default interval is five minutes.

## The command-line tool

Requires Node.js 22 or later. No dependencies to install. It changes nothing until you run `apply` and pick what you want.

```
node bin/vsc-trimmer.js analyze            # measure and report (changes nothing)
node bin/vsc-trimmer.js apply --dry-run    # choose suggestions, see what would happen
node bin/vsc-trimmer.js apply              # choose suggestions, back up, apply
node bin/vsc-trimmer.js undo               # revert the most recent apply
```

Run `analyze` while VS Code is open in the state you normally work in; memory is measured live.

Useful options (`--help` lists all of them):

| Option | Effect |
|---|---|
| `--workspace <dir>` | Scan this folder for heavy directories. Repeatable. Default: your five most recently opened folders. |
| `--json` | Print the analysis as JSON. |
| `--only <selection>` | Apply without the picker: numbers (`1,3-5`), ids (`set:*`, `ext:publisher.name`), `safe` or `all`. |
| `--yes` | Skip the confirmation prompt. Requires `--only`. |
| `--insiders` | Target VS Code Insiders. |
| `--user-data-dir`, `--extensions-dir` | Target a non-default profile. |

## What it looks at

- **Running processes.** Every process in VS Code's tree with its working set, grouped by role (windows, extension host, GPU, file watcher, terminals). Processes started from an extension's folder, such as language servers, are attributed to that extension.
- **Extensions.** Size on disk, whether each one runs code, and whether it declares the `*` activation event (loads at every startup).
- **Activation history.** VS Code keeps extension host logs for roughly the last ten sessions. These show which extensions activated, which did so during startup, and which never did.
- **Settings.** `settings.json` compared against a short list of settings that affect memory, startup or background CPU.
- **Disk.** Caches, per-workspace state (including state for folders that no longer exist), and extension folders left behind by updates.
- **Workspaces.** A bounded scan for generated folders (`node_modules`, `.venv`, `bin`/`obj`, …) that the file watcher and search are not excluding.

## Suggestions

Each suggestion shows the evidence it is based on, an impact level, and the side effect of accepting it.

| Risk label | Meaning | Included in `safe` |
|---|---|---|
| low | No visible change in normal use | yes |
| changes behaviour | Something in the UI works differently | no |
| removes something | Uninstalls an extension or deletes files | no |

Extension suggestions uninstall. To keep an extension but stop it loading everywhere, disable it per workspace in the Extensions view instead; the tool does not do this because that state lives in a database it never writes.

## Safety

- `analyze` and `--dry-run` write nothing.
- Before any change, `settings.json` is copied to `~/.vscode-trimmer/backups/<timestamp>/` with a manifest of what was done. That copy contains whatever your settings contain.
- Settings are edited in place: comments and formatting are kept, and the result is re-parsed before it is written.
- Deletions only happen inside the VS Code profile and extensions folders, and only while VS Code is closed.
- `undo` restores `settings.json` and reinstalls removed extensions at the version recorded. It will not overwrite settings you edited afterwards unless you pass `--force`. Deleted caches and stale state are not restored.

## Limits

- Memory used by each extension *inside* the shared extension host cannot be seen from outside VS Code. For that, run **Developer: Show Running Extensions** in VS Code. Only extension-started child processes are attributed here.
- Memory figures are working set, which counts pages shared between processes more than once, so the total is an upper bound.
- "Never activated" covers local sessions in the retained logs only. An extension used only in remote, WSL or container windows will look unused.
- Clearing caches frees disk space, not memory.
- Developed and tested on Windows. The macOS and Linux code paths are implemented but have not been run.

## Tests

```
npm test               # unit and fixture-profile tests
npm run test:exthost   # starts VS Code with a throwaway profile and tests the extension inside it
```

`test/preview/` renders the dashboard in a browser with sample data: serve the repository root and open `/test/preview/?theme=dark` or `?theme=light`.
