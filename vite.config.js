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
  build: {
    outDir: 'dist', sourcemap: false,
    // Vendor split: react/query/icons change rarely, so their
    // hashed chunks stay immutable-cached across app deploys
    // (repeat visits re-download only the app chunk) and download
    // in parallel on first load. Playback code stays in the app
    // chunk: no lazy boundary anywhere near the player chain.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id))
            return 'vendor-react';
          if (id.includes('node_modules/@tanstack/')) return 'vendor-query';
          if (id.includes('node_modules/lucide-react/')) return 'vendor-icons';
          return 'vendor';
        },
      },
    },
  },
  server: { port: 5173 },
});
