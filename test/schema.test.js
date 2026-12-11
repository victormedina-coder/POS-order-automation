import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join, basename, dirname } from 'node:path'
import { readdirSync, rmSync } from 'node:fs'

const file = join(tmpdir(), `catalog-fresh-${process.pid}-${Date.now()}.db`)
process.env.DATABASE_PATH = file
const { default: db } = await import('../src/db/client.js')
const { runMigrations } = await import('../src/db/schema.js')
const backups = () => readdirSync(dirname(file)).filter(name =>
  name.startsWith(basename(file) + '.catalog-global-') && name.endsWith('.bak')
)

after(() => {
  db.close()
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true })
  for (const backup of backups()) rmSync(join(dirname(file), backup), { force: true })
})

test('fresh installation creates global items and payments, branded locations', () => {
  runMigrations()
  assert.equal(backups().length, 0)
  const columns = table => db.prepare(`PRAGMA table_info(${table})`).all()
  assert.deepEqual(columns('catalog_items').map(col => col.name), ['sku', 'internal_id'])
  assert.deepEqual(columns('catalog_payment_methods').map(col => col.name), ['clave', 'payment_type'])
  assert.ok(columns('catalog_locations').some(col => col.name === 'brand'))
  assert.equal(columns('catalog_sync_changes').find(col => col.name === 'brand').notnull, 0)
  db.prepare("INSERT INTO catalog_items (sku, internal_id) VALUES ('A', '1')").run()
  assert.doesNotThrow(() => runMigrations())
  assert.equal(backups().length, 0)
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'A'").get().internal_id, '1')
})
