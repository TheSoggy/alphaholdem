import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  worker: {
    format: 'es',
  },
  server: {
    host: true,
    port: 5174,
    proxy: {
      '/api/room': {
        target: 'ws://127.0.0.1:8788',
        ws: true,
        changeOrigin: true,
      },
    },
  },
});
