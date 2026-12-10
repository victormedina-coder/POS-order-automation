import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rmSync } from 'node:fs'

const file = join(tmpdir(), `catalog-audit-${process.pid}-${Date.now()}.db`)
process.env.DATABASE_PATH = file
const { default: db } = await import('../src/db/client.js')
const { runMigrations } = await import('../src/db/schema.js')
after(() => {
  db.close()
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true })
})

const indexes = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'ux_catalog_locations_%'").all().map(r => r.name).sort()
const insertLocation = (brand, store, shopify) => db.prepare(
  "INSERT INTO catalog_locations (brand, store_name, oracle_location, rep_id, shopify_location) VALUES (?, ?, 'O', 'R', ?)"
).run(brand, store, shopify)

test('creates catalog_audit with constrained table and action', () => {
  runMigrations()
  const insert = (table, action) => db.prepare(
    "INSERT INTO catalog_audit (occurred_at, actor_email, table_name, action, record_key) VALUES ('2026-01-01T00:00:00.000Z', 'a@b', ?, ?, 'k')"
  ).run(table, action)
  assert.doesNotThrow(() => insert('items', 'create'))
  assert.throws(() => insert('other', 'create'), /CHECK/)
  assert.throws(() => insert('items', 'purge'), /CHECK/)
})

test('unique indexes reject duplicate store_name (any case) and shopify_location per brand', () => {
  assert.deepEqual(indexes(), ['ux_catalog_locations_shopify', 'ux_catalog_locations_store_normalized'])
  insertLocation('ariat', 'Centro', 'SH1')
  assert.throws(() => insertLocation('ariat', 'CENTRO', 'SH2'), /UNIQUE/)
  assert.throws(() => insertLocation('ariat', ' centro ', 'SH3'), /UNIQUE/)
  assert.throws(() => insertLocation('ariat', 'Otra', ' sh1 '), /UNIQUE/)
  assert.doesNotThrow(() => insertLocation('stetson', 'Centro', 'SH1'))
})

test('pre-existing duplicates skip the index without crashing', () => {
  db.exec('DROP INDEX ux_catalog_locations_store_normalized')
  insertLocation('ariat', 'centro', 'SH9')
  assert.doesNotThrow(() => runMigrations())
  assert.deepEqual(indexes(), ['ux_catalog_locations_shopify'])
})

test('legacy index is replaced and normalized duplicate groups remain visible', () => {
  db.prepare("DELETE FROM catalog_locations WHERE brand = 'ariat' AND store_name = 'centro'").run()
  db.exec('CREATE UNIQUE INDEX ux_catalog_locations_store ON catalog_locations(brand, store_name COLLATE NOCASE)')
  insertLocation('stetson', 'A', 'S1')
  insertLocation('stetson', 'A ', 'S2')
  assert.doesNotThrow(() => runMigrations())
  assert.deepEqual(indexes(), ['ux_catalog_locations_shopify'])
})
