// Pestaña Auditoría e historial de corridas del sync (últimas 10).
// Requiere posExport.shared.js y posExport.catalog.js (loadCatalogTable, stateBlock) y
// posExport.sync.js (summaryTotal, formatElapsed), que se resuelven en tiempo de ejecución.

const AUDIT_PAGE_SIZE = 50
const auditState = { table: '', page: 1, total: 0 }
const AUDIT_TABLE_LABELS = { items: 'Artículos', locations: 'Sucursales', payment_methods: 'Métodos de pago' }
const AUDIT_ACTION_LABELS = { create: 'Alta', update: 'Edición', delete: 'Baja', import: 'Importación', migrate: 'Migración' }
const dash = '—'

const formatMexicoCity = iso => iso
  ? new Date(iso).toLocaleString('es-MX', { timeZone: 'America/Mexico_City' }) : dash

function describeAuditChange(entry) {
  if (entry.action === 'import') {
    const data = entry.new_value ?? {}
    return 'Recibidos ' + (data.received ?? 0) + ' · Insertados ' + (data.inserted ?? 0) +
      ' · Duplicados ' + (data.duplicatesCollapsed ?? 0) + ' · Sin SKU ' + (data.skippedEmptySku ?? 0) +
      ' · Sospechosos ' + (data.suspiciousSku ?? 0) + (data.brand ? ' · ' + data.brand : '')
  }
  const before = entry.old_value ?? {}
  const after = entry.new_value ?? {}
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
  return keys
    .filter(key => entry.action !== 'update' || before[key] !== after[key])   // edición: solo lo cambiado
    .map(key => key + ': ' + (before[key] ?? dash) + ' → ' + (after[key] ?? dash))
    .join('\n')
}

function renderAudit(data) {
  auditState.total = data.total
  document.getElementById('count-audit').textContent = data.total.toLocaleString('es-MX') + ' registros'
  const pages = Math.max(1, Math.ceil(data.total / AUDIT_PAGE_SIZE))
  document.getElementById('audit-page').textContent = 'Página ' + data.page + ' de ' + pages
  document.getElementById('audit-prev').disabled = data.page <= 1
  document.getElementById('audit-next').disabled = data.page >= pages
  const target = document.getElementById('table-audit')
  if (!data.entries.length) {
    target.innerHTML = stateBlock(auditState.table
      ? 'No hay cambios registrados para esta tabla.' : 'Todavía no hay cambios registrados.')
    return
  }
  target.innerHTML = '<table><thead><tr><th scope="col">Cuándo (CDMX)</th><th scope="col">Quién</th>' +
    '<th scope="col">Tabla</th><th scope="col">Acción</th><th scope="col">Llave</th>' +
    '<th scope="col">Antes → Después</th></tr></thead><tbody>' +
    data.entries.map(entry => '<tr><td>' + escapeHtml(formatMexicoCity(entry.occurred_at)) + '</td><td>' +
      escapeHtml(entry.actor_email) + '</td><td>' + escapeHtml(AUDIT_TABLE_LABELS[entry.table_name] ?? entry.table_name) +
      '</td><td>' + escapeHtml(AUDIT_ACTION_LABELS[entry.action] ?? entry.action) + '</td><td>' +
      escapeHtml(entry.record_key) + '</td><td class="audit-change">' + escapeHtml(describeAuditChange(entry)) +
      '</td></tr>').join('') + '</tbody></table>'
}

const loadAudit = () => loadCatalogTable('audit', '/catalog/audit?' + new URLSearchParams({
  ...(auditState.table ? { table: auditState.table } : {}), page: auditState.page, pageSize: AUDIT_PAGE_SIZE,
}), renderAudit)

catalogTabHooks.audit = loadAudit
document.getElementById('audit-table').addEventListener('change', event => {
  auditState.table = event.target.value
  auditState.page = 1
  auditState.total = 0
  loadAudit()
})
document.getElementById('audit-prev').addEventListener('click', () => {
  if (auditState.page <= 1) return
  auditState.page--
  loadAudit()
})
document.getElementById('audit-next').addEventListener('click', () => {
  if (auditState.page >= Math.max(1, Math.ceil(auditState.total / AUDIT_PAGE_SIZE))) return
  auditState.page++
  loadAudit()
})

// ── Historial de corridas del sync ───────────────────────────────────────────
let syncRunsById = new Map()

function syncRunStatus(run) {
  if (run.status === 'error' && run.error_code === 'ABANDONED') return 'Abandonada'
  const labels = { ok: 'OK', blocked: 'Bloqueada', error: 'Error', running: 'En curso' }
  return (labels[run.status] ?? run.status) + (run.status === 'error' && run.error_code ? ': ' + run.error_code : '')
}

