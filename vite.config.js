import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths, so the build works at the domain root and in a subfolder.
  base: './',
  // Three.js alone is ~550 kB; that's expected for a 3D app.
  build: { chunkSizeWarningLimit: 800 },
});
