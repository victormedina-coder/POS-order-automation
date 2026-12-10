import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { existsSync, renameSync, rmSync } from 'node:fs'
import db from './client.js'
import { withImmediateTransaction } from './transaction.js'
import { listBrands } from '../config/brands.js'
import { mergeCatalogRows } from '../domain/catalogGlobalMerge.js'
import logger from '../lib/logger.js'
import { remigrateGlobalCatalog } from './catalogRemigrate.js'

const GLOBAL_TABLES = [
  { name: 'catalog_items', key: 'sku', value: 'internal_id' },
  { name: 'catalog_payment_methods', key: 'clave', value: 'payment_type' },
]

function tableExists(name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
}

function hasBrandColumn(name) {
  return db.prepare(`PRAGMA table_info(${name})`).all().some(column => column.name === 'brand')
}

function backupCatalog(forceNew = false) {
  const databasePath = path.resolve(process.env.DATABASE_PATH ?? './data/catalog.db')
  const backupPath = `${databasePath}.catalog-global-backup.bak`
  const temporaryPath = `${backupPath}.tmp`
  rmSync(temporaryPath, { force: true })
  if (forceNew && existsSync(backupPath)) {
    const archivedPath = archiveCatalogBackup(backupPath)
    logger.warn({ event: 'catalog_global_pending_backup_archived', backupPath: archivedPath }, 'Pending catalog backup archived before fresh backup')
  }
  if (!existsSync(backupPath)) {
    try {
      db.prepare('VACUUM INTO ?').run(temporaryPath)
      renameSync(temporaryPath, backupPath)
    } catch (error) {
      rmSync(temporaryPath, { force: true })
      throw error
    }
  }
  return backupPath
}

function archiveCatalogBackup(backupPath) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const archivePath = `${backupPath.slice(0, -4)}.${timestamp}-${randomUUID()}.bak`
  renameSync(backupPath, archivePath)
  return archivePath
}

function migrateGlobalTable({ name, key, value }, priorities) {
  if (!hasBrandColumn(name)) return { table: name, rows: 0, conflicts: 0, sample: [] }
  const legacy = `${name}_by_brand_legacy`
  const source = db.prepare(`SELECT brand, ${key}, ${value} FROM ${name}`).all()
  const merged = mergeCatalogRows(source, key, value, priorities)
  db.exec(`ALTER TABLE ${name} RENAME TO ${legacy}`)
  db.exec(`CREATE TABLE ${name} (${key} TEXT NOT NULL PRIMARY KEY, ${value} TEXT NOT NULL)`)
  const insert = db.prepare(`INSERT INTO ${name} (${key}, ${value}) VALUES (?, ?)`)
  for (const row of merged.rows) insert.run(row[key], row[value])
  return {
    table: name,
    sourceRows: source.length,
    rows: merged.rows.length,
    conflicts: merged.conflicts.length,
    sample: merged.conflicts.slice(0, 20),
  }
}

function restoreLegacyTables() {
  const available = GLOBAL_TABLES.filter(({ name }) => tableExists(`${name}_by_brand_legacy`))
  if (available.length !== GLOBAL_TABLES.length) {
    throw new Error('[schema] Catalog global rollback requires both legacy tables')
  }
  withImmediateTransaction(() => {
    for (const { name, key, value } of available) {
      const legacy = `${name}_by_brand_legacy`
      db.exec(`DROP TABLE ${name}`)
      db.exec(`CREATE TABLE ${name} (brand TEXT NOT NULL DEFAULT 'ariat', ${key} TEXT NOT NULL, ${value} TEXT NOT NULL, PRIMARY KEY (brand, ${key}))`)
      db.exec(`INSERT INTO ${name} (brand, ${key}, ${value}) SELECT brand, ${key}, ${value} FROM ${legacy}`)
    }
  })
  logger.warn({ event: 'catalog_global_rollback', tables: available.map(table => table.name) }, 'Catalog legacy tables restored')
  throw new Error('[schema] Catalog global rollback restored legacy tables; deploy the prior code and remove CATALOG_GLOBAL_ROLLBACK')
}

