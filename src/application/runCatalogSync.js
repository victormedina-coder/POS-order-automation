import {
  buildCatalogPlan,
  assertSafePlan,
  UnsafeCatalogPlanError,
} from '../domain/catalogSyncPlan.js'
import {
  NetSuiteClient,
  NetSuiteError,
  netsuiteConfigFromEnv,
} from '../infrastructure/netsuiteClient.js'
import {
  createNetSuiteCatalogSource,
} from '../infrastructure/netsuiteCatalogSource.js'
import logger from '../lib/logger.js'

let running = false
let progress = null

export function getCatalogSyncProgress() {
  return progress === null ? null : { ...progress, elapsedMs: Date.now() - progress.startedAtMs }
}

const defaultSource = () =>
  createNetSuiteCatalogSource(
    new NetSuiteClient(netsuiteConfigFromEnv(), {
      log: event => logger.info(event, event.event),
    })
  )

function summarize(plan) {
  return {
    ambiguous: plan.ambiguousKeys.length,
    noKey: plan.noKeyItems,
    suspiciousSku: plan.suspiciousSku,
    inserts: plan.inserts.length,
    updates: plan.updates.length,
    unchanged: plan.unchanged,
    currentCount: plan.currentCount,
    threshold: plan.threshold,
    blocked: plan.blocked,
    updateSample: plan.updates.slice(0, 20),
  }
}

function errorFields(error, code, runId) {
  const fields = {
    event: 'catalog_sync_error',
    runId,
    code,
    errName: error?.name ?? 'UnknownError',
  }
  if (error instanceof NetSuiteError) {
    fields.kind = error.kind
    fields.status = error.status
  } else {
    fields.err = error
  }
  return fields
}

export async function runCatalogSync(
  { dryRun = true, actorEmail = null, approvedBy = null } = {},
  { source = null, repository = null, log = logger } = {}
) {
  if (running) return { status: 'busy' }
  running = true
  let runId = null
  let activeRepository = repository
  const mode = dryRun ? 'dry' : 'apply'

  try {
    // Importar solo en la ejecución real. Los tests con repositorio inyectado
    // no abren src/db/client.js ni la base local al importar este módulo.
    activeRepository ??= await import('../infrastructure/catalogSyncRepository.js')
    runId = activeRepository.recordRun(mode, actorEmail, approvedBy)
    progress = { runId, mode, phase: 'reading', startedAtMs: Date.now(), rowsRead: 0, totalRows: null }

    log.info(
      { event: 'catalog_sync_start', runId, mode },
      'catalog sync start'
    )

    const effectiveSource = source ?? defaultSource()
    const items = await effectiveSource.readActiveItems(page => {
      const rowsReadBeforePage = progress.rowsRead
      progress.rowsRead += page.count
      progress.totalRows = page.totalResults === null || page.totalResults === undefined
        ? null : rowsReadBeforePage + page.totalResults
      log.info({ event: 'catalog_sync_page', runId, ...page }, 'catalog sync page')
    })
    const current = activeRepository.readCurrent()
    const plan = buildCatalogPlan(items, current)
    const summary = summarize(plan)

    log.info(
      {
        event: 'catalog_sync_counts',
        runId,
        mode,
        ambiguous: summary.ambiguous,
        noKey: summary.noKey,
        suspiciousSku: summary.suspiciousSku,
        inserts: summary.inserts,
        updates: summary.updates,
        unchanged: summary.unchanged,
        blocked: summary.blocked,
      },
      'catalog sync counts'
    )

    if (dryRun) {
      activeRepository.finishRun(runId, 'ok', summary)
      log.info(
        { event: 'catalog_sync_finish', runId, mode, status: 'ok' },
        'catalog sync finish'
      )
      return { runId, status: 'ok', mode, summary }
    }

    try {
      if (!approvedBy) assertSafePlan(plan)
    } catch (error) {
      if (!(error instanceof UnsafeCatalogPlanError)) throw error
      activeRepository.finishRun(runId, 'blocked', summary, 'SAFETY_THRESHOLD')
      log.warn(
        { event: 'catalog_sync_blocked', runId, changes: error.changes, threshold: error.threshold },
        'catalog sync blocked'
      )
      return { runId, status: 'blocked', mode, summary }
    }

    // applyPlan es SQLite síncrono y bloquea el event loop; la UI usa phase para no parecer colgada.
    progress.phase = 'applying'
    activeRepository.applyPlan(runId, plan, summary)
    if (plan.updates.length > 0) {
      log.info(
        {
          event: 'catalog_sync_updates',
          runId,
          count: plan.updates.length,
          sample: plan.updates.slice(0, 20),
        },
        'catalog sync updates'
      )
    }
    log.info(
      { event: 'catalog_sync_finish', runId, mode, status: 'ok' },
      'catalog sync finish'
    )
    return { runId, status: 'ok', mode, summary }
  } catch (error) {
    const code =
      error instanceof NetSuiteError ? `NETSUITE_${error.kind}` : 'INTERNAL'
    if (runId !== null) {
      activeRepository.finishRun(runId, 'error', null, code)
    }
    log.error(errorFields(error, code, runId), 'catalog sync error')
    throw error
  } finally {
    progress = null
    running = false
  }
}
