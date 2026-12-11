// Vista Exportar POS: consulta, calidad, tabla de pedidos, UUID y descarga del CSV.
// Requiere posExport.shared.js.

let lastRows = null
let lastDiagnostics = null
let downloadAcknowledged = false
let exportLoading = false
let locationsLoading = false   // lo maneja loadLocations (main.js)
let exportQueryVersion = 0
let ordersPage = 0
const orderOverrides = new Map()   // pedido → expandido manualmente (true/false)
const ORDERS_PAGE_SIZE = 50
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isProblemRow = row => row['Internal ID'] === 'SIN_SKU'

function refreshConsultar() {
  const button = document.getElementById('btn-consultar')
  button.disabled = exportLoading || locationsLoading || !document.getElementById('store').value
  button.textContent = exportLoading ? 'Consultando…' : 'Consultar pedidos'
}

function setLoading(value) {
  exportLoading = value
  refreshConsultar()
}

function setDownloading(value) {
  const button = document.getElementById('btn-export')
  button.disabled = value
  button.textContent = value ? 'Generando…' : '↓ Descargar CSV'
}

function showUUIDWarning(message) {
  const element = document.getElementById('uuid-warning')
  element.textContent = message
  element.classList.remove('hidden')
}

function resetExportResults() {
  exportQueryVersion++
  setLoading(false)
  lastRows = null
  lastDiagnostics = null
  downloadAcknowledged = false
  ordersPage = 0
  orderOverrides.clear()
  hideError()
  for (const id of ['btn-export', 'stats-row', 'results-section', 'export-quality', 'download-warning', 'uuid-warning']) {
    document.getElementById(id).classList.add('hidden')
  }
  const empty = document.getElementById('empty-state')
  empty.textContent = 'Selecciona un periodo y consulta los pedidos'
  empty.classList.remove('hidden')
}

function exportRequest() {
  return {
    dateFrom: document.getElementById('date-from').value,
    dateTo: document.getElementById('date-to').value,
    storeName: document.getElementById('store').value,
    brand: document.getElementById('brand').value || undefined,
  }
}

function rangeDays(from, to) {
  return Math.round((new Date(to + 'T12:00:00') - new Date(from + 'T12:00:00')) / 86400000) + 1
}

async function consultar() {
  const params = exportRequest()
  if (!params.dateFrom || !params.dateTo || !params.storeName) {
    showError('Selecciona marca, sucursal y fechas antes de consultar')
    return
  }
  if (params.dateFrom > params.dateTo) {
    showError('La fecha fin debe ser igual o posterior a la fecha inicio')
    return
  }
  if (rangeDays(params.dateFrom, params.dateTo) > MAX_RANGE_DAYS) {
    showError('El periodo máximo es de ' + MAX_RANGE_DAYS + ' días. Reduce el rango y vuelve a consultar.')
    return
  }
  setLoading(true)
  const queryVersion = ++exportQueryVersion
  hideError()
  lastRows = null
  lastDiagnostics = null
  downloadAcknowledged = false
  for (const id of ['download-warning', 'uuid-warning', 'btn-export', 'stats-row', 'results-section', 'export-quality']) {
    document.getElementById(id).classList.add('hidden')
  }
  const empty = document.getElementById('empty-state')
  empty.classList.remove('hidden')
  empty.textContent = 'Consultando pedidos…'
  try {
    const [preview, uuidData] = await Promise.all([
      fetchJson('/pos-export/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify(params),
      }),
      fetchJson('/pos-export/uuids?dateFrom=' + params.dateFrom + '&dateTo=' + params.dateTo +
        (params.brand ? '&brand=' + encodeURIComponent(params.brand) : ''))
        .then(({ data }) => data)
        .catch(() => ({ ok: true, uuids: {}, warning: 'No se pudieron obtener los UUIDs de Facturama' })),
    ])
    if (queryVersion !== exportQueryVersion) return
    if (!preview.response.ok || !preview.data.ok) {
      if (preview.data.error === 'No se encontraron pedidos en este periodo') {
        empty.textContent = 'Sin pedidos en este periodo. Prueba otro rango o sucursal.'
      } else {
        showError(apiErrorMessage(preview.data, 'No se pudo consultar Shopify'))
        empty.textContent = 'La consulta no se completó'
      }
      return
    }
    const result = preview.data
    lastRows = result.rows
    lastDiagnostics = result.diagnostics
    ordersPage = 0
    orderOverrides.clear()
    renderStats(result.stats, result.rows, result.diagnostics)
    renderQuality(result.diagnostics, result.errors || [])
    renderUUIDFields(params.dateFrom, params.dateTo, uuidData.uuids || {})
    if (uuidData.warning) showUUIDWarning(uuidData.warning)
    renderTable()
    document.getElementById('btn-export').classList.remove('hidden')
    empty.classList.add('hidden')
  } catch (error) {
    if (queryVersion !== exportQueryVersion) return
    showError(error.message)
    empty.textContent = 'La consulta no se completó'
  } finally {
    if (queryVersion === exportQueryVersion) setLoading(false)
  }
}

