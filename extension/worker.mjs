// Runs outside the extension host so that disk scanning and process queries
// never block it. Started with child_process.fork; one request, one reply.
import { analyze, sample } from '../src/analyze.js';
import { resolvePaths } from '../src/paths.js';

process.emitWarning = () => {}; // node:sqlite's experimental notice is noise here

process.once('message', async (req) => {
  try {
    const paths = resolvePaths({ ...req.paths, live: true });
    let result;
    if (req.op === 'sample') {
      result = await sample(paths, req.options);
    } else {
      const r = await analyze(paths, req.options);
      result = {
        ...r,
        // Command lines can hold secrets and are not needed by the UI.
        tree: r.tree && { ...r.tree, procs: r.tree.procs.map(({ cmd, ...p }) => p) },
        settings: { path: r.settings.path, exists: r.settings.exists, error: r.settings.error },
      };
    }
    process.send({ ok: true, result }, () => process.exit(0));
  } catch (err) {
    process.send({ ok: false, error: String(err?.message ?? err) }, () => process.exit(1));
  }
});
