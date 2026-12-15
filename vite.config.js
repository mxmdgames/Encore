import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Build-ID meta: inject the generated client ID into dist/index.html so the
// served shell attests its build even if JS never runs. No fallback: a
// missing/malformed generated module fails the build (run
// `node scripts/build-id.mjs` first; `npm run build`/`predev` already do).
function encoreBuildMeta() {
  return {
    name: 'encore-build-meta',
    transformIndexHtml(html) {
      const generated = readFileSync(new URL('./src/build-id.generated.ts', import.meta.url), 'utf8');
      const match = generated.match(/ENCORE_BUILD\s*=\s*"(encore-\d{8}-[0-9a-f]{12})"/);
      if (!match) throw new Error('encore-build-meta: no valid ENCORE_BUILD in src/build-id.generated.ts; run node scripts/build-id.mjs');
      if (!html.includes('__ENCORE_BUILD__')) throw new Error('encore-build-meta: __ENCORE_BUILD__ placeholder missing from index.html');
      return html.replaceAll('__ENCORE_BUILD__', match[1]);
    },
  };
}

// Cloudflare Pages: build output is `dist/` (set as Pages build output directory).
export default defineConfig({
  plugins: [react(), tailwindcss(), encoreBuildMeta()],
  // sourcemap off in prod: avoids leaking source paths
  build: { outDir: 'dist', sourcemap: false },
  server: { port: 5173 },
});
