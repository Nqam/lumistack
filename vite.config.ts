import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: process.env.VITE_BASE_PATH || './',
  plugins: [react()],
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['flashraw', 'libheif-js'],
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 16000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('libheif-js')) return 'vendor-heif';
          if (id.includes('@techstark/opencv-js')) return 'vendor-opencv';
          if (id.includes('flashraw')) return 'vendor-flashraw';
        },
      },
    },
  },
});
