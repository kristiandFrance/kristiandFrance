// Relative base so the build works from GitHub Pages under /<repo>/ and from a local file server.
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  // three.js alone is ~500 kB minified; one chunk is fine for a single-page visualisation.
  build: { target: 'es2022', outDir: 'dist', assetsInlineLimit: 0, chunkSizeWarningLimit: 800 },
});
