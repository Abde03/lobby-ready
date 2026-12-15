import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths, so the built app also works in a subfolder (GitHub Pages).
  base: './',
  // Three.js alone is ~550 kB; that's expected for a 3D app.
  build: { chunkSizeWarningLimit: 800 },
});