function renderSyncRuns(runs) {
  syncRunsById = new Map(runs.map(run => [run.id, run]))
  const target = document.getElementById('table-sync-runs')
  if (!runs.length) {
    target.innerHTML = stateBlock('Aún no hay corridas registradas. Usa "Consultar plan" para hacer la primera.')
    return
  }
  target.innerHTML = '<table><thead><tr><th scope="col">Fecha (CDMX)</th><th scope="col">Tipo</th>' +
    '<th scope="col">Estado</th><th scope="col">Altas</th><th scope="col">Cambios</th>' +
    '<th scope="col">Aprobado por</th><th scope="col">Duración</th><th scope="col"><span class="sr-only">Detalle</span></th>' +
    '</tr></thead><tbody>' + runs.map(run => {
    const totals = run.summary
      ? [summaryTotal(run.summary, 'inserts'), summaryTotal(run.summary, 'updates')] : [dash, dash]
    const duration = run.finished_at ? formatElapsed(new Date(run.finished_at) - new Date(run.started_at)) : dash
    const type = (run.mode === 'apply' ? 'Aplicación' : 'Plan') + (run.actor_email === null ? ' · programada' : '')
    return '<tr><td>' + escapeHtml(formatMexicoCity(run.started_at)) + '</td><td>' + escapeHtml(type) +
      '</td><td>' + escapeHtml(syncRunStatus(run)) + '</td><td>' + totals[0] + '</td><td>' + totals[1] +
      '</td><td>' + escapeHtml(run.approved_by ?? dash) + '</td><td>' + escapeHtml(duration) + '</td>' +
      '<td><button class="btn btn-quiet" type="button" data-run-toggle="' + run.id + '" aria-expanded="false"' +
      ' aria-controls="run-detail-' + run.id + '">Ver cambios</button></td></tr>' +
      '<tr id="run-detail-' + run.id + '" class="run-detail" hidden><td colspan="8"></td></tr>'
  }).join('') + '</tbody></table>'
}

const loadSyncRuns = () => loadCatalogTable('sync-runs', '/catalog/sync/runs', data => renderSyncRuns(data.runs))

const changeLine = (sku, from, to) => '<li>' + escapeHtml(sku) + ': ' + escapeHtml(from ?? 'nuevo') + ' → ' + escapeHtml(to) + '</li>'

// Un plan (dry-run) no guarda cambios: solo conserva una muestra en su resumen.
function dryRunSample(run) {
  const entries = Array.isArray(run.summary?.brands) ? run.summary.brands : [run.summary ?? {}]
  return entries.flatMap(entry => entry.updateSample ?? [])
}

async function loadRunDetail(run, cell) {
  if (run.mode === 'dry') {
    const sample = dryRunSample(run)
    cell.innerHTML = sample.length
      ? '<p>Muestra de actualizaciones del plan (no se aplicó nada).</p><ul>' +
        sample.map(change => changeLine(change.sku, change.oldInternalId, change.newInternalId)).join('') + '</ul>'
      : stateBlock('Este plan no tiene actualizaciones de muestra.')
    return
  }
  cell.innerHTML = stateBlock('Cargando…')
  try {
    const data = await catalogResponse('/catalog/sync/runs/' + run.id + '/changes?limit=100')
    cell.innerHTML = data.changes.length
      ? (data.total > data.changes.length ? '<p>Mostrando ' + data.changes.length + ' de ' + data.total + ' cambios.</p>' : '') +
        '<ul>' + data.changes.map(change => changeLine(change.sku, change.old_internal_id, change.new_internal_id)).join('') + '</ul>'
      : stateBlock('Esta corrida no registró cambios.')
  } catch (error) {
    cell.innerHTML = stateBlock(error.message,
      '<button class="btn btn-import" type="button" data-run-retry="' + run.id + '">Reintentar</button>')
  }
}

document.getElementById('table-sync-runs').addEventListener('click', event => {
  const retry = event.target.closest('[data-run-retry]')
  const toggle = event.target.closest('[data-run-toggle]')
  const id = Number((retry ?? toggle)?.dataset[retry ? 'runRetry' : 'runToggle'])
  const run = syncRunsById.get(id)
  if (!run) return
  const row = document.getElementById('run-detail-' + id)
  const cell = row.firstElementChild
  if (retry) return loadRunDetail(run, cell)
  const open = row.hidden
  row.hidden = !open
  toggle.setAttribute('aria-expanded', String(open))
  toggle.textContent = open ? 'Ocultar cambios' : 'Ver cambios'
  if (open) loadRunDetail(run, cell)
})
