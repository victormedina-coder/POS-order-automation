import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rmSync } from 'node:fs'

const file = join(tmpdir(), `catalog-prebrand-${process.pid}-${Date.now()}.db`)
const old = new DatabaseSync(file)
old.exec(`
  CREATE TABLE catalog_items (sku TEXT NOT NULL PRIMARY KEY, internal_id TEXT NOT NULL);
  CREATE TABLE catalog_payment_methods (clave TEXT NOT NULL PRIMARY KEY, payment_type TEXT NOT NULL);
  CREATE TABLE catalog_locations (store_name TEXT NOT NULL, oracle_location TEXT NOT NULL,
    rep_id TEXT NOT NULL, shopify_location TEXT NOT NULL);
  INSERT INTO catalog_items VALUES ('OLD', '7');
  INSERT INTO catalog_payment_methods VALUES ('1', 'Cash');
  INSERT INTO catalog_locations VALUES ('Store', 'Oracle', 'Rep', 'Shopify');
`)
old.close()
process.env.DATABASE_PATH = file
const { default: db } = await import('../src/db/client.js')
const { runMigrations } = await import('../src/db/schema.js')

after(() => {
  db.close()
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true })
})

test('pre-brand tables stay global; locations receive brand', () => {
  runMigrations()
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'OLD'").get().internal_id, '7')
  assert.equal(db.prepare("SELECT payment_type FROM catalog_payment_methods WHERE clave = '1'").get().payment_type, 'Cash')
  assert.equal(db.prepare('PRAGMA table_info(catalog_items)').all().some(col => col.name === 'brand'), false)
  assert.equal(db.prepare('PRAGMA table_info(catalog_locations)').all().some(col => col.name === 'brand'), true)
  assert.equal(db.prepare("SELECT brand FROM catalog_locations WHERE store_name = 'Store'").get().brand, 'ariat')
  assert.doesNotThrow(() => runMigrations())
})
