import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import injectHTML from 'vite-plugin-html-inject';
import { resolve } from 'path';

export default defineConfig({
  plugins: [react(), injectHTML()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    publicDir: false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://localhost:3000'
    }
  },
});
