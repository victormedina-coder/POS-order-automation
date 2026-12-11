import db from './client.js'
import logger from '../lib/logger.js'

// node:sqlite es síncrono: action también. No anidar (SQLite no soporta BEGIN dentro de BEGIN).
export function withImmediateTransaction(action) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch (rollbackError) {
      logger.error({ event: 'catalog_transaction_rollback_failed', error: rollbackError.message }, 'Catalog transaction rollback failed')
    }
    throw error
  }
}
