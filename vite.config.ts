import { defineConfig, type Plugin } from 'vite';

/** The game's own scripts load alongside its small first one, except on phones, which never get them. */
const preloadGame: Plugin = {
  name: 'preload-game',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(_html, { filename, bundle }) {
      if (!filename.endsWith('play.html') || !bundle) return;
      const main = Object.values(bundle).find((c) => c.type === 'chunk' && c.moduleIds.some((id) => id.endsWith('/src/main.ts')));
      if (main?.type !== 'chunk') throw new Error('the game is not in the build');
      return [main.fileName, ...main.imports].map((file) => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: `./${file}`, media: '(any-pointer: fine)' }, injectTo: 'head' as const }));
    },
  },
};

export default defineConfig({
  base: './',
  plugins: [preloadGame],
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
