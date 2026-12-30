import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.SHARP_URL || 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/community-api': {
        target: process.env.COMMUNITY_URL || 'http://127.0.0.1:8788',
        changeOrigin: true,
      },
      '/assets-api': {
        target: process.env.ASSETS_URL || 'http://127.0.0.1:8789',
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: true,
    port: 4173,
    proxy: {
      '/api': {
        target: process.env.SHARP_URL || 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/community-api': {
        target: process.env.COMMUNITY_URL || 'http://127.0.0.1:8788',
        changeOrigin: true,
      },
      '/assets-api': {
        target: process.env.ASSETS_URL || 'http://127.0.0.1:8789',
        changeOrigin: true,
      },
    },
  },
  optimizeDeps: {
    include: ['iwer'],
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
  },
  worker: {
    format: 'es',
  },
});