function downloadIssues() {
  const missing = [...document.querySelectorAll('.uuid-input')]
    .filter(input => !UUID_PATTERN.test(input.value.trim())).length
  const fallback = lastDiagnostics?.linesFallback ?? (lastRows || []).filter(isProblemRow).length
  return { missing, fallback }
}

async function descargar() {
  if (!lastRows) return
  const issues = downloadIssues()
  const warning = document.getElementById('download-warning')
  if (!downloadAcknowledged && (issues.missing || issues.fallback)) {
    warning.textContent = [
      issues.missing ? issues.missing + ' UUID faltantes o con formato inválido' : '',
      issues.fallback ? issues.fallback + ' líneas SIN_SKU' : '',
    ].filter(Boolean).join(' · ') + '. Revisa los datos o pulsa Descargar de todos modos.'
    warning.classList.remove('hidden')
    document.getElementById('btn-export').textContent = 'Descargar de todos modos'
    downloadAcknowledged = true
    return
  }
  setDownloading(true)
  try {
    const params = exportRequest()
    const response = await fetch('/pos-export/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ ...params, uuids: collectUUIDs() }),
    })
    if (!response.ok) {
      const data = await response.json().catch(() => ({}))
      throwIfSessionExpired(response, data)
      throw new Error(apiErrorMessage(data, 'No se pudo descargar el CSV (HTTP ' + response.status + ')'))
    }
    const blob = new Blob(['﻿' + await response.text()], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'netsuite_' + params.storeName.replace(/[^a-zA-Z0-9_-]/g, '_') +
      '_' + params.dateFrom + '_' + params.dateTo + '.csv'
    link.click()
    // Revocar de inmediato puede cancelar la descarga en algunos navegadores.
    setTimeout(() => URL.revokeObjectURL(url), 10000)
    warning.classList.add('hidden')
    downloadAcknowledged = false
  } catch (error) {
    showError(error.message)
  } finally {
    setDownloading(false)
  }
}

// ════════════════════════════════════════════════════════
// RESUMEN Y CALIDAD
// ════════════════════════════════════════════════════════
function renderStats(stats, rows, diagnostics) {
  const total = rows.reduce((sum, row) => {
    const price = Number(row['Net Price'])
    const qty = Number(row['Item Qty'])
    return sum + (Number.isFinite(price * qty) ? price * qty : 0)
  }, 0)
  const fallback = diagnostics?.linesFallback ?? rows.filter(isProblemRow).length
  document.getElementById('stats-row').innerHTML =
    '<div class="stat"><span class="stat-val">' + escapeHtml(stats.totalOrders) + '</span><span class="stat-lbl">Pedidos</span></div>' +
    '<div class="stat"><span class="stat-val">' + escapeHtml(stats.totalLines) + '</span><span class="stat-lbl">Líneas</span></div>' +
    '<div class="stat"><span class="stat-val">' + escapeHtml(total.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })) + '</span><span class="stat-lbl">Importe neto</span></div>' +
    '<div class="stat ' + (fallback ? 'warning' : '') + '"><span class="stat-val">' + fallback + '</span><span class="stat-lbl">Líneas SIN_SKU</span></div>'
  document.getElementById('stats-row').classList.remove('hidden')
}

function renderQuality(diagnostics, errors) {
  const panel = document.getElementById('export-quality')
  panel.classList.remove('hidden')
  const fallback = diagnostics?.linesFallback || 0
  document.getElementById('quality-badge').textContent =
    ' · ' + fallback + ' líneas SIN_SKU · ' + errors.length + ' errores'
  document.getElementById('missing-skus').textContent = ''
  document.getElementById('order-errors').textContent = ''
  if (!diagnostics) {
    document.getElementById('quality-flow').textContent = 'Diagnósticos no disponibles'
    return
  }
  const excluded = diagnostics.notPos + diagnostics.wrongLocation +
    diagnostics.badStatus + diagnostics.cancelled
  document.getElementById('quality-flow').innerHTML =
    '<span><strong>' + diagnostics.fetched + '</strong> traídos de Shopify</span>' +
    '<span><strong>' + excluded + '</strong> excluidos</span>' +
    '<span><strong>' + diagnostics.matchedOrders + '</strong> exportados</span>'
  document.getElementById('quality-detail').textContent =
    'Excluidos: no POS ' + diagnostics.notPos + ', sucursal ' + diagnostics.wrongLocation +
    ', estado ' + diagnostics.badStatus + ', cancelados ' + diagnostics.cancelled +
    '. Líneas SIN_SKU: ' + fallback + '. Líneas omitidas sin SKU y precio cero: ' +
    diagnostics.skippedNoSkuZeroPrice + '. Estados excluidos: ' +
    (diagnostics.excludedByStatus || []).map(item => item.name + ' (' + item.status + ')').join(', ') +
    '. Sucursales vistas: ' + (diagnostics.locationsSeen || []).join(', ')
  document.getElementById('missing-skus').innerHTML = diagnostics.missingSkus?.length
    ? diagnostics.missingSkus.map(sku => '<li>' + escapeHtml(sku) + '</li>').join('')
    : '<li>Ninguno</li>'
  document.getElementById('order-errors').innerHTML = errors.length
    ? errors.map(error => '<li>' + escapeHtml(error.orderName) + ': ' +
      escapeHtml(error.message) + '</li>').join('')
    : '<li>Sin errores por pedido</li>'
}

