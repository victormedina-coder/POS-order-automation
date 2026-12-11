// Pestaña Sync NetSuite: estado, plan (dry-run), aprobación y barra de progreso.
// Requiere posExport.shared.js, posExport.catalog.js (loadItems) y posExport.audit.js (loadSyncRuns).

const SYNC_POLL_MS = 2000
const SYNC_POLL_MAX_FAILURES = 5

let syncPreviewReady = false
let syncTimer = null
let syncRequestPending = false
let syncProgressObserved = false
let syncStatusVersion = 0
let syncPollFailures = 0
let announcedPhase = null
// applyPlan (SQLite síncrono) bloquea el servidor: /catalog/sync/status no responde mientras
// aplica, así que el cliente NO puede ver phase='applying'. Lo infiere de lo que sí sabe.
const SYNC_STALL_MS = 4000
let syncMode = null              // 'preview' | 'apply' (lo que pulsó este cliente)
let statusInFlightSince = null
let syncWatchdog = null
let lastSyncProgress = null

function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return Math.floor(seconds / 60) + 'm ' + pad(seconds % 60) + 's'
}

// El resumen puede venir en forma NUEVA (plana) o VIEJA (con brands[]); se muestran ambas.
function formatSyncSummary(summary) {
  if (!summary) return 'Sin conteos'
  const lines = []
  if (summary.ambiguous != null || summary.noKey != null || summary.suspiciousSku != null) {
    lines.push(`Ambiguas: ${summary.ambiguous ?? 0} · Sin llave: ${summary.noKey ?? 0}` +
      ` · SKU sospechosos: ${summary.suspiciousSku ?? 0}`)
  }
  const entries = Array.isArray(summary.brands) ? summary.brands : [summary]
  for (const brand of entries) {
    lines.push(
      `${brand.brand ? `${brand.brand}: ` : ''}+${brand.inserts ?? 0} · actualizaciones ${brand.updates ?? 0}` +
      ` · sin cambio ${brand.unchanged ?? 0} · ambiguas ${brand.ambiguous ?? 0}` +
      ` · sin llave ${brand.noKey ?? 0}` +
      ` · sospechosos ${brand.suspiciousSku ?? 0}` +
      (brand.threshold != null ? ` · umbral ${brand.threshold}` : '') +
      (brand.blocked ? ' · bloqueado por umbral automático' : '')
    )
    for (const change of brand.updateSample ?? []) {
      lines.push(`  ${change.sku}: ${change.oldInternalId} → ${change.newInternalId}`)
    }
  }
  return lines.join('\n')
}

// Suma un conteo del resumen; la forma vieja (brands[]) suma todas las marcas.
function summaryTotal(summary, key) {
  const entries = Array.isArray(summary.brands) ? summary.brands : [summary]
  return entries.reduce((sum, entry) => sum + (entry[key] ?? 0), 0)
}

// Una línea para "Última corrida": forma vieja → total de todas las marcas.
function formatLastRunSummary(summary) {
  if (!summary) return 'Sin conteos'
  const total = key => summaryTotal(summary, key)
  return `+${total('inserts')} · actualizaciones ${total('updates')} · sin cambio ${total('unchanged')}` +
    ` · ambiguas ${total('ambiguous')} · sin llave ${total('noKey')}` +
    (Array.isArray(summary.brands) ? ` · total de ${summary.brands.length} marcas (corrida anterior)` : '')
}

// Canal único de anuncios para lectores de pantalla: inicio, cambio de fase, fin y error.
function announceSync(message) {
  document.getElementById('sync-announce').textContent = message
}

function syncButtons(enabled, active) {
  document.getElementById('btn-sync-preview').disabled = !enabled || active
  document.getElementById('btn-sync-apply').disabled = !enabled || active || !syncPreviewReady
}

function setSyncHint(message) {
  const hint = document.getElementById('sync-hint')
  hint.textContent = message
  hint.classList.toggle('hidden', !message)
}

function showSyncProgress(progress) {
  const box = document.getElementById('sync-progress')
  const bar = document.getElementById('sync-progress-bar')
  const label = document.getElementById('sync-progress-label')
  box.classList.remove('hidden')
  const indeterminate = () => { bar.removeAttribute('value'); bar.removeAttribute('max') }
  lastSyncProgress = progress
  const stalled = syncRequestPending && statusInFlightSince !== null &&
    Date.now() - statusInFlightSince > SYNC_STALL_MS
  const total = progress?.totalRows
  const applying = syncMode === 'apply' && (stalled || progress?.phase === 'applying' ||
    (total > 0 && progress.rowsRead >= total))
  if (applying) {
    // La barra no avanza mientras aplica; el texto evita que parezca un cuelgue.
    // Sin total conocido no se puede afirmar la fase: "Procesando…".
    const known = progress && (total !== null || progress.phase === 'applying')
    label.textContent = known ? 'Aplicando cambios…' : 'Procesando…'
    indeterminate()
    if (announcedPhase !== 'applying') {
      announcedPhase = 'applying'
      announceSync(known ? 'Aplicando cambios en el catálogo' : 'Procesando')
    }
    return
  }
  if (!progress) {
    indeterminate()
    label.textContent = syncRequestPending ? 'Consultando NetSuite…' : ''
    return
  }
  if (announcedPhase !== 'reading') {
    announcedPhase = 'reading'
    announceSync('Leyendo artículos de NetSuite')
  }
  label.textContent = progress.rowsRead.toLocaleString('es-MX') + ' / ' +
    (total === null ? '—' : total.toLocaleString('es-MX')) +
    ' filas · ' + formatElapsed(progress.elapsedMs)
  if (total === null || total === 0) {
    indeterminate()
  } else {
    bar.max = total
    bar.value = Math.min(progress.rowsRead, total)
  }
}

