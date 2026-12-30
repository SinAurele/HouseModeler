import { defineConfig } from 'vite';
export default defineConfig(({ mode }) => ({
  root: 'web',
  base: './',
  define: { __APP__: JSON.stringify(mode === 'android') },
  build: {
    outDir: mode === 'android' ? '../android/app/src/main/assets/web' : '../dist',
    emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 900, assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  worker: { format: 'es' },
  server: { port: 5173, proxy: { '/api': 'http://localhost:8080' } },
}));
