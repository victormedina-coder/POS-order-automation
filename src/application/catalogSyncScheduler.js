import { runCatalogSync } from './runCatalogSync.js'
import { NetSuiteError } from '../infrastructure/netsuiteClient.js'
import logger from '../lib/logger.js'

export function millisecondsUntilNextSync(now = new Date()) {
  const next = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    11, 0, 0, 0
  ))
  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1)
  }
  return next.getTime() - now.getTime()
}

export function startCatalogSyncScheduler({
  run = runCatalogSync,
  clock = () => new Date(),
  schedule = setTimeout,
  log = logger,
} = {}) {
  if (process.env.NETSUITE_SYNC_ENABLED !== 'true') return null

  const tick = async () => {
    try {
      const result = await run({ dryRun: false })
      log.info(
        { event: 'catalog_sync_scheduled', status: result.status },
        'scheduled catalog sync'
      )
    } catch (error) {
      const fields = {
        event: 'catalog_sync_scheduled_error',
        errName: error?.name ?? 'UnknownError',
      }
      if (error instanceof NetSuiteError) {
        fields.kind = error.kind
        fields.status = error.status
      } else {
        fields.err = error
      }
      log.error(fields, 'scheduled catalog sync failed')
    } finally {
      const now = clock()
      schedule(
        tick,
        60_000 + millisecondsUntilNextSync(new Date(now.getTime() + 60_000))
      )
    }
  }

  return schedule(tick, millisecondsUntilNextSync(clock()))
}
