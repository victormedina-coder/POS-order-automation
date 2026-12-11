import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import session from '@fastify/session'
import multipart from '@fastify/multipart'

const dir = mkdtempSync(join(tmpdir(), 'catalog-crud-routes-'))
process.env.DATABASE_PATH = join(dir, 'catalog.db')
process.env.SKIP_AUTH = 'true'
process.env.NODE_ENV = 'test'
const { runMigrations } = await import('../src/db/schema.js')
const { default: db } = await import('../src/db/client.js')
const { default: catalogCrudRoutes } = await import('../src/routes/catalogCrud.js')
const { default: catalogImportRoutes } = await import('../src/routes/catalogImport.js')
const { sessionEmail } = await import('../src/middleware/requireAuth.js')
runMigrations()

const app = Fastify()
await app.register(cookie)
await app.register(session, { secret: 'x'.repeat(40), cookie: { secure: false } })
await app.register(multipart)
await app.register(catalogCrudRoutes)
await app.register(catalogImportRoutes)
await app.ready()
after(async () => { await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }) })

const XHR = { 'x-requested-with': 'XMLHttpRequest' }
const call = (method, url, payload, headers = XHR) => app.inject({ method, url, payload, headers })

test('items: 201 / 400 / 409 / 200 / 404 and audit actor is dev@local', async () => {
  let res = await call('POST', '/catalog/items', { sku: ' ab1 ', internal_id: '10' })
  assert.equal(res.statusCode, 201)
  assert.deepEqual(res.json(), { ok: true, item: { sku: 'ab1', internal_id: '10' } })
  res = await call('POST', '/catalog/items', { sku: 'ab1', internal_id: '11' })
  assert.equal(res.statusCode, 409)
  assert.equal(res.json().field, 'sku')
  res = await call('POST', '/catalog/items', { sku: 'x', internal_id: 'abc' })
  assert.equal(res.statusCode, 400)
  assert.equal(res.json().field, 'internal_id')
  res = await call('PUT', '/catalog/items/ab1', { internal_id: '12' })
  assert.equal(res.statusCode, 200)
  res = await call('PUT', '/catalog/items/nope', { internal_id: '12' })
  assert.equal(res.statusCode, 404)
  res = await call('PUT', '/catalog/items/ab1', { internal_id: 'x' })
  assert.equal(res.statusCode, 400)

  res = await call('GET', '/catalog/items?q=ab&page=1&pageSize=5', undefined, {})
  assert.deepEqual(res.json(), { ok: true, items: [{ sku: 'ab1', internal_id: '12' }], total: 1, page: 1, pageSize: 5 })
  assert.equal((await call('GET', '/catalog/items?pageSize=101', undefined, {})).statusCode, 400)

  res = await call('GET', '/catalog/audit?table=items', undefined, {})
  assert.equal(res.json().entries[0].actor_email, 'dev@local')

  res = await call('POST', '/catalog/items/delete', { skus: ['ab1', 'zz'] })
  assert.deepEqual(res.json(), { ok: true, deleted: 1, notFound: ['zz'] })
  assert.equal((await call('POST', '/catalog/items/delete', { skus: [] })).statusCode, 400)
  assert.equal((await call('DELETE', '/catalog/items/ab1')).statusCode, 404)
  await call('POST', '/catalog/items', { sku: 'del', internal_id: '1' })
  assert.equal((await call('DELETE', '/catalog/items/del')).statusCode, 200)
})

test('mutating routes without X-Requested-With answer 403', async () => {
  for (const [method, url, payload] of [
    ['POST', '/catalog/items', { sku: 'a', internal_id: '1' }],
    ['PUT', '/catalog/items/a', { internal_id: '1' }],
    ['DELETE', '/catalog/items/a'],
    ['POST', '/catalog/items/delete', { skus: ['a'] }],
    ['DELETE', '/catalog/payment-methods/9'],
  ]) {
    assert.equal((await call(method, url, payload, {})).statusCode, 403, `${method} ${url}`)
  }
})

test('items and audit reject pages above the supported limit', async () => {
  for (const route of ['/catalog/items', '/catalog/audit']) {
    assert.equal((await call('GET', `${route}?page=100001`, undefined, {})).statusCode, 400, route)
    assert.equal((await call('GET', `${route}?page=100000`, undefined, {})).statusCode, 200, route)
  }
})

