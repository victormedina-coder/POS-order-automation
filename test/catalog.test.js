import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'catalog-service-'))
process.env.DATABASE_PATH = join(dir, 'catalog.db')
const { runMigrations } = await import('../src/db/schema.js')
const catalog = await import('../src/services/catalog.js')
const { default: db } = await import('../src/db/client.js')
runMigrations()
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

test('global SKU lookup normalizes Excel suffix and shares one value', () => {
  catalog.bulkUpsert('items', [{ sku: '123.0', internal_id: '10' }], 'ariat')
  assert.equal(catalog.getInternalId('123', 'stetson'), '10')
  catalog.bulkUpsert('items', [{ sku: '123', internal_id: '11' }], 'stetson')
  assert.equal(catalog.getInternalId('123', 'ariat'), '11')
  assert.equal(catalog.listAllItems().filter(item => item.sku === '123').length, 1)
  assert.equal(catalog.getInternalId('DOES-NOT-EXIST'), null)
})

test('items skip empty and suspicious SKU and collapse duplicates', () => {
  const result = catalog.bulkUpsert('items', [
    { sku: '', internal_id: '0' },
    { sku: '7.5065E+12', internal_id: '0' },
    { sku: 'DUP', internal_id: '1' },
    { sku: 'DUP', internal_id: '2' },
  ])
  assert.deepEqual(result, { received: 4, skippedEmptySku: 1, suspiciousSku: 1, duplicatesCollapsed: 1, inserted: 1 })
  assert.equal(catalog.getInternalId('DUP'), '2')
})

test('payment methods share keys and normalize values', () => {
  const result = catalog.bulkUpsert('payment_methods', [
    { clave: '1', payment_type: ' Cash ' },
    { clave: '1', payment_type: 'Cash' },
    { clave: '', payment_type: 'none' },
  ], 'stetson')
  assert.equal(result.duplicatesCollapsed, 1)
  assert.equal(result.skippedEmptySku, 1)
  assert.equal(catalog.getPaymentMethods('ariat')['1'], 'Cash')
})

test('locations remain isolated by brand', () => {
  catalog.bulkUpsert('locations', [
    { store_name: 'A', oracle_location: 'OA', rep_id: 'RA', shopify_location: 'same' },
  ], 'ariat')
  catalog.bulkUpsert('locations', [
    { store_name: 'S', oracle_location: 'OS', rep_id: 'RS', shopify_location: 'SaMe' },
  ], 'stetson')
  assert.equal(catalog.getLocationByStoreName('A', 'ariat').oracle_location, 'OA')
  assert.equal(catalog.getLocationByStoreName('S', 'stetson').oracle_location, 'OS')
  assert.deepEqual(catalog.listLocations('ariat'), ['A'])
  assert.deepEqual(catalog.listLocations('stetson'), ['S'])
  assert.equal(catalog.getLocationByStoreName(' s ', 'stetson').oracle_location, 'OS')
  assert.equal(catalog.getLocationByStoreName('A', 'stetson'), null)
  assert.equal(catalog.getLocationByStoreName('a').oracle_location, 'OA')
  assert.deepEqual(catalog.listAllLocations('ariat').map(row => row.store_name), ['A'])
  assert.deepEqual(catalog.listAllLocations('stetson').map(row => row.store_name), ['S'])
})

test('reimporting one brand replaces only its locations', () => {
  const ariat = [{ store_name: 'A-old', oracle_location: 'A1', rep_id: 'A1', shopify_location: 'a-old' }]
  const stetson = [{ store_name: 'S-keep', oracle_location: 'S1', rep_id: 'S1', shopify_location: 's-keep' }]
  const replacement = [
    { store_name: 'A-new-1', oracle_location: 'A2', rep_id: 'A2', shopify_location: 'a-new-1' },
    { store_name: 'A-new-2', oracle_location: 'A3', rep_id: 'A3', shopify_location: 'a-new-2' },
  ]
  catalog.bulkUpsert('locations', ariat, 'ariat')
  catalog.bulkUpsert('locations', stetson, 'stetson')
  const result = catalog.bulkUpsert('locations', replacement, 'ariat')
  assert.equal(result.inserted, replacement.length)
  assert.deepEqual(catalog.listAllLocations('ariat').map(row => row.store_name), ['A-new-1', 'A-new-2'])
  assert.deepEqual(catalog.listAllLocations('stetson').map(row => row.store_name), ['S-keep'])
})

test('location import rejects store names equal after trim and lowercase', () => {
  assert.throws(() => catalog.bulkUpsert('locations', [
    { store_name: 'A', oracle_location: 'O1', rep_id: 'R1', shopify_location: 'S1' },
    { store_name: ' a ', oracle_location: 'O2', rep_id: 'R2', shopify_location: 'S2' },
  ], 'ariat'), catalog.DuplicateLocationsError)
})

test('location lookup uses SQLite normalization for non-ASCII names', () => {
  catalog.bulkUpsert('locations', [
    { store_name: 'Álamo', oracle_location: 'O1', rep_id: 'R1', shopify_location: 'S1' },
  ], 'ariat')
  assert.equal(catalog.getLocationByStoreName('Álamo', 'ariat').oracle_location, 'O1')
})

test('location import applies the same ASCII-only case folding as the SQLite indexes', () => {
  assert.doesNotThrow(() => catalog.bulkUpsert('locations', [
    { store_name: 'Á', oracle_location: 'O1', rep_id: 'R1', shopify_location: 'S1' },
    { store_name: 'á', oracle_location: 'O2', rep_id: 'R2', shopify_location: 'S2' },
  ], 'ariat'))
})

test('empty imports have the same zero summary for all tables', () => {
  const empty = { received: 0, skippedEmptySku: 0, duplicatesCollapsed: 0, suspiciousSku: 0, inserted: 0 }
  for (const table of ['items', 'locations', 'payment_methods']) {
    assert.deepEqual(catalog.bulkUpsert(table, [], 'ariat'), empty)
  }
})

test('ordinary SKUs are not flagged as scientific notation', () => {
  const result = catalog.bulkUpsert('items', [
    { sku: 'ABC-100', internal_id: '1' },
    { sku: '7506500000000', internal_id: '2' },
  ])
  assert.equal(result.suspiciousSku, 0)
  assert.equal(result.inserted, 2)
  assert.equal(catalog.getInternalId('ABC-100'), '1')
  assert.equal(catalog.getInternalId('7506500000000'), '2')
})

test('clearTable is removed for all catalog tables', () => {
  assert.equal('clearTable' in catalog, false)
})
