import { defineConfig } from 'vite'
import { marketMiddleware } from './server/api.mjs'
import { openCandleStore } from './server/candle-store.mjs'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

function useMarket(server) {
  const store = openCandleStore()
  server.httpServer?.once('close', () => store?.close())
  server.middlewares.use((req, res, next) => marketMiddleware(req, res, next, store))
}

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 18765,
    strictPort: true,
    fs: {
      allow: [fileURLToPath(new URL('.', import.meta.url))],
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.runtime/**', '**/*.sqlite*'],
    },
    watch: { ignored: ['**/.runtime/**'] },
  },
  preview: { host: '127.0.0.1', port: 18765, strictPort: true },
  worker: { format: 'es' },
  plugins: [
    {
      name: 'public-market-data',
      configureServer: useMarket,
      configurePreviewServer: useMarket,
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'LICENSE.txt',
          source: readFileSync(new URL('./LICENSE', import.meta.url), 'utf8'),
        })
      },
    },
  ],
})
