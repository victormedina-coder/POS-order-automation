import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join, basename, dirname } from 'node:path'
import { readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'

const file = join(tmpdir(), `catalog-branded-${process.pid}-${Date.now()}.db`)
const old = new DatabaseSync(file)
old.exec(`
  CREATE TABLE catalog_items (brand TEXT NOT NULL, sku TEXT NOT NULL,
    internal_id TEXT NOT NULL, PRIMARY KEY (brand, sku));
  CREATE TABLE catalog_payment_methods (brand TEXT NOT NULL, clave TEXT NOT NULL,
    payment_type TEXT NOT NULL, PRIMARY KEY (brand, clave));
  CREATE TABLE catalog_locations (brand TEXT NOT NULL, store_name TEXT NOT NULL,
    oracle_location TEXT NOT NULL, rep_id TEXT NOT NULL, shopify_location TEXT NOT NULL);
  CREATE TABLE catalog_sync_runs (id INTEGER PRIMARY KEY AUTOINCREMENT,
    mode TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL,
    finished_at TEXT, actor_email TEXT, approved_by TEXT, summary_json TEXT, error_code TEXT);
  CREATE TABLE catalog_sync_changes (id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL REFERENCES catalog_sync_runs(id), brand TEXT NOT NULL,
    sku TEXT NOT NULL, old_internal_id TEXT, new_internal_id TEXT NOT NULL);
  INSERT INTO catalog_sync_runs (id, mode, status, started_at) VALUES (1, 'apply', 'ok', '2026-01-01');
  INSERT INTO catalog_sync_changes (run_id, brand, sku, new_internal_id) VALUES (1, 'ariat', 'OLD', '5');
  INSERT INTO catalog_items VALUES ('ariat', 'SHARED', ''), ('stetson', 'SHARED', '7'),
    ('ariat', 'CONFLICT', '1'), ('stetson', 'CONFLICT', '2'),
    ('ariat', '123.0', '10'), ('stetson', '123', '20');
  INSERT INTO catalog_payment_methods VALUES ('ariat', '1', 'A'), ('stetson', '1', 'B');
`)
old.close()
process.env.DATABASE_PATH = file
const { default: db } = await import('../src/db/client.js')
const { runMigrations } = await import('../src/db/schema.js')
const partialBackup = `${file}.catalog-global-backup.bak.tmp`
const backups = () => readdirSync(dirname(file)).filter(name =>
  name.startsWith(basename(file) + '.catalog-global-') && name.endsWith('.bak')
)

after(() => {
  db.close()
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true })
  rmSync(partialBackup, { force: true })
  for (const name of readdirSync(dirname(file))) {
    if (name.startsWith(basename(file) + '.catalog-global-') && name.endsWith('.bak')) {
      rmSync(join(dirname(file), name), { force: true })
    }
  }
  delete process.env.CATALOG_GLOBAL_ROLLBACK
})

test('failed merge is atomic and reuses one pre-global backup on retry', () => {
  db.exec('ALTER TABLE catalog_payment_methods RENAME COLUMN payment_type TO unavailable_value')
  writeFileSync(partialBackup, 'interrupted VACUUM output')
  const originalItems = db.prepare('SELECT * FROM catalog_items ORDER BY brand, sku').all().map(row => ({ ...row }))
  const originalPayments = db.prepare('SELECT * FROM catalog_payment_methods ORDER BY brand, clave').all().map(row => ({ ...row }))
  for (const attempt of [1, 2]) {
    assert.throws(() => runMigrations(), /no such column: payment_type/i)
    assert.equal(db.prepare('PRAGMA table_info(catalog_items)').all().some(col => col.name === 'brand'), true)
    assert.equal(db.prepare('PRAGMA table_info(catalog_payment_methods)').all().some(col => col.name === 'brand'), true)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%_by_brand_legacy'").get().n, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_items').get().n, 6)
    assert.deepEqual(db.prepare('SELECT * FROM catalog_items ORDER BY brand, sku').all().map(row => ({ ...row })), originalItems)
    assert.deepEqual(db.prepare('SELECT * FROM catalog_payment_methods ORDER BY brand, clave').all().map(row => ({ ...row })), originalPayments)
    assert.equal(backups().length, 1, `attempt ${attempt} must not create another backup`)
    assert.equal(existsSync(partialBackup), false, 'partial backup must be removed before retry')
  }
  db.exec('ALTER TABLE catalog_payment_methods RENAME COLUMN unavailable_value TO payment_type')
})

