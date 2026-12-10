import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'catalog-import-audit-'))
process.env.DATABASE_PATH = join(dir, 'catalog.db')
const { runMigrations } = await import('../src/db/schema.js')
const catalog = await import('../src/services/catalog.js')
const { listAudit } = await import('../src/infrastructure/catalogCrudRepository.js')
const { default: db } = await import('../src/db/client.js')
runMigrations()
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

test('import writes one summary audit record with actor, brand and bytes', () => {
  catalog.bulkUpsert('items', [{ sku: 'A', internal_id: '1' }, { sku: 'A', internal_id: '2' }, { sku: '', internal_id: '3' }], undefined, { actor: 'cli', fileBytes: 42 })
  const [entry] = listAudit({ table: 'items' }).entries
  assert.equal(entry.action, 'import')
  assert.equal(entry.actor_email, 'cli')
  assert.equal(entry.record_key, 'items')
  assert.deepEqual(entry.new_value, { received: 3, skippedEmptySku: 1, duplicatesCollapsed: 1, suspiciousSku: 0, inserted: 1, brand: null, fileBytes: 42 })
  assert.equal(listAudit({ table: 'items' }).total, 1)
})

test('locations import with repeated store or shopify location throws and keeps previous rows', () => {
  const row = (store, shopify) => ({ store_name: store, oracle_location: 'O', rep_id: 'R', shopify_location: shopify })
  catalog.bulkUpsert('locations', [row('A', 'SA')], 'ariat', { actor: 'u@x' })
  for (const rows of [[row('B', 'SB'), row('b ', 'SC')], [row('B', 'SB'), row('C', ' sb')]]) {
    assert.throws(() => catalog.bulkUpsert('locations', rows, 'ariat', { actor: 'u@x' }), catalog.DuplicateLocationsError)
  }
  assert.deepEqual(catalog.listAllLocations('ariat').map(l => l.store_name), ['A'])
  assert.equal(listAudit({ table: 'locations' }).total, 1)
})
