import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { parse, type UrlWithParsedQuery } from 'node:url'

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return 'http://127.0.0.1:' + address.port
}
async function stop(server: Server) {
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

test('Next.js proxy preserves signed webhook bytes and limits OAuth by trusted client IP', async () => {
  Object.assign(process.env, {
    TRUST_PROXY: '2',
    NODE_ENV: 'production',
    META_APP_ID: '123',
    META_APP_SECRET: 'synthetic-proxy-secret',
    META_WEBHOOK_VERIFY_TOKEN: 'synthetic-verify',
    META_GRAPH_VERSION: 'v23.0',
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    META_OAUTH_REDIRECT_URI: 'http://localhost:3000/api/v1/meta/oauth/callback',
    META_FRONTEND_REDIRECT_URL: 'http://localhost:3000/meta',
  })
  const { app } = await import('./app.js')
  const api = createServer(app)
  const upstream = await listen(api)
  process.env.API_ORIGIN = upstream
  const configUrl = new URL('../../frontend/next.config.mjs', import.meta.url)
  const { default: config } = (await import(configUrl.href)) as {
    default: { rewrites: () => Promise<{ source: string; destination: string }[]> }
  }
  const rewrite = (await config.rewrites()).find((item) => item.source === '/api/:path*')
  assert.equal(rewrite?.destination, upstream + '/api/:path*')
  const { proxyRequest } = createRequire(import.meta.url)(
    'next/dist/server/lib/router-utils/proxy-request',
  ) as {
    proxyRequest: (
      req: IncomingMessage,
      res: ServerResponse,
      url: UrlWithParsedQuery,
    ) => Promise<void>
  }
  const proxy = createServer((req, res) => {
    void proxyRequest(req, res, parse(upstream + req.url, true)).catch(() => res.destroy())
  })
  try {
    const origin = await listen(proxy)
    const forwarded = (client: string, spoofed = '203.0.113.77') => ({
      'x-forwarded-for': spoofed + ', ' + client + ', 192.0.2.20',
    })
    const body = '{\n  "entry" : [ ], "object" : "page", "probe": "café"\n}\n'
    const signature =
      'sha256=' + createHmac('sha256', process.env.META_APP_SECRET!).update(body).digest('hex')
    const webhook = (raw: string, sig?: string) =>
      fetch(origin + '/api/v1/webhooks/facebook', {
        method: 'POST',
        body: raw,
        headers: {
          ...forwarded('198.51.100.1'),
          'content-type': 'application/json',
          ...(sig && { 'x-hub-signature-256': sig }),
        },
      })
    assert.equal((await webhook(body, signature)).status, 200)
    assert.equal((await webhook(JSON.stringify(JSON.parse(body)), signature)).status, 401)
    assert.equal((await webhook(body)).status, 401)
    const malformed = '{ "object": "page", '
    const malformedSignature =
      'sha256=' + createHmac('sha256', process.env.META_APP_SECRET!).update(malformed).digest('hex')
    assert.equal((await webhook(malformed, malformedSignature)).status, 400)
    const callback = (client: string, spoofed?: string) =>
      fetch(origin + '/api/v1/meta/oauth/callback?state=invalid', {
        redirect: 'manual',
        headers: forwarded(client, spoofed),
      })
    for (let i = 0; i < 20; i++) assert.equal((await callback('198.51.100.1')).status, 302)
    assert.equal((await callback('198.51.100.1', '203.0.113.99')).status, 429)
    assert.equal((await callback('198.51.100.2')).status, 302)
  } finally {
    await stop(proxy)
    await stop(api)
  }
})
