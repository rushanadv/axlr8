import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    assetsInlineLimit: 4096,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      input: { landing: 'index.html', play: 'play.html' },
      output: {
        manualChunks: {
          three: ['three'],
          postfx: ['postprocessing'],
        },
      },
    },
  },
  server: {
    port: 5173,
    host: true,
  },
});
