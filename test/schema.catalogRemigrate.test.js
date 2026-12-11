import { test, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { readdirSync, rmSync, readFileSync, statSync, writeFileSync } from 'node:fs'

const file = join(tmpdir(), `catalog-remigrate-${process.pid}-${Date.now()}.db`)
const old = new DatabaseSync(file)
old.exec(`
  CREATE TABLE catalog_items (brand TEXT NOT NULL, sku TEXT NOT NULL,
    internal_id TEXT NOT NULL, PRIMARY KEY (brand, sku));
  CREATE TABLE catalog_payment_methods (brand TEXT NOT NULL, clave TEXT NOT NULL,
    payment_type TEXT NOT NULL, PRIMARY KEY (brand, clave));
  INSERT INTO catalog_items VALUES ('ariat', 'SKU', '1');
  INSERT INTO catalog_payment_methods VALUES ('ariat', 'PAY', 'Cash');
`)
old.close()
process.env.DATABASE_PATH = file
const { default: db } = await import('../src/db/client.js')
const { runMigrations } = await import('../src/db/schema.js')
const backups = () => readdirSync(dirname(file)).filter(name =>
  name.startsWith(basename(file) + '.catalog-global-') && name.endsWith('.bak')
)

beforeEach(() => {
  delete process.env.CATALOG_GLOBAL_ROLLBACK
  delete process.env.CATALOG_GLOBAL_REMIGRATE
})

afterEach(() => {
  delete process.env.CATALOG_GLOBAL_ROLLBACK
  delete process.env.CATALOG_GLOBAL_REMIGRATE
})

after(() => {
  db.close()
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true })
  for (const name of backups()) rmSync(join(dirname(file), name), { force: true })
  delete process.env.CATALOG_GLOBAL_ROLLBACK
  delete process.env.CATALOG_GLOBAL_REMIGRATE
})

