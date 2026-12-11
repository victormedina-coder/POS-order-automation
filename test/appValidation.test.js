import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'app-validation-'))
process.env.DATABASE_PATH = join(dir, 'catalog.db')
process.env.NODE_ENV = 'test'
process.env.SKIP_AUTH = 'true'
process.env.SESSION_SECRET = 'x'.repeat(40)
process.env.GOOGLE_CLIENT_ID = 'test-client'
process.env.GOOGLE_CLIENT_SECRET = 'test-secret'
process.env.BASE_URL = 'http://localhost'

const { app } = await import('../src/app.js')
const { default: db } = await import('../src/db/client.js')
await app.register(async function pluginErrors(fastify) {
  fastify.get('/__test/plugin-error', async () => { throw new Error('private detail') })
  fastify.get('/__test/plugin-client-error', async () => {
    throw Object.assign(new Error('client message'), { statusCode: 418 })
  })
  fastify.get('/__test/plugin-service-error', async () => {
    throw Object.assign(new Error('private service detail'), { statusCode: 503 })
  })
  fastify.get('/__test/rate-limit', {
    config: { rateLimit: { max: 1, timeWindow: '1 minute' } },
  }, async () => ({ ok: true }))
})
after(async () => { await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }) })

const xhr = { 'x-requested-with': 'XMLHttpRequest' }
const postItem = payload => app.inject({ method: 'POST', url: '/catalog/items', payload, headers: xhr })

test('app rejects additional properties with a field-specific validation envelope', async () => {
  const response = await postItem({ sku: 'extra-field', internal_id: '91', ignored: true })
  assert.equal(response.statusCode, 400)
  assert.deepEqual(response.json(), {
    ok: false, error: 'VALIDATION', field: 'ignored',
    message: 'body must NOT have additional properties',
  })
})

test('app maps required and path validation errors to their fields', async () => {
  const missing = await postItem({ sku: 'missing-id' })
  assert.equal(missing.statusCode, 400)
  assert.equal(missing.json().field, 'internal_id')
  assert.equal(missing.json().error, 'VALIDATION')

  const invalid = await postItem({ sku: 'x'.repeat(257), internal_id: '91' })
  assert.equal(invalid.statusCode, 400)
  assert.equal(invalid.json().field, 'sku')
  assert.equal(invalid.json().error, 'VALIDATION')
})

test('app keeps unknown-route 404 behavior', async () => {
  const missing = await app.inject('/catalog/not-found')
  assert.equal(missing.statusCode, 404)
})

test('plugin routes hide server details while preserving explicit client errors', async () => {
  const failed = await app.inject('/__test/plugin-error')
  assert.equal(failed.statusCode, 500)
  assert.deepEqual(failed.json(), { statusCode: 500, error: 'Internal Server Error', message: 'Internal Server Error' })

  const clientError = await app.inject('/__test/plugin-client-error')
  assert.equal(clientError.statusCode, 418)
  assert.deepEqual(clientError.json(), { statusCode: 418, error: "I'm a Teapot", message: 'client message' })

  const serviceError = await app.inject('/__test/plugin-service-error')
  assert.equal(serviceError.statusCode, 503)
  assert.deepEqual(serviceError.json(), { statusCode: 503, error: 'Service Unavailable', message: 'Service Unavailable' })
})

test('rate limit responds with 429 and its structured error code', async () => {
  const first = await app.inject('/__test/rate-limit')
  assert.equal(first.statusCode, 200)

  const limited = await app.inject('/__test/rate-limit')
  assert.equal(limited.statusCode, 429)
  assert.equal(limited.json().error.code, 'RATE_LIMIT_EXCEEDED')
})

test('app returns session expiry JSON to XHR while redirecting navigation', async () => {
  process.env.SKIP_AUTH = 'false'
  try {
    const xhrResponse = await app.inject({ url: '/catalog/items', headers: xhr })
    assert.equal(xhrResponse.statusCode, 401)
    assert.deepEqual(xhrResponse.json(), { ok: false, error: 'SESSION_EXPIRED', message: 'Tu sesión caducó' })

    const navigation = await app.inject('/catalog/items')
    assert.equal(navigation.statusCode, 302)
    assert.equal(navigation.headers.location, '/auth/google')
  } finally {
    process.env.SKIP_AUTH = 'true'
  }
})
