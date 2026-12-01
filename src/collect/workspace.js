import fs from 'node:fs';
import path from 'node:path';

// Generated or vendored folders that are expensive to watch and search.
// The `ambiguous` ones are sometimes real source folders, so they need more
// evidence before being suggested.
export const HEAVY_DIRS = {
  node_modules: {},
  '.venv': {},
  venv: {},
  __pycache__: {},
  '.next': {},
  '.nuxt': {},
  '.gradle': {},
  '.tox': {},
  '.mypy_cache': {},
  '.pytest_cache': {},
  '.cache': {},
  coverage: {},
  target: { ambiguous: true },
  dist: { ambiguous: true },
  build: { ambiguous: true },
  out: { ambiguous: true },
  bin: { ambiguous: true },
  obj: { ambiguous: true },
  vendor: { ambiguous: true },
};

function countFiles(root, cap) {
  let n = 0;
  const stack = [root];
  while (stack.length && n < cap) {
    let entries;
    try {
      entries = fs.readdirSync(stack.pop(), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(path.join(e.parentPath ?? e.path, e.name));
      else n++;
      if (n >= cap) break;
    }
  }
  return n;
}

/** Bounded walk of one workspace looking for heavy folders. */
export function scanWorkspace(root, { maxDepth = 4, maxDirs = 3000, countCap = 20_000 } = {}) {
  const heavy = [];
  let visited = 0;
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length && visited < maxDirs) {
    const { dir, depth } = queue.shift();
    visited++;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink() || e.name === '.git') continue;
      const full = path.join(dir, e.name);
      if (Object.hasOwn(HEAVY_DIRS, e.name)) {
        const files = countFiles(full, countCap);
        heavy.push({ name: e.name, path: full, files, capped: files >= countCap });
      } else if (depth + 1 < maxDepth) {
        queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  return { root, heavy, truncated: queue.length > 0 };
}

export function collectWorkspaces(roots) {
  return roots.map((r) => scanWorkspace(r));
}
