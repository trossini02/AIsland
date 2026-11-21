import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

/**
 * The web viewer (npm run build:viewer -> dist-viewer/): one recorded run in the browser, for GitHub Pages under /AIsland/.
 * VIEWER_BASE overrides the base path (e.g. "/" to open dist-viewer from any static server's root).
 */
export default defineConfig({
  root: resolve(here),
  base: process.env.VIEWER_BASE ?? '/AIsland/',
  publicDir: resolve(here, 'public'),
  plugins: [react()],
  build: {
    outDir: resolve(here, '../dist-viewer'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
  },
});
