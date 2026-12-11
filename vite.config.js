import { defineConfig } from 'vite'
import { marketMiddleware } from './server/api.mjs'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 18765,
    strictPort: true,
    fs: { allow: [fileURLToPath(new URL('.', import.meta.url))] },
  },
  preview: { host: '127.0.0.1', port: 18765, strictPort: true },
  worker: { format: 'es' },
  plugins: [
    {
      name: 'public-market-data',
      configureServer(server) {
        server.middlewares.use(marketMiddleware)
      },
      configurePreviewServer(server) {
        server.middlewares.use(marketMiddleware)
      },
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