test('without session or SKIP_AUTH requests are redirected to login', async () => {
  process.env.SKIP_AUTH = 'false'
  try {
    assert.equal((await call('GET', '/catalog/items', undefined, {})).statusCode, 302)
    assert.equal((await call('GET', '/catalog/audit', undefined, {})).statusCode, 302)
    for (const route of ['/catalog/items', '/catalog/audit']) {
      const response = await call('GET', route)
      assert.equal(response.statusCode, 401)
      assert.deepEqual(response.json(), { ok: false, error: 'SESSION_EXPIRED', message: 'Tu sesión caducó' })
    }
  } finally {
    process.env.SKIP_AUTH = 'true'
  }
  assert.equal(sessionEmail({ session: {} }), 'dev@local')
  assert.equal(sessionEmail({ session: { user: { email: 'a@b' } } }), 'a@b')
  process.env.NODE_ENV = 'production'
  assert.equal(sessionEmail({ session: {} }), null)
  process.env.NODE_ENV = 'test'
})

test('payment methods: 1, 4 and 28 cannot be deleted; others can', async () => {
  for (const clave of ['1', '4', '28']) {
    db.prepare('INSERT OR IGNORE INTO catalog_payment_methods (clave, payment_type) VALUES (?, ?)').run(clave, 'x')
    const res = await call('DELETE', `/catalog/payment-methods/${clave}`)
    assert.equal(res.statusCode, 409, clave)
  }
  assert.equal((await call('POST', '/catalog/payment-methods', { clave: '7', payment_type: 'Vales' })).statusCode, 201)
  assert.equal((await call('POST', '/catalog/payment-methods', { clave: '7', payment_type: 'Otro' })).statusCode, 409)
  assert.equal((await call('POST', '/catalog/payment-methods', { clave: 'abcd', payment_type: 'Otro' })).statusCode, 400)
  assert.equal((await call('PUT', '/catalog/payment-methods/7', { payment_type: 'Vales 2' })).statusCode, 200)
  assert.equal((await call('PUT', '/catalog/payment-methods/8', { payment_type: 'x' })).statusCode, 404)
  assert.equal((await call('DELETE', '/catalog/payment-methods/7')).statusCode, 200)
  assert.equal((await call('DELETE', '/catalog/payment-methods/7')).statusCode, 404)
})

test('locations: create, conflict, bad brand, update, delete', async () => {
  const body = { brand: 'ariat', store_name: 'Centro', oracle_location: 'O', rep_id: 'R', shopify_location: 'SH' }
  assert.equal((await call('POST', '/catalog/locations', body)).statusCode, 201)
  let res = await call('POST', '/catalog/locations', { ...body, shopify_location: 'OTHER' })
  assert.deepEqual([res.statusCode, res.json().field], [409, 'store_name'])
  assert.equal((await call('POST', '/catalog/locations', { ...body, brand: 'happy socks' })).statusCode, 400)
  const { brand, ...fields } = body
  assert.equal((await call('PUT', '/catalog/locations/ariat/Centro', { ...fields, rep_id: 'R2' })).statusCode, 200)
  assert.equal((await call('PUT', '/catalog/locations/ariat/Nope', fields)).statusCode, 404)
  assert.equal((await call('DELETE', '/catalog/locations/ariat/Centro')).statusCode, 200)
  assert.equal((await call('DELETE', '/catalog/locations/ariat/Centro')).statusCode, 404)
})

test('csv import of locations with duplicates answers 400 and keeps data', async () => {
  const boundary = 'BOUNDARY'
  const csv = 'store_name,oracle_location,rep_id,shopify_location\nA,O,R,SA\na,O,R,SB\n'
  const payload = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="l.csv"\r\nContent-Type: text/csv\r\n\r\n${csv}\r\n--${boundary}--\r\n`
  const res = await call('POST', '/catalog/import?table=locations&brand=ariat', payload,
    { ...XHR, 'content-type': `multipart/form-data; boundary=${boundary}` })
  assert.equal(res.statusCode, 400)
  assert.match(res.json().error, /repite/)
})

test('sync history routes: runs list, changes, 404', async () => {
  const { default: catalogSyncRoutes } = await import('../src/routes/catalogSync.js')
  const { recordRun, applyPlan } = await import('../src/infrastructure/catalogSyncRepository.js')
  const syncApp = Fastify()
  await syncApp.register(cookie)
  await syncApp.register(session, { secret: 'x'.repeat(40), cookie: { secure: false } })
  await syncApp.register(catalogSyncRoutes)
  const runId = recordRun('apply', null, null)
  applyPlan(runId, { inserts: [{ sku: 'S1', newInternalId: '5' }], updates: [] }, { inserts: 1, updates: 0 })
  let res = await syncApp.inject('/catalog/sync/runs')
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().runs[0].id, runId)
  res = await syncApp.inject(`/catalog/sync/runs/${runId}/changes?limit=10`)
  assert.deepEqual(res.json(), { ok: true, changes: [{ sku: 'S1', old_internal_id: null, new_internal_id: '5' }], total: 1 })
  assert.equal((await syncApp.inject('/catalog/sync/runs/999999/changes')).statusCode, 404)
  assert.equal((await syncApp.inject('/catalog/sync/runs/abc/changes')).statusCode, 400)
  await syncApp.close()
})