function scheduleSyncPoll() {
  if (syncTimer !== null || syncPollFailures >= SYNC_POLL_MAX_FAILURES) return
  syncTimer = setTimeout(async () => {
    syncTimer = null
    const progress = await loadCatalogSyncStatus()
    if (progress || syncRequestPending) scheduleSyncPoll()
  }, SYNC_POLL_MS)
}

/** Devuelve el progreso (null si no hay), o undefined si otra consulta más reciente lo reemplazó. */
async function loadCatalogSyncStatus() {
  const version = ++syncStatusVersion
  const status = document.getElementById('catalog-sync-status')
  statusInFlightSince = Date.now()
  try {
    const { response, data } = await fetchJson('/catalog/sync/status')
    if (version !== syncStatusVersion) return undefined
    if (!response.ok) throw new Error('No se pudo consultar el estado')
    syncPollFailures = 0
    document.getElementById('sync-enabled').textContent = data.enabled ? 'Habilitado' : 'Deshabilitado'
    setSyncHint(data.enabled ? '' :
      'La sincronización está deshabilitada en el servidor (NETSUITE_SYNC_ENABLED): no se puede consultar ni aplicar el plan.')
    syncButtons(data.enabled, Boolean(data.progress) || syncRequestPending)
    const run = data.lastRun
    if (run) {
      const duration = run.finished_at && run.started_at
        ? formatElapsed(new Date(run.finished_at) - new Date(run.started_at))
        : 'sin duración'
      status.textContent = run.status + ' · ' + run.mode + ' · ' +
        new Date(run.finished_at || run.started_at).toLocaleString('es-MX', { timeZone: 'America/Mexico_City' }) +
        ' · ' + duration + ' · ' + formatLastRunSummary(run.summary)
    } else {
      status.textContent = 'Sin corridas registradas'
    }
    if (data.progress) {
      syncProgressObserved = true
      showSyncProgress(data.progress)
      scheduleSyncPoll()
    } else if (!syncRequestPending) {
      if (syncProgressObserved) announceSync('Sincronización terminada')
      syncProgressObserved = false
      announcedPhase = null
      document.getElementById('sync-progress').classList.add('hidden')
      if (syncTimer !== null) {
        clearTimeout(syncTimer)
        syncTimer = null
      }
    }
    return data.progress
  } catch (error) {
    if (version !== syncStatusVersion) return undefined
    syncPollFailures++
    syncButtons(false, true)
    if (syncPollFailures >= SYNC_POLL_MAX_FAILURES) {
      const message = 'No se pudo consultar el estado tras ' + SYNC_POLL_MAX_FAILURES +
        ' intentos. Recarga la página para reintentar.'
      status.textContent = message
      announceSync('Error: ' + message)
      syncProgressObserved = false
      return null
    }
    status.textContent = error.message + ' (reintentando)'
    return syncProgressObserved || syncRequestPending ? {} : null
  } finally {
    if (version === syncStatusVersion) statusInFlightSince = null
  }
}

function beginSyncRun(mode, outputText, announcement) {
  syncMode = mode
  syncWatchdog = setInterval(() => { if (syncRequestPending) showSyncProgress(lastSyncProgress) }, 1000)
  syncPreviewReady = false
  syncRequestPending = true
  syncButtons(true, true)
  document.getElementById('catalog-sync-plan').textContent = outputText
  announcedPhase = null
  announceSync(announcement)
  showSyncProgress(null)
  scheduleSyncPoll()
}

async function endSyncRun(announcement) {
  clearInterval(syncWatchdog)
  syncWatchdog = null
  syncMode = null
  lastSyncProgress = null
  syncRequestPending = false
  syncProgressObserved = false
  announcedPhase = null
  announceSync(announcement)
  await Promise.all([loadCatalogSyncStatus(), loadSyncRuns()])
}

async function previewCatalogSync() {
  beginSyncRun('preview', 'Consultando plan…', 'Consulta del plan iniciada')
  const output = document.getElementById('catalog-sync-plan')
  let result
  try {
    const { response, data } = await fetchJson('/catalog/sync/preview', {
      method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' },
    })
    if (!response.ok || !data.ok) throw new Error(apiErrorMessage(data, 'Falló la consulta'))
    output.textContent = formatSyncSummary(data.summary)
    syncPreviewReady = true
    result = 'Plan listo para revisar'
  } catch (error) {
    output.textContent = error.message
    result = 'Error en la consulta del plan: ' + error.message
  } finally {
    await endSyncRun(result ?? 'Consulta del plan terminada')
  }
}

async function applyCatalogSync() {
  if (!syncPreviewReady) return
  if (!confirm('Se volverá a consultar NetSuite y se aplicará el plan al catálogo global. ¿Aprobar esta carga?')) return
  beginSyncRun('apply', 'Aplicando catálogo…', 'Aplicación del catálogo iniciada')
  const output = document.getElementById('catalog-sync-plan')
  let result
  try {
    const { response, data } = await fetchJson('/catalog/sync/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ confirm: true }),
    })
    if (!response.ok || !data.ok) throw new Error(apiErrorMessage(data, 'Falló la carga'))
    output.textContent = data.status + '\n' + formatSyncSummary(data.summary)
    result = 'Aplicación terminada: ' + data.status
    // El sync solo toca Artículos; Sucursales y Métodos de pago no se recargan.
    if (data.status === 'ok') await loadItems()
  } catch (error) {
    output.textContent = error.message
    result = 'Error al aplicar el catálogo: ' + error.message
  } finally {
    await endSyncRun(result ?? 'Aplicación terminada')
  }
}

document.getElementById('btn-sync-preview').addEventListener('click', previewCatalogSync)
document.getElementById('btn-sync-apply').addEventListener('click', applyCatalogSync)
