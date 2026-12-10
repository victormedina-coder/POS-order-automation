import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'catalog-global-'))
process.env.DATABASE_PATH = join(dir, 'catalog.db')
const { runMigrations } = await import('../src/db/schema.js')
const catalog = await import('../src/services/catalog.js')
const { default: db } = await import('../src/db/client.js')
runMigrations()
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

test('items and payment methods are shared across brands; locations stay scoped', () => {
  catalog.bulkUpsert('items', [{ sku: 'SHARED', internal_id: '101' }], 'ariat')
  catalog.bulkUpsert('payment_methods', [{ clave: '1', payment_type: 'Cash' }], 'ariat')
  catalog.bulkUpsert('locations', [{ store_name: 'A', oracle_location: 'OA', rep_id: 'RA', shopify_location: 'a' }], 'ariat')
  assert.equal(catalog.getInternalId('SHARED', 'stetson'), '101')
  assert.equal(catalog.getPaymentMethods('stetson')['1'], 'Cash')
  assert.deepEqual(catalog.listAllItems('stetson').map(row => ({ ...row })), [{ sku: 'SHARED', internal_id: '101' }])
  assert.deepEqual(catalog.listAllPaymentMethods('stetson').map(row => ({ ...row })), [{ clave: '1', payment_type: 'Cash' }])
  assert.equal(catalog.getLocationByStoreName('A', 'stetson'), null)
})

test('catalog has no bulk clear operation', () => {
  assert.equal('clearTable' in catalog, false)
})
