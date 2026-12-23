import fs from 'node:fs';
import path from 'node:path';

function filesIn(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile())
    .map(file => path.relative(dir, path.join(file.parentPath, file.name)));
}

// The dashboard serves dist/ while Vite builds. Publish complete files by
// same-filesystem rename, with index.html last. An already-open tab can still
// import the preceding build's exact hashes (including their dependencies).
function publishViewer(stage, dist) {
  const next = new Set(filesIn(stage));
  if (!next.delete('index.html')) throw new Error('Missing viewer entry point');
  const old = filesIn(dist).filter(name => !name.startsWith('.vite' + path.sep) && !name.startsWith('.git' + path.sep));
  const isAsset = name => name.startsWith('assets' + path.sep);
  const record = path.join(dist, '.vite', 'viewer-assets.json');
  const previous = fs.existsSync(record) ? fs.readFileSync(record, 'utf8') : null;
  const assets = JSON.stringify([...next].filter(isAsset).sort());
  // Rebuilding unchanged code should not evict the previous generation.
  const retain = new Set(!previous || previous === assets ? old.filter(isAsset) : JSON.parse(previous));

  for (const name of [...next, 'index.html']) {
    const dest = path.join(dist, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(path.join(stage, name), dest);
  }
  for (const name of old) {
    if (name !== 'index.html' && !next.has(name) && !retain.has(name)) fs.unlinkSync(path.join(dist, name));
  }
  fs.writeFileSync(path.join(stage, 'assets.json'), assets);
  fs.renameSync(path.join(stage, 'assets.json'), record);
}

export function stagedViewerBuild(dist) {
  let stage;
  return {
    name: 'staged-viewer-build',
    apply: 'build',
    config({ build }) {
      // Leave custom output directories and non-writing builds to Vite.
      if (build?.write === false || (build?.outDir && path.resolve(build.outDir) !== dist)) return;
      const cache = path.join(dist, '.vite');
      fs.mkdirSync(cache, { recursive: true });
      stage = fs.mkdtempSync(path.join(cache, 'build-'));
      return { build: { outDir: stage } };
    },
    writeBundle() {
      if (stage) publishViewer(stage, dist);
    },
    closeBundle() {
      if (stage) fs.rmSync(stage, { recursive: true, force: true });
    },
  };
}