function migrateGlobalCatalog() {
  if (process.env.CATALOG_GLOBAL_REMIGRATE === 'true' && remigrateGlobalCatalog({
    tables: GLOBAL_TABLES, hasBrandColumn, tableExists, backupCatalog, archiveCatalogBackup, migrateGlobalTable,
  })) return
  const branded = GLOBAL_TABLES.filter(({ name }) => hasBrandColumn(name))
  if (branded.length === 0) return
  if (GLOBAL_TABLES.some(({ name }) => tableExists(`${name}_by_brand_legacy`))) {
    throw new Error('[schema] Catalog legacy table exists while active catalog is branded; manual recovery required: CATALOG_GLOBAL_REMIGRATE=true creates a fresh backup, discards *_by_brand_legacy, remigrates from the current branded tables; remove the flag afterward')
  }
  const pendingBackupPath = backupCatalog()
  const priorities = listBrands().map(brand => brand.key)
  const { stats, backupPath } = withImmediateTransaction(() => ({
    stats: branded.map(table => migrateGlobalTable(table, priorities)),
    backupPath: archiveCatalogBackup(pendingBackupPath),
  }))
  for (const result of stats) {
    logger.info({ event: 'catalog_global_migration', backupPath, ...result }, 'Catalog table merged globally')
  }
}

const HAPPY_SOCKS = 'happy socks'
const WESTERN_BROTHERS = 'western brothers'
const LOCATION_FIELDS = ['store_name', 'oracle_location', 'rep_id', 'shopify_location']

// Happy Socks vende dentro de la tienda de WB: sus sucursales pasan a esa marca.
// No toca *_by_brand_legacy ni catalog_sync_changes.brand.
function migrateHappySocksLocations() {
  const pending = db.prepare('SELECT rowid AS id, * FROM catalog_locations WHERE brand = ? ORDER BY rowid').all(HAPPY_SOCKS)
  if (pending.length === 0) return
  const findClashes = db.prepare(`
    SELECT * FROM catalog_locations
    WHERE brand = ? AND (LOWER(TRIM(store_name)) = LOWER(TRIM(?)) OR LOWER(TRIM(shopify_location)) = LOWER(TRIM(?)))
  `)
  const move = db.prepare('UPDATE catalog_locations SET brand = ? WHERE rowid = ?')
  const drop = db.prepare('DELETE FROM catalog_locations WHERE rowid = ?')
  const stats = { moved: 0, deduped: 0, conflicts: 0 }
  const rows = []
  withImmediateTransaction(() => {
    for (const row of pending) {
      const affected = Object.fromEntries(LOCATION_FIELDS.map(field => [field, row[field]]))
      const clashes = findClashes.all(WESTERN_BROTHERS, row.store_name, row.shopify_location)
      if (clashes.length === 0) {
        move.run(WESTERN_BROTHERS, row.id)
        stats.moved++
        affected.action = 'moved'
      } else if (clashes.some(other => LOCATION_FIELDS.every(field => other[field] === row[field]))) {
        drop.run(row.id)
        stats.deduped++
        affected.action = 'deduped'
      } else {
        stats.conflicts++
        affected.action = 'conflict'
        logger.warn(
          { event: 'catalog_brand_merge_conflict', row: affected },
          'happy socks location clashes with a different western brothers location; left untouched'
        )
      }
      rows.push(affected)
    }
  })
  logger.info({ event: 'catalog_brand_merge', from: HAPPY_SOCKS, to: WESTERN_BROTHERS, ...stats, rows }, 'happy socks locations merged')
}

const LOCATION_UNIQUE_INDEXES = [
  {
    name: 'ux_catalog_locations_store_normalized',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS ux_catalog_locations_store_normalized ON catalog_locations(brand, LOWER(TRIM(store_name)))',
    duplicates: 'SELECT COUNT(*) AS n FROM (SELECT 1 FROM catalog_locations GROUP BY brand, LOWER(TRIM(store_name)) HAVING COUNT(*) > 1)',
  },
  {
    name: 'ux_catalog_locations_shopify',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS ux_catalog_locations_shopify ON catalog_locations(brand, LOWER(TRIM(shopify_location)))',
    duplicates: 'SELECT COUNT(*) AS n FROM (SELECT 1 FROM catalog_locations GROUP BY brand, LOWER(TRIM(shopify_location)) HAVING COUNT(*) > 1)',
  },
]

