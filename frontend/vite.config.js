import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import wasm from "vite-plugin-wasm";
import path from 'node:path';
import { stagedViewerBuild } from './scripts/publishViewer.mjs';

// SM64_BINDS_FRONTEND=<path to sm64-binds/javascript> uses a local checkout of
// sm64-binds-frontend (and so its game build) instead of the npm package.
const localBinds = process.env.SM64_BINDS_FRONTEND && path.resolve(process.env.SM64_BINDS_FRONTEND);
const linkedBinds = path.resolve(import.meta.dirname, '../../sm64-binds/javascript');
const bindsRoot = localBinds || path.resolve(import.meta.dirname, 'node_modules/sm64-binds-frontend');
const replayTimeline = path.resolve(bindsRoot, 'src/replay/Timeline.jsx');
const headlessWorker = path.resolve(bindsRoot, 'src/replay/headless.worker.js');
const sha1FallbackModule = path.resolve(import.meta.dirname, 'src/lib/sha1Fallback.js');

const workerSubtleFallback = () => ({
  name: 'worker-subtle-fallback',
  enforce: 'pre',
  transform(code, id) {
    if (id !== headlessWorker) return;
    return `import { installSubtleDigestFallback } from ${JSON.stringify(sha1FallbackModule)};\ninstallSubtleDigestFallback();\n` + code;
  },
});

// https://vite.dev/config/
export default defineConfig({
  assetsInclude: ['**/*.xor'],
  worker: {
    format: 'es',
    plugins: () => [workerSubtleFallback()],
  },
  plugins: [
    workerSubtleFallback(),
    // The packaged Viewer has no timeline data hook. Let packed movies compute
    // the same columns directly from bytes, keeping its normal array fallback.
    {
      name: 'packed-replay-timeline',
      enforce: 'pre',
      transform(code, id) {
        if (id !== replayTimeline) return;
        const hook = 'const columns = useMemo(() => {';
        if (!code.includes(hook)) {
          this.warn('The replay package changed. Using its default timeline calculation.');
          return;
        }
        return code.replace(hook, hook + '\n    if (pads.timelineColumns) return pads.timelineColumns(width);');
      },
    },
    react(),
    wasm(),
    stagedViewerBuild(path.join(import.meta.dirname, 'dist')),
  ],
  // The package's subpaths (the replay player) need their own aliases; React must be
  // one copy even when the checkout has its own node_modules.
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: localBinds ? [
      { find: 'sm64-binds-frontend/replay.css', replacement: path.join(localBinds, 'src/replay/replay.css') },
      { find: 'sm64-binds-frontend/replay', replacement: path.join(localBinds, 'src/replay/index.js') },
      { find: /^sm64-binds-frontend$/, replacement: localBinds },
    ] : [],
  },
  server: {
    fs: { allow: ['..', linkedBinds, ...(localBinds ? [localBinds] : [])] },
    // The Objective-RRT tree server (objective-rrt/tools/viz.py) for the tree view,
    // and the objective-scattershot data server (objective-scattershot/tools/serve.py).
    proxy: {
      '/obrrt': { target: 'http://localhost:8090', rewrite: (p) => p.replace(/^\/obrrt/, '') },
      '/oss2-api': { target: 'http://localhost:8095', rewrite: (p) => p.replace(/^\/oss2-api/, '') },
      '/oss': { target: 'http://localhost:8091', rewrite: (p) => p.replace(/^\/oss/, '') },
    },
  },
  base: '/sm64-viewer',
})
