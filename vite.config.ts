import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('pdfjs-dist')) return 'vendor-pdf';
          if (id.includes('epubjs')) return 'vendor-epub';
          if (id.includes('lucide-react')) return 'vendor-icons';
          if (id.includes('react-dom') || id.includes('/react/') || id.includes('\\react\\')) return 'vendor-react';
          if (id.includes('@tauri-apps')) return 'vendor-tauri';
          if (id.includes('@capacitor')) return 'vendor-capacitor';
          if (id.includes('jszip')) return 'vendor-jszip';
        },
      },
    },
  },
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        timeout: 1800000,
        proxyTimeout: 1800000,
        configure: (proxy, _options) => {
          proxy.on('error', (err, _req, res: any) => {
            if (res && !res.headersSent && res.writeHead) {
              res.writeHead(503, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Backend ainda inicializando ou indisponível temporariamente', message: err.message }));
            }
          });
        }
      },
    },
  },
});
