import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { marketMiddleware } from './api.mjs'
import { openCandleStore } from './candle-store.mjs'

const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || 18765)
const root = fileURLToPath(new URL('../dist/', import.meta.url))
try {
  await access(join(root, 'index.html'))
} catch {
  throw new Error('请先运行 npm run build 生成图表页面')
}
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
}

async function serve(req, res) {
  const pathname = new URL(req.url, 'http://localhost').pathname
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' })
    res.end()
    return
  }
  const file = pathname === '/' ? '/index.html' : pathname
  const asset = /^\/assets\/[\w.-]+\.(?:js|css)$/.test(file)
  if (!asset && !['/index.html', '/openchart.svg', '/NOTICE.txt', '/LICENSE.txt'].includes(file)) {
    res.writeHead(404)
    res.end()
    return
  }
  const path = join(root, file)
  let info
  try {
    info = await stat(path)
  } catch {
    res.writeHead(404)
    res.end()
    return
  }
  res.writeHead(200, {
    'Content-Type': types[extname(file)],
    'Content-Length': info.size,
    'Cache-Control': asset ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  })
  if (req.method === 'HEAD') res.end()
  else
    createReadStream(path)
      .on('error', () => res.destroy())
      .pipe(res)
}
const store = openCandleStore()
const server = createServer((req, res) => {
  marketMiddleware(req, res, () => {
    serve(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  }, store)
})
server.once('close', () => store?.close())
server.listen(port, host, () => console.log('OpenChart http://' + host + ':' + server.address().port + '/'))