// ════════════════════════════════════════════════════════
// UUID POR DÍA
// ════════════════════════════════════════════════════════
function getDateRange(from, to) {
  const dates = []
  const current = new Date(from + 'T12:00:00')
  const end = new Date(to + 'T12:00:00')
  while (current <= end && dates.length < MAX_RANGE_DAYS) {
    dates.push(current.getFullYear() + '-' + pad(current.getMonth() + 1) + '-' + pad(current.getDate()))
    current.setDate(current.getDate() + 1)
  }
  return dates
}

function renderUUIDFields(dateFrom, dateTo, uuids) {
  document.getElementById('uuid-fields').innerHTML = getDateRange(dateFrom, dateTo).map(date => {
    const uuid = uuids[date] || ''
    return '<div class="uuid-row"><label class="uuid-date" for="uuid-' + date + '">' +
      date + '</label><span class="uuid-state" id="uuid-state-' + date + '">' +
      (uuid ? 'Facturama' : 'Falta') + '</span><input class="uuid-input" type="text" id="uuid-' +
      date + '" data-prefilled="' + (uuid ? 'true' : 'false') +
      '" pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}" value="' +
      escapeHtml(uuid) + '" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" aria-describedby="uuid-state-' +
      date + '"></div>'
  }).join('')
  updateUUIDStates()
}

function updateUUIDStates() {
  let missing = 0
  const inputs = document.querySelectorAll('.uuid-input')
  for (const input of inputs) {
    const state = document.getElementById('uuid-state-' + input.id.slice(5))
    if (!input.value.trim()) {
      state.textContent = 'Falta'
      missing++
    } else if (!UUID_PATTERN.test(input.value.trim())) {
      state.textContent = 'Formato inválido'
      missing++
    } else {
      state.textContent = input.dataset.prefilled === 'true' ? 'Facturama' : 'Capturado'
    }
  }
  document.getElementById('uuid-count').textContent = missing + ' de ' + inputs.length + ' pendientes'
  const badge = document.getElementById('uuid-tab-badge')
  badge.textContent = missing ? ' · ' + missing + ' pendientes' : ' · completos'
  badge.classList.toggle('ok', missing === 0)
  downloadAcknowledged = false
  document.getElementById('download-warning').classList.add('hidden')
  document.getElementById('btn-export').textContent = '↓ Descargar CSV'
}

function collectUUIDs() {
  const uuids = {}
  for (const input of document.querySelectorAll('.uuid-input')) {
    const value = input.value.trim()
    if (UUID_PATTERN.test(value)) uuids[input.id.slice(5)] = value
  }
  return uuids
}

// ════════════════════════════════════════════════════════
// TABLA DE PEDIDOS (paginada; agrupa ANTES de paginar)
// ════════════════════════════════════════════════════════
function switchResults(panel) {
  document.querySelectorAll('.results-tab').forEach(el => {
    const selected = el.dataset.panel === panel
    el.classList.toggle('active', selected)
    el.setAttribute('aria-selected', String(selected))
    el.tabIndex = selected ? 0 : -1
  })
  document.getElementById('panel-pedidos').classList.toggle('hidden', panel !== 'pedidos')
  document.getElementById('panel-uuid').classList.toggle('hidden', panel !== 'uuid')
}

function groupByOrder(rows) {
  const groups = new Map()
  for (const row of rows) {
    const order = row['Order Number']
    if (!groups.has(order)) groups.set(order, [])
    groups.get(order).push(row)
  }
  return [...groups]
}

