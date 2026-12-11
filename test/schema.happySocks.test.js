import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join, basename, dirname } from 'node:path'
import { readdirSync, rmSync } from 'node:fs'

const file = join(tmpdir(), `catalog-happy-${process.pid}-${Date.now()}.db`)
const old = new DatabaseSync(file)
old.exec(`
  CREATE TABLE catalog_items (sku TEXT NOT NULL PRIMARY KEY, internal_id TEXT NOT NULL);
  CREATE TABLE catalog_payment_methods (clave TEXT NOT NULL PRIMARY KEY, payment_type TEXT NOT NULL);
  CREATE TABLE catalog_locations (brand TEXT NOT NULL DEFAULT 'ariat', store_name TEXT NOT NULL,
    oracle_location TEXT NOT NULL, rep_id TEXT NOT NULL, shopify_location TEXT NOT NULL);
  INSERT INTO catalog_locations VALUES
    ('western brothers', 'WB Centro', 'O1', 'R1', 'WB Centro SH'),
    ('happy socks', 'Happy Socks Kiosko', 'O2', 'R2', 'HS Kiosko'),
    ('happy socks', 'WB Centro', 'O1', 'R1', 'WB Centro SH'),
    ('happy socks', 'Otra', 'O9', 'R9', ' hs kiosko '),
    ('ariat', 'Ariat 1', 'O3', 'R3', 'A1');
`)
old.close()
process.env.DATABASE_PATH = file
const { default: db } = await import('../src/db/client.js')
const { runMigrations } = await import('../src/db/schema.js')
const { default: logger } = await import('../src/lib/logger.js')
after(() => {
  db.close()
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true })
  for (const name of readdirSync(dirname(file))) {
    if (name.startsWith(basename(file) + '.catalog-global-')) rmSync(join(dirname(file), name), { force: true })
  }
})

const rows = brand => db.prepare('SELECT store_name FROM catalog_locations WHERE brand = ? ORDER BY store_name').all(brand).map(r => r.store_name)

test('happy socks locations move to western brothers; identical dup is dropped; conflict is left alone', () => {
  const entries = []
  const info = logger.info
  const warn = logger.warn
  logger.info = data => entries.push(data)
  logger.warn = data => entries.push(data)
  try { runMigrations() } finally { logger.info = info; logger.warn = warn }
  assert.deepEqual(rows('western brothers'), ['Happy Socks Kiosko', 'WB Centro'])
  assert.deepEqual(rows('happy socks'), ['Otra'])
  assert.deepEqual(rows('ariat'), ['Ariat 1'])
  const merge = entries.find(entry => entry.event === 'catalog_brand_merge')
  const conflict = entries.find(entry => entry.event === 'catalog_brand_merge_conflict')
  assert.deepEqual(merge.rows.map(row => [row.store_name, row.oracle_location, row.rep_id, row.shopify_location, row.action]), [
    ['Happy Socks Kiosko', 'O2', 'R2', 'HS Kiosko', 'moved'],
    ['WB Centro', 'O1', 'R1', 'WB Centro SH', 'deduped'],
    ['Otra', 'O9', 'R9', ' hs kiosko ', 'conflict'],
  ])
  assert.deepEqual(conflict.row, { store_name: 'Otra', oracle_location: 'O9', rep_id: 'R9', shopify_location: ' hs kiosko ', action: 'conflict' })
})

test('migration is idempotent', () => {
  runMigrations()
  assert.deepEqual(rows('western brothers'), ['Happy Socks Kiosko', 'WB Centro'])
  assert.deepEqual(rows('happy socks'), ['Otra'])
})
