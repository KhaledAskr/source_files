import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Production single-container deployments serve the app under a base path
  // (e.g. /app). Set LMS_BASE_PATH at build time; local dev stays at '/'.
  base: process.env.LMS_BASE_PATH || '/',
  server: {
    port: 5173,
    open: false,
    proxy: {
      // Proxy /api to backend in dev so cookies work cross-origin
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // BUILD FIX (deploy warnings): split vendor libraries into stable chunks —
    // react stack in 'react-vendor', agora SDK in its own lazy chunk.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) {
            return 'react-vendor';
          }
          if (/[\\/]node_modules[\\/]agora-rtc-sdk-ng[\\/]/.test(id)) {
            return 'agora';
          }
          return undefined;
        },
      },
    },
    // The only chunk legitimately above 500kB is agora-rtc-sdk-ng (~1.4MB):
    // a third-party WebRTC SDK, loaded on demand only when a live session
    // actually starts — it never affects the initial page load.
    chunkSizeWarningLimit: 2000,
  },
})
