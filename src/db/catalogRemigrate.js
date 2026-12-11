import db from './client.js'
import { withImmediateTransaction } from './transaction.js'
import { listBrands } from '../config/brands.js'
import logger from '../lib/logger.js'

export function remigrateGlobalCatalog({ tables, hasBrandColumn, tableExists, backupCatalog, archiveCatalogBackup, migrateGlobalTable }) {
  const branded = tables.filter(({ name }) => hasBrandColumn(name))
  const legacy = tables.filter(({ name }) => tableExists(`${name}_by_brand_legacy`))

  if (branded.length === 0) {
    logger.warn(
      { event: 'catalog_global_remigration', status: 'already_global', branded: 0, legacy: legacy.length },
      'Catalog is already global; remove CATALOG_GLOBAL_REMIGRATE'
    )
    return true
  }
  if (branded.length === 1) {
    logger.error({ event: 'catalog_global_remigration', status: 'partial', branded: 1, legacy: legacy.length }, 'Partial branded catalog')
    throw new Error(`[schema] Catalog global remigration requires both active tables with brand; partial branded catalog (branded=1, legacy=${legacy.length})`)
  }
  if (legacy.length === 1) {
    logger.error({ event: 'catalog_global_remigration', status: 'partial', branded: 2, legacy: 1 }, 'Partial legacy catalog')
    throw new Error('[schema] Catalog global remigration requires both legacy tables; partial legacy catalog (branded=2, legacy=1)')
  }
  if (legacy.length === 0) return false

  const pendingBackupPath = backupCatalog(true)
  const priorities = listBrands().map(brand => brand.key)
  const { stats, backupPath } = withImmediateTransaction(() => {
    for (const { name } of tables) db.exec(`DROP TABLE ${name}_by_brand_legacy`)
    return {
      stats: tables.map(table => migrateGlobalTable(table, priorities)),
      backupPath: archiveCatalogBackup(pendingBackupPath),
    }
  })
  logger.info({
    event: 'catalog_global_remigration', backupPath,
    rows: stats.reduce((total, table) => total + table.rows, 0),
    conflicts: stats.reduce((total, table) => total + table.conflicts, 0),
    tables: stats,
  }, 'Catalog remigrated globally')
  return true
}