test('rollback then remigrate uses edited branded catalog', () => {
  runMigrations()
  const oldBackup = backups()[0]
  process.env.CATALOG_GLOBAL_ROLLBACK = 'true'
  assert.throws(() => runMigrations(), /Catalog global rollback restored legacy tables/)
  delete process.env.CATALOG_GLOBAL_ROLLBACK
  db.prepare("UPDATE catalog_items SET internal_id = '2' WHERE sku = 'SKU'").run()
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items_by_brand_legacy WHERE sku = 'SKU'").get().internal_id, '1')
  assert.throws(() => runMigrations(), /manual recovery required/)
  process.env.CATALOG_GLOBAL_REMIGRATE = 'true'
  assert.doesNotThrow(() => runMigrations())
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'SKU'").get().internal_id, '2')
  assert.equal(db.prepare('PRAGMA table_info(catalog_items)').all().some(column => column.name === 'brand'), false)
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items_by_brand_legacy WHERE sku = 'SKU'").get().internal_id, '2')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_payment_methods_by_brand_legacy').get().n, 1)
  assert.equal(backups().length, 2)
  assert.ok(backups().includes(oldBackup))
  const newBackup = new DatabaseSync(join(dirname(file), backups().find(name => name !== oldBackup)))
  try {
    assert.equal(newBackup.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'SKU'").get().internal_id, '2')
    assert.equal(newBackup.prepare('PRAGMA table_info(catalog_items)').all().some(column => column.name === 'brand'), true)
  } finally {
    newBackup.close()
  }
})

test('remigrate on an already global catalog is idempotent', () => {
  process.env.CATALOG_GLOBAL_REMIGRATE = 'true'
  const before = backups().length
  assert.doesNotThrow(() => runMigrations())
  assert.equal(backups().length, before)
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'SKU'").get().internal_id, '2')
})

test('pending backup is archived and a fresh backup contains current branded edits', () => {
  process.env.CATALOG_GLOBAL_ROLLBACK = 'true'
  assert.throws(() => runMigrations(), /Catalog global rollback restored legacy tables/)
  delete process.env.CATALOG_GLOBAL_ROLLBACK
  db.prepare("UPDATE catalog_items SET internal_id = '3' WHERE sku = 'SKU'").run()
  const before = backups()
  const marker = 'old pending backup marker'
  const pending = `${file}.catalog-global-backup.bak`
  writeFileSync(pending, marker)
  process.env.CATALOG_GLOBAL_REMIGRATE = 'true'
  assert.doesNotThrow(() => runMigrations())
  const created = backups().filter(name => !before.includes(name))
  assert.equal(created.length, 2)
  const archivedPending = created.find(name => {
    const path = join(dirname(file), name)
    return statSync(path).size === Buffer.byteLength(marker) && readFileSync(path, 'utf8') === marker
  })
  assert.ok(archivedPending, 'pending backup must be archived, not reused')
  const fresh = new DatabaseSync(join(dirname(file), created.find(name => name !== archivedPending)))
  try {
    assert.equal(fresh.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'SKU'").get().internal_id, '3')
    assert.equal(fresh.prepare('PRAGMA table_info(catalog_items)').all().some(column => column.name === 'brand'), true)
  } finally {
    fresh.close()
  }
})

test('rollback and remigrate flags together fail without changes', () => {
  process.env.CATALOG_GLOBAL_ROLLBACK = 'true'
  assert.throws(() => runMigrations(), /Catalog global rollback restored legacy tables/)
  assert.equal(db.prepare('PRAGMA table_info(catalog_items)').all().some(column => column.name === 'brand'), true)
  process.env.CATALOG_GLOBAL_REMIGRATE = 'true'
  const before = db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'SKU'").get().internal_id
  assert.throws(() => runMigrations(), /CATALOG_GLOBAL_ROLLBACK.*CATALOG_GLOBAL_REMIGRATE|CATALOG_GLOBAL_REMIGRATE.*CATALOG_GLOBAL_ROLLBACK/)
  assert.equal(db.prepare('PRAGMA table_info(catalog_items)').all().some(column => column.name === 'brand'), true)
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'SKU'").get().internal_id, before)
})

test('partial legacy state is rejected without changing active tables', () => {
  process.env.CATALOG_GLOBAL_REMIGRATE = 'true'
  db.exec('DROP TABLE catalog_payment_methods_by_brand_legacy')
  assert.throws(() => runMigrations(), /legacy.*branded=2.*legacy=1/i)
  assert.equal(db.prepare('PRAGMA table_info(catalog_items)').all().some(column => column.name === 'brand'), true)
  assert.equal(db.prepare('PRAGMA table_info(catalog_payment_methods)').all().some(column => column.name === 'brand'), true)
})

test('failed remigration rolls back dropped legacy tables and active table changes', () => {
  process.env.CATALOG_GLOBAL_REMIGRATE = 'true'
  const activeValue = db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'SKU'").get().internal_id
  db.exec('CREATE TABLE catalog_payment_methods_by_brand_legacy AS SELECT * FROM catalog_payment_methods')
  db.exec('ALTER TABLE catalog_payment_methods RENAME COLUMN payment_type TO unavailable_value')
  assert.throws(() => runMigrations(), /no such column: payment_type/i)
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'SKU'").get().internal_id, activeValue)
  assert.equal(db.prepare('PRAGMA table_info(catalog_items)').all().some(column => column.name === 'brand'), true)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%_by_brand_legacy'").get().n, 2)
})

test('one branded active table and one global active table is rejected', () => {
  process.env.CATALOG_GLOBAL_REMIGRATE = 'true'
  db.exec(`
    DROP TABLE catalog_payment_methods;
    CREATE TABLE catalog_payment_methods (clave TEXT NOT NULL PRIMARY KEY, payment_type TEXT NOT NULL);
    INSERT INTO catalog_payment_methods VALUES ('PAY', 'Cash');
  `)
  assert.throws(() => runMigrations(), /active.*branded=1.*legacy=2/i)
  assert.equal(db.prepare('PRAGMA table_info(catalog_items)').all().some(column => column.name === 'brand'), true)
  assert.equal(db.prepare('PRAGMA table_info(catalog_payment_methods)').all().some(column => column.name === 'brand'), false)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%_by_brand_legacy'").get().n, 2)
})

test('global catalog with one legacy table is already global', () => {
  db.exec(`
    DROP TABLE catalog_items;
    CREATE TABLE catalog_items (sku TEXT NOT NULL PRIMARY KEY, internal_id TEXT NOT NULL);
    INSERT INTO catalog_items VALUES ('SKU', '3');
    DROP TABLE catalog_payment_methods_by_brand_legacy;
  `)
  const backupCount = backups().length
  process.env.CATALOG_GLOBAL_REMIGRATE = 'true'
  assert.doesNotThrow(() => runMigrations())
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'SKU'").get().internal_id, '3')
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%_by_brand_legacy'").get().n, 1)
  assert.equal(backups().length, backupCount)
})

test('remigrate flag with two branded tables and no legacy runs normal migration', () => {
  db.exec(`
    DROP TABLE catalog_items;
    DROP TABLE catalog_payment_methods;
    DROP TABLE catalog_items_by_brand_legacy;
    CREATE TABLE catalog_items (brand TEXT NOT NULL, sku TEXT NOT NULL,
      internal_id TEXT NOT NULL, PRIMARY KEY (brand, sku));
    CREATE TABLE catalog_payment_methods (brand TEXT NOT NULL, clave TEXT NOT NULL,
      payment_type TEXT NOT NULL, PRIMARY KEY (brand, clave));
    INSERT INTO catalog_items VALUES ('ariat', 'SKU', '4');
    INSERT INTO catalog_payment_methods VALUES ('ariat', 'PAY', 'Cash');
  `)
  process.env.CATALOG_GLOBAL_REMIGRATE = 'true'
  assert.doesNotThrow(() => runMigrations())
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'SKU'").get().internal_id, '4')
  assert.equal(db.prepare('PRAGMA table_info(catalog_items)').all().some(column => column.name === 'brand'), false)
  assert.equal(db.prepare('PRAGMA table_info(catalog_payment_methods)').all().some(column => column.name === 'brand'), false)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%_by_brand_legacy'").get().n, 2)
})