test('branded catalog is merged once and backup and legacy are retained', () => {
  runMigrations()
  assert.deepEqual(db.prepare('SELECT sku, internal_id FROM catalog_items ORDER BY sku').all().map(row => ({ ...row })), [
    { sku: '123', internal_id: '10' }, { sku: 'CONFLICT', internal_id: '1' },
    { sku: 'SHARED', internal_id: '7' },
  ])
  assert.equal(db.prepare("SELECT payment_type FROM catalog_payment_methods WHERE clave = '1'").get().payment_type, 'A')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_items_by_brand_legacy').get().n, 6)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_payment_methods_by_brand_legacy').get().n, 2)
  assert.equal(db.prepare('PRAGMA table_info(catalog_sync_changes)').all().find(col => col.name === 'brand').notnull, 0)
  assert.equal(db.prepare('SELECT brand FROM catalog_sync_changes WHERE sku = \'OLD\'').get().brand, 'ariat')
  assert.doesNotThrow(() => db.prepare('INSERT INTO catalog_sync_changes (run_id, brand, sku, new_internal_id) VALUES (1, NULL, \'NEW\', \'8\')').run())
  assert.equal(backups().length, 1)
  assert.doesNotThrow(() => runMigrations())
  assert.equal(backups().length, 1)
})

test('rollback restores branded data and leaves legacy tables intact', () => {
  db.prepare("INSERT INTO catalog_items VALUES ('NEW', '8')").run()
  process.env.CATALOG_GLOBAL_ROLLBACK = 'true'
  assert.throws(() => runMigrations(), /Catalog global rollback restored legacy tables/i)
  assert.equal(db.prepare('PRAGMA table_info(catalog_items)').all().some(col => col.name === 'brand'), true)
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items WHERE brand = 'stetson' AND sku = 'CONFLICT'").get().internal_id, '2')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_items_by_brand_legacy').get().n, 6)
})

test('guard rejects branded active tables with legacy present without changing data', () => {
  delete process.env.CATALOG_GLOBAL_ROLLBACK
  db.prepare("INSERT INTO catalog_items (brand, sku, internal_id) VALUES ('ariat', 'AFTER_ROLLBACK', '99')").run()
  assert.throws(() => runMigrations(), /Catalog legacy table exists while active catalog is branded; manual recovery required/i)
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'AFTER_ROLLBACK'").get().internal_id, '99')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_items_by_brand_legacy').get().n, 6)
  assert.equal(backups().length, 1)
})

test('a later migration creates a new backup and preserves the archived one', () => {
  const oldBackup = backups()[0]
  db.exec('DROP TABLE catalog_items_by_brand_legacy; DROP TABLE catalog_payment_methods_by_brand_legacy')
  runMigrations()
  const archiveNames = backups()
  assert.equal(archiveNames.length, 2)
  assert.ok(archiveNames.includes(oldBackup))
  const newBackup = archiveNames.find(name => name !== oldBackup)
  assert.match(newBackup, /\.catalog-global-backup\.\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f-]+\.bak$/)
  const first = new DatabaseSync(join(dirname(file), oldBackup))
  const second = new DatabaseSync(join(dirname(file), newBackup))
  try {
    assert.equal(first.prepare("SELECT COUNT(*) AS n FROM catalog_items WHERE sku = 'AFTER_ROLLBACK'").get().n, 0)
    assert.equal(second.prepare("SELECT COUNT(*) AS n FROM catalog_items WHERE sku = 'AFTER_ROLLBACK'").get().n, 1)
  } finally {
    first.close()
    second.close()
  }
  assert.doesNotThrow(() => runMigrations())
  assert.equal(backups().length, 2)
})

test('rollback requires both legacy tables before changing active tables', () => {
  db.exec('DROP TABLE catalog_payment_methods_by_brand_legacy')
  process.env.CATALOG_GLOBAL_ROLLBACK = 'true'
  assert.throws(() => runMigrations(), /Catalog global rollback requires both legacy tables/i)
  assert.equal(db.prepare("SELECT internal_id FROM catalog_items WHERE sku = 'AFTER_ROLLBACK'").get().internal_id, '99')
})
