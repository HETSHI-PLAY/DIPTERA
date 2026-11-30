import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'esnext',
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/config.js': 'http://127.0.0.1:8787',
      '/healthz': 'http://127.0.0.1:8787',
      '/js/extract.js': 'http://127.0.0.1:8787',
      '/js/markdown.js': 'http://127.0.0.1:8787',
      '/js/numbering.js': 'http://127.0.0.1:8787',
    },
  },
});