// Con duplicados previos NO se crea el índice (la app arranca; la validación de la API sigue dando 409).
function ensureLocationUniqueIndexes() {
  db.exec('DROP INDEX IF EXISTS ux_catalog_locations_store')
  for (const { name, sql, duplicates } of LOCATION_UNIQUE_INDEXES) {
    const groups = db.prepare(duplicates).get().n
    if (groups > 0) {
      logger.error({ event: 'catalog_locations_duplicates', index: name, groups }, 'duplicate locations: unique index not created')
      continue
    }
    db.exec(sql)
  }
}

function migrateSyncChanges() {
  if (!tableExists('catalog_sync_changes')) return
  const brand = db.prepare('PRAGMA table_info(catalog_sync_changes)').all().find(column => column.name === 'brand')
  if (!brand?.notnull) return
  withImmediateTransaction(() => {
    db.exec(`
      CREATE TABLE catalog_sync_changes_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES catalog_sync_runs(id),
        brand TEXT,
        sku TEXT NOT NULL,
        old_internal_id TEXT,
        new_internal_id TEXT NOT NULL
      );
      INSERT INTO catalog_sync_changes_new (id, run_id, brand, sku, old_internal_id, new_internal_id)
      SELECT id, run_id, brand, sku, old_internal_id, new_internal_id FROM catalog_sync_changes;
      DROP TABLE catalog_sync_changes;
      ALTER TABLE catalog_sync_changes_new RENAME TO catalog_sync_changes;
    `)
  })
}

export function runMigrations() {
  if (process.env.CATALOG_GLOBAL_ROLLBACK === 'true' && process.env.CATALOG_GLOBAL_REMIGRATE === 'true') {
    throw new Error('[schema] CATALOG_GLOBAL_ROLLBACK and CATALOG_GLOBAL_REMIGRATE cannot both be true')
  }
  if (process.env.CATALOG_GLOBAL_ROLLBACK === 'true') restoreLegacyTables()

  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_items (sku TEXT NOT NULL PRIMARY KEY, internal_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS catalog_payment_methods (clave TEXT NOT NULL PRIMARY KEY, payment_type TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS catalog_locations (
      brand TEXT NOT NULL DEFAULT 'ariat', store_name TEXT NOT NULL, oracle_location TEXT NOT NULL,
      rep_id TEXT NOT NULL, shopify_location TEXT NOT NULL
    );
  `)
  if (!hasBrandColumn('catalog_locations')) {
    db.exec("ALTER TABLE catalog_locations ADD COLUMN brand TEXT NOT NULL DEFAULT 'ariat'")
  }
  migrateGlobalCatalog()
  migrateHappySocksLocations()
  ensureLocationUniqueIndexes()

  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_sync_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mode TEXT NOT NULL CHECK (mode IN ('dry', 'apply')),
      status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'blocked', 'error')),
      started_at TEXT NOT NULL,
      finished_at TEXT,
      actor_email TEXT,
      approved_by TEXT,
      summary_json TEXT,
      error_code TEXT
    );
    CREATE TABLE IF NOT EXISTS catalog_sync_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES catalog_sync_runs(id),
      brand TEXT,
      sku TEXT NOT NULL,
      old_internal_id TEXT,
      new_internal_id TEXT NOT NULL
    );
  `)
  migrateSyncChanges()
  db.exec('CREATE INDEX IF NOT EXISTS idx_catalog_sync_changes_run ON catalog_sync_changes(run_id)')
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      occurred_at TEXT NOT NULL,
      actor_email TEXT NOT NULL,
      table_name TEXT NOT NULL CHECK (table_name IN ('items', 'locations', 'payment_methods')),
      action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'import', 'migrate')),
      record_key TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_catalog_audit_table ON catalog_audit(table_name, id DESC);
  `)
}
