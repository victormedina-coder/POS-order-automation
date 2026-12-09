import { listEnabledBrands } from '../config/brands.js'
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
    brands: plan.brands.map(brand => ({
      brand: brand.brand,
      inserts: brand.inserts.length,
      updates: brand.updates.length,
      unchanged: brand.unchanged,
      ambiguous: brand.ambiguous,
      noKey: brand.noKey,
      suspiciousSku: brand.suspiciousSku,
      currentCount: brand.currentCount,
      threshold: brand.threshold,
      blocked: brand.blocked,
      updateSample: brand.updates.slice(0, 20),
    })),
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
    const brands = listEnabledBrands().map(item => item.key)
    runId = activeRepository.recordRun(mode, actorEmail, approvedBy)

    log.info(
      { event: 'catalog_sync_start', runId, mode, brandCount: brands.length },
      'catalog sync start'
    )

    const effectiveSource = source ?? defaultSource()
    const items = await effectiveSource.readActiveItems(page => {
      log.info({ event: 'catalog_sync_page', runId, ...page }, 'catalog sync page')
    })
    const current = activeRepository.readCurrent(brands)
    const plan = buildCatalogPlan(items, current, brands)
    const summary = summarize(plan)

    log.info(
      {
        event: 'catalog_sync_counts',
        runId,
        mode,
        ambiguous: summary.ambiguous,
        noKey: summary.noKey,
        suspiciousSku: summary.suspiciousSku,
        brands: summary.brands.map(brand => ({
          brand: brand.brand,
          inserts: brand.inserts,
          updates: brand.updates,
          unchanged: brand.unchanged,
          blocked: brand.blocked,
        })),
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
        { event: 'catalog_sync_blocked', runId, brands: error.brands },
        'catalog sync blocked'
      )
      return { runId, status: 'blocked', mode, summary }
    }

    activeRepository.applyPlan(runId, plan, summary)
    for (const brand of plan.brands) {
      if (brand.updates.length === 0) continue
      log.info(
        {
          event: 'catalog_sync_updates',
          runId,
          brand: brand.brand,
          count: brand.updates.length,
          sample: brand.updates.slice(0, 20),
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
    running = false
  }
}
