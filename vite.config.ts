import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function serveOpenCvAsset(): Plugin {
  const srcFile = path.resolve(import.meta.dirname, 'node_modules/@techstark/opencv-js/dist/opencv.js');
  let outDir = path.resolve(import.meta.dirname, 'dist');

  const middleware = (
    req: { url?: string },
    res: { statusCode: number; setHeader: (k: string, v: string) => void; end: (b: Buffer) => void },
    next: () => void
  ) => {
    const cleanUrl = (req.url ?? '').split('?')[0];
    if (cleanUrl.endsWith('/vendor/opencv.js')) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.end(fs.readFileSync(srcFile));
      return;
    }
    next();
  };

  return {
    name: 'serve-opencv-asset',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
    writeBundle() {
      const targetDir = path.join(outDir, 'vendor');
      fs.mkdirSync(targetDir, { recursive: true });
      fs.copyFileSync(srcFile, path.join(targetDir, 'opencv.js'));
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || './',
  plugins: [react(), serveOpenCvAsset()],
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['flashraw', 'libheif-js', '@techstark/opencv-js'],
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 16000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('libheif-js')) return 'vendor-heif';
          if (id.includes('flashraw')) return 'vendor-flashraw';
        },
      },
    },
  },
});
