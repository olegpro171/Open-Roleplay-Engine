import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { defineConfig, normalizePath, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InitialStoryShell } from './src/web/features/story/StorySkeleton.js';

function serializeTokenizerVocabulary(): Plugin {
  const vocabularyModule = normalizePath(fileURLToPath(import.meta.resolve('gpt-tokenizer/bpeRanks/o200k_base')));
  return {
    name: 'serialize-tokenizer-vocabulary',
    enforce: 'pre',
    async load(id) {
      // Vite's development server appends a version query to dependency URLs.
      if (id.split('?', 1)[0] !== vocabularyModule) return;
      // WebKit exhausts its stack compiling the large array literals in the worker.
      // JSON parsing keeps the same vocabulary and rank indices without those literals.
      const { default: ranks } = await import('gpt-tokenizer/bpeRanks/o200k_base');
      const missingRanks: number[] = [];
      for (const index of ranks.keys()) {
        if (!(index in ranks)) missingRanks.push(index);
      }
      const json = JSON.stringify(JSON.stringify(ranks));
      const restoreHoles = missingRanks.length ? `for (const index of ${JSON.stringify(missingRanks)}) delete ranks[index];` : '';
      return `const ranks = JSON.parse(${json}); ${restoreHoles} export default ranks;`;
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    serializeTokenizerVocabulary(),
    {
      name: 'render-initial-story-shell',
      transformIndexHtml(html) {
        return html.replace('<!-- story-startup -->', () => renderToStaticMarkup(createElement(InitialStoryShell)));
      },
    },
    {
      name: 'distribute-icon-source',
      generateBundle() {
        // MPL-covered adaptations ship with their exact source, including portable builds.
        this.emitFile({ type: 'asset', fileName: 'third-party/yandex-ui-icons/Icon.tsx.txt', source: readFileSync(new URL('./src/web/ui/Icon.tsx', import.meta.url), 'utf8') });
      },
    },
    {
      name: 'precompress-client-assets',
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          for (const file of Object.values(bundle)) {
            if (!/\.(js|css)$/.test(file.fileName)) continue;
            const source = file.type === 'chunk' ? file.code : file.source;
            this.emitFile({ type: 'asset', fileName: `${file.fileName}.gz`, source: gzipSync(source) });
          }
        },
      },
    },
  ],
  build: { outDir: 'dist/client', chunkSizeWarningLimit: 1_300 },
  worker: { plugins: () => [serializeTokenizerVocabulary()] },
  // Keep the vocabulary visible to the plugin in Vite's development server too.
  optimizeDeps: { exclude: ['gpt-tokenizer/encoding/o200k_base'] },
  // ORE checks the browser's Origin against Host, including the Vite port.
  server: { proxy: { '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false } } },
});
