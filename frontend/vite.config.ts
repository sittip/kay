// File: frontend/vite.config.ts
/// <reference types="vitest/config" />
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: true,
    // Dev: same-origin API calls, no CORS needed. Production: VITE_API_URL or a reverse proxy.
    proxy: { '/api': { target: process.env.VITE_DEV_API_TARGET ?? 'http://localhost:3000', changeOrigin: true } },
  },
  build: {
    // Not the default "assets": /assets/<id> is a page, and hosts answer 404 or cache it for a year.
    assetsDir: 'static',
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router'],
          supabase: ['@supabase/supabase-js'],
          data: ['@tanstack/react-query', 'openapi-fetch', 'zod', 'react-hook-form'],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
  },
});