function renderTable() {
  if (!lastRows) return
  const problemsOnly = document.getElementById('only-problems').checked
  const grouped = document.getElementById('group-orders').checked
  const matching = problemsOnly ? lastRows.filter(isProblemRow) : lastRows
  const columns = Object.keys(lastRows[0] || {})
  // Unidad de paginación: pedido (agrupado) o línea.
  const units = grouped ? groupByOrder(matching) : matching
  const pages = Math.max(1, Math.ceil(units.length / ORDERS_PAGE_SIZE))
  ordersPage = Math.min(ordersPage, pages - 1)
  const start = ordersPage * ORDERS_PAGE_SIZE
  const slice = units.slice(start, start + ORDERS_PAGE_SIZE)
  const rowHtml = row => '<tr class="' + (isProblemRow(row) ? 'problem-row' : '') +
    '">' + columns.map(column => '<td>' + escapeHtml(row[column]) + '</td>').join('') + '</tr>'
  // Con "Solo con problemas" todo grupo contiene SIN_SKU → expandido por defecto.
  const isExpanded = order => orderOverrides.has(order) ? orderOverrides.get(order) : problemsOnly
  const groupHtml = ([order, items]) => {
    const open = isExpanded(order)
    const problems = items.filter(isProblemRow).length
    return '<tr class="group-row"><td colspan="' + columns.length + '"><button type="button" data-order="' +
      escapeHtml(order) + '" aria-expanded="' + open + '">' + (open ? '▾ ' : '▸ ') +
      escapeHtml(order) + ' · ' + items.length + ' líneas' +
      (problems && !problemsOnly ? ' · ' + problems + ' SIN_SKU' : '') + '</button></td></tr>' +
      (open ? items.map(rowHtml).join('') : '')
  }
  const body = slice.map(grouped ? groupHtml : rowHtml).join('')
  const filterNote = problemsOnly ? ' con problemas' : ''
  const range = slice.length ? (start + 1) + '–' + (start + slice.length) : '0'
  const note = grouped
    ? 'Mostrando pedidos ' + range + ' de ' + units.length + filterNote + ' (' + matching.length + ' líneas)'
    : 'Mostrando ' + range + ' de ' + units.length + ' líneas' + filterNote
  document.getElementById('table-wrap').innerHTML =
    '<table><thead><tr>' + columns.map(column => '<th scope="col">' +
      escapeHtml(column) + '</th>').join('') + '</tr></thead><tbody>' +
    (body || '<tr><td colspan="' + columns.length + '">Sin líneas en este filtro</td></tr>') +
    '</tbody></table><div class="table-note">' + note + ' · el CSV incluye todas</div>'
  document.getElementById('orders-pager').classList.toggle('hidden', pages === 1)
  document.getElementById('orders-page').textContent = 'Página ' + (ordersPage + 1) + ' de ' + pages
  document.getElementById('orders-prev').disabled = ordersPage === 0
  document.getElementById('orders-next').disabled = ordersPage >= pages - 1
  switchResults('pedidos')
  document.getElementById('results-section').classList.remove('hidden')
}

// ════════════════════════════════════════════════════════
// EVENTOS DE LA VISTA
// ════════════════════════════════════════════════════════
document.querySelectorAll('.results-tab').forEach(btn => {
  btn.addEventListener('click', () => switchResults(btn.dataset.panel))
})
bindTabKeys('.results-tab', tab => switchResults(tab.dataset.panel))
document.getElementById('btn-consultar').addEventListener('click', consultar)
document.getElementById('btn-export').addEventListener('click', descargar)

document.querySelectorAll('.range-shortcuts [data-range]').forEach(button => {
  button.addEventListener('click', () => {
    const today = new Date()
    const localDate = date => date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    let from
    let to
    if (button.dataset.range === 'yesterday') {
      from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
      to = from
    } else if (button.dataset.range === 'week') {
      from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (today.getDay() + 6) % 7)
      to = today
    } else {
      from = new Date(today.getFullYear(), today.getMonth() - 1, 1)
      to = new Date(today.getFullYear(), today.getMonth(), 0)
    }
    dpSelect('dp-from', localDate(from))
    dpSelect('dp-to', localDate(to))
  })
})

document.getElementById('only-problems').addEventListener('change', () => {
  ordersPage = 0
  orderOverrides.clear()   // vuelve a aplicar el expandido por defecto
  renderTable()
})
document.getElementById('group-orders').addEventListener('change', () => {
  ordersPage = 0
  renderTable()
})
document.getElementById('orders-prev').addEventListener('click', () => { ordersPage--; renderTable() })
document.getElementById('orders-next').addEventListener('click', () => { ordersPage++; renderTable() })
document.getElementById('table-wrap').addEventListener('click', event => {
  const button = event.target.closest('[data-order]')
  if (!button) return
  const order = button.dataset.order
  orderOverrides.set(order, button.getAttribute('aria-expanded') !== 'true')
  renderTable()
  document.querySelector('[data-order="' + CSS.escape(order) + '"]')?.focus()
})
document.getElementById('uuid-fields').addEventListener('input', event => {
  if (event.target.classList.contains('uuid-input')) {
    event.target.dataset.prefilled = 'false'
    updateUUIDStates()
  }
})
