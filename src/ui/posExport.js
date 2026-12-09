// Función de escapado HTML para prevenir XSS almacenado y reflejado.
// Cubre los cinco caracteres especiales de HTML; null/undefined → cadena vacía.
function escapeHtml(str) {
  if (str == null) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const pad = n => String(n).padStart(2, '0')
const now = new Date()
const TODAY_STR = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}`

const MONTHS_ES    = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre']
const MONTHS_SHORT = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic']

// ════════════════════════════════════════════════════════
// CLOSE ALL POPUPS (shared)
// ════════════════════════════════════════════════════════
function closeAllPopups() {
  document.querySelectorAll('.custom-select.open, .date-picker.open')
    .forEach(el => el.classList.remove('open'))
}
document.addEventListener('click', e => {
  if (!e.target.closest('.custom-select, .date-picker')) closeAllPopups()
})

// ════════════════════════════════════════════════════════
// CUSTOM SELECT
// ════════════════════════════════════════════════════════
function csInit(id) {
  const el      = document.getElementById(id)
  const trigger = el.querySelector('.cs-trigger')
  const list    = el.querySelector('.cs-list')

  trigger.addEventListener('click', e => {
    e.stopPropagation()
    const wasOpen = el.classList.contains('open')
    closeAllPopups()
    if (!wasOpen) el.classList.add('open')
  })

  list.addEventListener('click', e => {
    const opt = e.target.closest('.cs-option')
    if (!opt) return
    csSelect(id, opt.dataset.val)
  })
}

/**
 * Popula un custom-select con opciones.
 * Retrocompatible: acepta string[] (cs-store) o {value,label}[] (cs-brand).
 * Si se pasa un string, value y label son el mismo string.
 */
function csSetOptions(id, options) {
  const list = document.querySelector(`#${id} .cs-list`)
  const normalized = options.map(opt =>
    typeof opt === 'string' ? { value: opt, label: opt } : opt
  )
  list.innerHTML = normalized.map(({ value, label }) => `
    <div class="cs-option" data-val="${escapeHtml(value)}" data-label="${escapeHtml(label)}">
      <span class="cs-check">✓</span>
      <span>${escapeHtml(label)}</span>
    </div>
  `).join('')
  if (normalized.length) csSelect(id, normalized[0].value, false)
}

/**
 * Selecciona una opción en el custom-select por su value.
 * El texto visible del trigger se toma del data-label del option (si existe),
 * así "Ariat" aparece en el trigger aunque el hidden input guarde "ariat".
 */
function csSelect(id, value, close = true) {
  let displayLabel = value
  document.querySelectorAll(`#${id} .cs-option`).forEach(opt => {
    const isSelected = opt.dataset.val === value
    opt.classList.toggle('selected', isSelected)
    if (isSelected && opt.dataset.label) displayLabel = opt.dataset.label
  })
  document.querySelector(`#${id} .cs-value`).textContent = displayLabel
  // sync hidden input (cs-store → store, cs-brand → brand)
  const hiddenId = id.replace('cs-', '')
  const hidden = document.getElementById(hiddenId)
  if (hidden) hidden.value = value
  if (close) document.getElementById(id).classList.remove('open')
}

// ════════════════════════════════════════════════════════
// CUSTOM DATE PICKER
// ════════════════════════════════════════════════════════
const dpState = {}

function dpInit(id, defaultDate) {
  const [y, m] = defaultDate.split('-').map(Number)
  dpState[id] = { year: y, month: m - 1, selected: defaultDate }

  const el = document.getElementById(id)

  el.querySelector('.dp-trigger').addEventListener('click', e => {
    e.stopPropagation()
    const wasOpen = el.classList.contains('open')
    closeAllPopups()
    if (!wasOpen) el.classList.add('open')
  })

  el.querySelector('.dp-prev').addEventListener('click', e => {
    e.stopPropagation()
    dpChangeMonth(id, -1)
  })
  el.querySelector('.dp-next').addEventListener('click', e => {
    e.stopPropagation()
    dpChangeMonth(id, 1)
  })

  el.querySelector('.dp-grid').addEventListener('click', e => {
    e.stopPropagation()
    const cell = e.target.closest('.dp-cell:not(.dp-empty)')
    if (cell) dpSelect(id, cell.dataset.date)
  })

  dpSetDisplay(id, defaultDate)
  dpRender(id)
}

function dpSetDisplay(id, dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number)
  document.querySelector(`#${id} .dp-value`).textContent =
    `${pad(d)} ${MONTHS_SHORT[m-1]} ${y}`
  // sync hidden input (dp-from → date-from, dp-to → date-to)
  const hiddenId = id.replace('dp-', 'date-')
  const hidden = document.getElementById(hiddenId)
  if (hidden) hidden.value = dateStr
}

function dpChangeMonth(id, delta) {
  const s = dpState[id]
  s.month += delta
  if (s.month > 11) { s.month = 0; s.year++ }
  if (s.month < 0)  { s.month = 11; s.year-- }
  dpRender(id)
}

function dpSelect(id, dateStr) {
  dpState[id].selected = dateStr
  dpSetDisplay(id, dateStr)
  dpRender(id)
  document.getElementById(id).classList.remove('open')
}

function dpRender(id) {
  const { year, month, selected } = dpState[id]
  document.querySelector(`#${id} .dp-month-label`).textContent =
    `${MONTHS_ES[month]} ${year}`

  const firstDow = (new Date(year, month, 1).getDay() + 6) % 7  // Mon-first
  const totalDays = new Date(year, month + 1, 0).getDate()

  const cells = []
  for (let i = 0; i < firstDow; i++) cells.push(null)
  for (let d = 1; d <= totalDays; d++) {
    const dateStr = `${year}-${pad(month+1)}-${pad(d)}`
    cells.push({ d, dateStr, isSelected: dateStr === selected, isToday: dateStr === TODAY_STR })
  }

  document.getElementById(`${id}-grid`).innerHTML = cells.map(c => {
    if (!c) return '<div class="dp-cell dp-empty"></div>'
    const cls = ['dp-cell', c.isSelected && 'selected', c.isToday && 'today'].filter(Boolean).join(' ')
    return `<div class="${cls}" data-date="${c.dateStr}">${c.d}</div>`
  }).join('')
}

// ════════════════════════════════════════════════════════
// INIT COMPONENTS
// ════════════════════════════════════════════════════════
const FIRST_OF_MONTH = `${now.getFullYear()}-${pad(now.getMonth()+1)}-01`
dpInit('dp-from', FIRST_OF_MONTH)
dpInit('dp-to',   TODAY_STR)
csInit('cs-store')
csInit('cs-brand')
csInit('cs-catalog-brand')

// ── User indicator ──
fetch('/auth/me')
  .then(r => r.ok ? r.json() : null)
  .then(user => {
    const el = document.getElementById('nav-user')
    if (!user) {
      el.innerHTML = '<span class="nav-user-dot"></span><span>Dev mode</span>'
      return
    }
    // user.picture se asigna como atributo (no interpolado en innerHTML)
    // para evitar XSS vía URLs maliciosas. user.email se escapa con escapeHtml.
    const imgHtml = user.picture
      ? (() => { const img = document.createElement('img'); img.src = user.picture; img.alt = ''; return img.outerHTML })()
      : '<span class="nav-user-dot"></span>'
    el.innerHTML = `
      ${imgHtml}
      <span>${escapeHtml(user.email)}</span>
      <a href="/auth/logout" class="nav-logout" title="Cerrar sesión"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M14 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2v-2"/><path d="M9 12h12l-3-3m0 6l3-3"/></g></svg></a>
    `
  })
  .catch(() => {})

// ── Carga de sucursales para la marca activa ──
function loadLocations(brandKey) {
  const url = '/pos-export/locations' + (brandKey ? '?brand=' + encodeURIComponent(brandKey) : '')
  fetch(url)
    .then(r => r.json())
    .then(({ locations }) => {
      if (locations.length) {
        csSetOptions('cs-store', locations)
      } else {
        document.querySelector('#cs-store .cs-value').textContent = 'Sin sucursales'
        document.querySelector('#cs-store .cs-list').innerHTML = ''
        document.getElementById('store').value = ''
      }
    })
}

// ── Brands → populate cs-brand y cs-catalog-brand, luego cargar sucursales ──
fetch('/pos-export/brands')
  .then(r => r.json())
  .then(({ brands }) => {
    if (!brands.length) {
      document.querySelector('#cs-brand .cs-value').textContent = 'Sin marcas'
      document.querySelector('#cs-catalog-brand .cs-value').textContent = 'Sin marcas'
      return
    }

    const enabledKeys  = brands.map(b => b.key)
    const brandOptions = brands.map(b => ({ value: b.key, label: b.label }))

    // ── Selector de Exportar POS ──
    const savedKey   = localStorage.getItem('pos-brand')
    const initialKey = enabledKeys.includes(savedKey) ? savedKey : brands[0].key
    csSetOptions('cs-brand', brandOptions)
    csSelect('cs-brand', initialKey, false)
    localStorage.setItem('pos-brand', initialKey)
    loadLocations(initialKey)

    // ── Selector independiente del Catálogo ──
    const savedCatalogKey   = localStorage.getItem('pos-catalog-brand')
    const initialCatalogKey = enabledKeys.includes(savedCatalogKey) ? savedCatalogKey : brands[0].key
    csSetOptions('cs-catalog-brand', brandOptions)
    csSelect('cs-catalog-brand', initialCatalogKey, false)
    localStorage.setItem('pos-catalog-brand', initialCatalogKey)
  })

// ════════════════════════════════════════════════════════
// BRAND CHANGE — recarga sucursales y limpia resultados previos
// ════════════════════════════════════════════════════════
function onBrandChange(newBrandKey) {
  localStorage.setItem('pos-brand', newBrandKey)
  // Limpia resultados previos (igual que al inicio de consultar())
  lastRows = null
  hideError()
  document.getElementById('btn-export').classList.add('hidden')
  document.getElementById('stats-row').classList.add('hidden')
  document.getElementById('results-section').classList.add('hidden')
  document.getElementById('empty-state').classList.remove('hidden')
  // Recarga sucursales con la nueva marca
  loadLocations(newBrandKey)
  // Si el catálogo ya estaba cargado, forzar recarga con la nueva marca
  catalogLoaded = false
}

// Detecta cambios de marca leyendo el data-val de la opción clickeada.
// (Se registra un segundo listener sobre .cs-list, además del de csInit que
// actualiza el hidden #brand; aquí solo reaccionamos al cambio.)
;(function watchBrandChange() {
  let prevBrandVal = document.getElementById('brand').value
  document.querySelector('#cs-brand .cs-list').addEventListener('click', e => {
    const opt = e.target.closest('.cs-option')
    if (!opt) return
    const newVal = opt.dataset.val
    if (newVal && newVal !== prevBrandVal) {
      prevBrandVal = newVal
      onBrandChange(newVal)
    }
  })
})()

// ════════════════════════════════════════════════════════
// CATALOG BRAND CHANGE — independiente del selector de Exportar POS
// ════════════════════════════════════════════════════════
;(function watchCatalogBrandChange() {
  let prevVal = document.getElementById('catalog-brand').value
  document.querySelector('#cs-catalog-brand .cs-list').addEventListener('click', e => {
    const opt = e.target.closest('.cs-option')
    if (!opt) return
    const newVal = opt.dataset.val
    if (newVal && newVal !== prevVal) {
      prevVal = newVal
      localStorage.setItem('pos-catalog-brand', newVal)
      catalogLoaded = false
      loadCatalog()
    }
  })
})()

// ════════════════════════════════════════════════════════
// APP TAB NAVIGATION
// ════════════════════════════════════════════════════════
let catalogLoaded = false

function switchTab(tab) {
  document.querySelectorAll('.nav-tab').forEach(el =>
    el.classList.toggle('active', el.dataset.tab === tab)
  )
  document.getElementById('view-export').classList.toggle('hidden', tab !== 'export')
  document.getElementById('view-catalog').classList.toggle('hidden', tab !== 'catalog')
  if (tab === 'catalog' && !catalogLoaded) loadCatalog()
}

// ════════════════════════════════════════════════════════
// RESULTS TAB SWITCHING (Pedidos / UUID)
// ════════════════════════════════════════════════════════
function switchResults(panel) {
  document.querySelectorAll('.results-tab').forEach(el =>
    el.classList.toggle('active', el.dataset.panel === panel)
  )
  document.getElementById('panel-pedidos').classList.toggle('hidden', panel !== 'pedidos')
  document.getElementById('panel-uuid').classList.toggle('hidden', panel !== 'uuid')
}

// ════════════════════════════════════════════════════════
// CATALOG
// ════════════════════════════════════════════════════════
function loadCatalog() {
  catalogLoaded = true
  const brandKey = document.getElementById('catalog-brand').value
  const bq = brandKey ? '?brand=' + encodeURIComponent(brandKey) : ''
  Promise.all([
    fetch('/catalog/items'          + bq).then(r => r.json()),
    fetch('/catalog/locations'      + bq).then(r => r.json()),
    fetch('/catalog/payment-methods'+ bq).then(r => r.json()),
  ]).then(([itemsData, locData, pmData]) => {
    renderCatalogTable('items',           itemsData.items,       ['brand', 'sku', 'internal_id'])
    renderCatalogTable('locations',       locData.locations,     ['brand', 'store_name', 'oracle_location', 'rep_id', 'shopify_location'])
    renderCatalogTable('payment-methods', pmData.paymentMethods, ['brand', 'clave', 'payment_type'])
  }).catch(err => console.error('Error cargando catálogo:', err))
}

function renderCatalogTable(id, rows, cols) {
  document.getElementById(`count-${id}`).textContent = rows?.length ?? 0
  const el = document.getElementById(`table-${id}`)
  if (!rows?.length) { el.innerHTML = '<div class="catalog-empty">Sin registros</div>'; return }
  // columnas y celdas escapadas para prevenir XSS almacenado vía datos del catálogo.
  el.innerHTML = `<table>
    <thead><tr>${cols.map(c => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${cols.map(c => `<td>${escapeHtml(row[c])}</td>`).join('')}</tr>`).join('')}</tbody>
  </table>`
}

async function clearCatalog(table) {
  const labels = { items: 'Items', locations: 'Sucursales', payment_methods: 'Métodos de pago' }
  if (!confirm(`¿Eliminar todos los registros de "${labels[table]}"?`)) return

  const brandKey = document.getElementById('catalog-brand').value
  const bq = brandKey ? `&brand=${encodeURIComponent(brandKey)}` : ''
  try {
    const res = await fetch(`/catalog/clear?table=${table}${bq}`, { method: 'DELETE', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
    const data = await res.json()
    if (data.ok) { catalogLoaded = false; loadCatalog() }
  } catch (e) {
    alert('Error al limpiar la tabla: ' + e.message)
  }
}

async function importCatalog() {
  const table     = document.getElementById('import-table').value
  const fileInput = document.getElementById('import-file')
  const statusEl  = document.getElementById('import-status')
  const btn       = document.getElementById('btn-import')
  if (!fileInput.files[0]) { statusEl.textContent = 'Selecciona un archivo CSV'; statusEl.className = 'import-status err'; return }

  btn.disabled = true; btn.innerHTML = '<div class="spinner spinner-accent"></div>'
  statusEl.textContent = ''; statusEl.className = 'import-status'
  const formData = new FormData(); formData.append('file', fileInput.files[0])

  const brandKey = document.getElementById('catalog-brand').value
  const bq = brandKey ? `&brand=${encodeURIComponent(brandKey)}` : ''
  try {
    // X-Requested-With se incluye sin Content-Type para que el navegador
    // establezca automáticamente el boundary correcto de multipart/form-data.
    const res = await fetch(`/catalog/import?table=${table}${bq}`, { method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' }, body: formData })
    const data = await res.json()
    if (data.ok) {
      const fmt = (n) => Number(n ?? 0).toLocaleString('es-MX')
      const parts = [`Recibidos: ${fmt(data.received)}`, `Insertados: ${fmt(data.inserted)}`]
      if (data.duplicatesCollapsed)  parts.push(`Duplicados colapsados: ${fmt(data.duplicatesCollapsed)}`)
      let message = `✓ ${parts.join(' · ')}`
      // No hay clase CSS dedicada de "warning" para .import-status (solo ok/err) —
      // se mantiene la clase "ok" (la importación en sí no falló) pero el texto
      // ⚠️ resalta visualmente para no pasar desapercibido. Solo se listan los
      // tipos de incidencia con conteo > 0.
      const incidencias = []
      if (data.skippedEmptySku)  incidencias.push(`${fmt(data.skippedEmptySku)} incidencias sin SKU`)
      if (data.suspiciousSku)    incidencias.push(`${fmt(data.suspiciousSku)} incidencias en notación científica`)
      if (incidencias.length > 0) {
        message += `\n⚠️ ${incidencias.join(', ')}`
      }
      statusEl.textContent = message
      statusEl.className = 'import-status ok'
      fileInput.value = ''
      catalogLoaded = false; loadCatalog()
    } else {
      statusEl.textContent = data.error ?? 'Error desconocido'
      statusEl.className = 'import-status err'
    }
  } catch (e) {
    statusEl.textContent = e.message; statusEl.className = 'import-status err'
  } finally {
    btn.disabled = false; btn.innerHTML = '↑ Importar'
  }
}

// ════════════════════════════════════════════════════════
// POS EXPORT
// ════════════════════════════════════════════════════════
let lastRows = null

function consultar() {
  const dateFrom  = document.getElementById('date-from').value
  const dateTo    = document.getElementById('date-to').value
  const storeName = document.getElementById('store').value
  const brand     = document.getElementById('brand').value || undefined
  if (!dateFrom || !dateTo || !storeName) return

  setLoading(true); hideError(); lastRows = null
  document.getElementById('btn-export').classList.add('hidden')
  document.getElementById('stats-row').classList.add('hidden')
  document.getElementById('results-section').classList.add('hidden')

  const previewPromise = fetch('/pos-export/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify({ dateFrom, dateTo, storeName, brand }),
  }).then(r => r.json())

  const uuidsPromise = fetch(
    `/pos-export/uuids?dateFrom=${dateFrom}&dateTo=${dateTo}` +
    (brand ? `&brand=${encodeURIComponent(brand)}` : '')
  ).then(r => r.json()).catch(() => ({ ok: true, uuids: {} }))

  Promise.all([previewPromise, uuidsPromise])
    .then(([result, uuidData]) => {
      setLoading(false)
      if (!result.ok) { showError(result.error); return }

      lastRows = result.rows
      renderStats(result.stats, storeName)
      renderUUIDFields(dateFrom, dateTo)

      if (uuidData.ok && uuidData.uuids) {
        for (const [date, uuid] of Object.entries(uuidData.uuids)) {
          const input = document.getElementById(`uuid-${date}`)
          if (input) input.value = uuid
        }
      }
      if (uuidData.warning) showUUIDWarning(uuidData.warning)

      renderTable(result.rows)
      document.getElementById('btn-export').classList.remove('hidden')
    })
    .catch(err => { setLoading(false); showError(err.message) })
}

function descargar() {
  if (!lastRows) return
  const dateFrom  = document.getElementById('date-from').value
  const dateTo    = document.getElementById('date-to').value
  const storeName = document.getElementById('store').value
  const brand     = document.getElementById('brand').value || undefined
  const uuids     = collectUUIDs()
  setDownloading(true)

  fetch('/pos-export/download', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify({ dateFrom, dateTo, storeName, brand, uuids }),
  })
    .then(async res => {
      setDownloading(false)
      if (!res.ok) { const d = await res.json(); showError(d.error); return }
      const blob = new Blob(['﻿' + await res.text()], { type: 'text/csv;charset=utf-8;' })
      const url  = URL.createObjectURL(blob)
      const a    = document.createElement('a')
      a.href = url
      a.download = `netsuite_${storeName.replace(/\s+/g,'_')}_${dateFrom}_${dateTo}.csv`
      a.click(); URL.revokeObjectURL(url)
    })
    .catch(err => { setDownloading(false); showError(err.message) })
}

function renderStats(stats, store) {
  // stats vienen de la API; store viene del DOM (select) pero se escapa por consistencia.
  document.getElementById('stats-row').innerHTML = `
    <div class="stat"><span class="stat-val">${escapeHtml(stats.totalOrders)}</span><span class="stat-lbl">Pedidos</span></div>
    <div class="stat"><span class="stat-val">${escapeHtml(stats.totalLines)}</span><span class="stat-lbl">Líneas</span></div>
    <div class="stat"><span class="stat-val" style="font-size:1rem;padding-top:.3rem">${escapeHtml(store)}</span><span class="stat-lbl">Sucursal</span></div>
  `
  document.getElementById('stats-row').classList.remove('hidden')
  document.getElementById('empty-state').classList.add('hidden')
}

function getDateRange(from, to) {
  const dates = []
  const cur = new Date(from + 'T12:00:00')
  const end = new Date(to   + 'T12:00:00')
  while (cur <= end) {
    dates.push(`${cur.getFullYear()}-${pad(cur.getMonth()+1)}-${pad(cur.getDate())}`)
    cur.setDate(cur.getDate() + 1)
  }
  return dates
}

function renderUUIDFields(dateFrom, dateTo) {
  document.getElementById('uuid-fields').innerHTML = getDateRange(dateFrom, dateTo).map(d => `
    <div class="uuid-row">
      <span class="uuid-date">${d}</span>
      <input class="uuid-input" type="text" id="uuid-${d}" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
    </div>
  `).join('')
}

function collectUUIDs() {
  const uuids = {}
  for (const d of getDateRange(
    document.getElementById('date-from').value,
    document.getElementById('date-to').value
  )) {
    const val = document.getElementById(`uuid-${d}`)?.value.trim()
    if (val) uuids[d] = val
  }
  return uuids
}

function renderTable(rows) {
  if (!rows.length) return
  const headers = Object.keys(rows[0])
  const preview = rows.slice(0, 50)
  const note = rows.length > 50
    ? `<div class="table-note">Mostrando 50 de ${rows.length} líneas — el CSV incluye todas</div>` : ''
  // encabezados y celdas de pedidos Shopify escapados para prevenir XSS reflejado.
  document.getElementById('table-wrap').innerHTML =
    `<table><thead><tr>${headers.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
     <tbody>${preview.map(row => `<tr>${headers.map(h => `<td>${escapeHtml(row[h])}</td>`).join('')}</tr>`).join('')}</tbody>
     </table>${note}`
  switchResults('pedidos')
  document.getElementById('results-section').classList.remove('hidden')
}

function setLoading(v) {
  const btn = document.getElementById('btn-consultar')
  btn.disabled = v; btn.innerHTML = v ? '<div class="spinner"></div>' : 'Consultar pedidos'
}
function setDownloading(v) {
  const btn = document.getElementById('btn-export')
  btn.disabled = v; btn.innerHTML = v ? '<div class="spinner spinner-accent"></div> Generando...' : '↓ Descargar CSV'
}
function showError(msg) { const el = document.getElementById('error-banner'); el.textContent = msg; el.style.display = 'block' }
function hideError() { document.getElementById('error-banner').style.display = 'none' }

function showUUIDWarning(msg) {
  let el = document.getElementById('uuid-warning')
  if (!el) {
    el = document.createElement('div')
    el.id = 'uuid-warning'
    el.style.cssText = 'font-size:.75rem;color:var(--text-muted,#888);margin-top:.25rem'
    document.getElementById('uuid-fields')?.after(el)
  }
  el.textContent = '⚠ ' + msg
}

let syncPreviewReady = false

function formatSyncSummary(summary) {
  if (!summary) return 'Sin conteos'
  const lines = [
    `Ambiguas: ${summary.ambiguous} · Sin llave: ${summary.noKey}` +
    ` · SKU sospechosos: ${summary.suspiciousSku}`,
  ]
  for (const brand of summary.brands) {
    lines.push(
      `${brand.brand}: +${brand.inserts} · actualizaciones ${brand.updates}` +
      ` · sin cambio ${brand.unchanged} · ambiguas ${brand.ambiguous}` +
      ` · sin llave ${brand.noKey}` +
      ` · sospechosos ${brand.suspiciousSku}` +
      (brand.blocked ? ' · supera umbral automático' : '')
    )
    for (const change of brand.updateSample) {
      lines.push(
        `  ${change.sku}: ${change.oldInternalId} → ${change.newInternalId}`
      )
    }
  }
  return lines.join('\n')
}

async function loadCatalogSyncStatus() {
  const element = document.getElementById('catalog-sync-status')
  try {
    const response = await fetch('/catalog/sync/status')
    if (!response.ok) throw new Error('No se pudo consultar el estado')
    const data = await response.json()
    document.getElementById('btn-sync-preview').disabled = !data.enabled
    if (!data.enabled) {
      element.textContent = 'Sincronización NetSuite desactivada'
      return
    }
    const run = data.lastRun
    element.textContent = run
      ? `Última corrida: ${run.status} · ${run.mode} · ` +
        `${run.finished_at ?? run.started_at} · ` +
        formatSyncSummary(run.summary).split('\n')[0]
      : 'Sin corridas registradas'
  } catch {
    element.textContent = 'No se pudo consultar el estado'
  }
}

async function previewCatalogSync() {
  syncPreviewReady = false
  const previewButton = document.getElementById('btn-sync-preview')
  const applyButton = document.getElementById('btn-sync-apply')
  const output = document.getElementById('catalog-sync-plan')
  previewButton.disabled = true
  applyButton.disabled = true
  output.textContent = 'Consultando NetSuite…'
  try {
    const response = await fetch('/catalog/sync/preview', {
      method: 'POST',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    })
    const data = await response.json()
    if (!response.ok || !data.ok) throw new Error(data.error ?? 'Falló la consulta')
    output.textContent = formatSyncSummary(data.summary)
    syncPreviewReady = true
    applyButton.disabled = false
    await loadCatalogSyncStatus()
  } catch (error) {
    output.textContent = error.message
    await loadCatalogSyncStatus()
  } finally {
    previewButton.disabled = false
  }
}

async function applyCatalogSync() {
  if (!syncPreviewReady) return
  if (!confirm(
    'Se volverá a consultar NetSuite y se aplicará el plan actual a todas las marcas habilitadas. ¿Aprobar esta carga?'
  )) return

  const button = document.getElementById('btn-sync-apply')
  const output = document.getElementById('catalog-sync-plan')
  button.disabled = true
  syncPreviewReady = false
  output.textContent = 'Aplicando catálogo…'
  try {
    const response = await fetch('/catalog/sync/apply', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ confirm: true }),
    })
    const data = await response.json()
    if (!response.ok || !data.ok) throw new Error(data.error ?? 'Falló la carga')
    output.textContent = `${data.status}\n${formatSyncSummary(data.summary)}`
    catalogLoaded = false
    loadCatalog()
    await loadCatalogSyncStatus()
  } catch (error) {
    output.textContent = error.message
    await loadCatalogSyncStatus()
  }
}

// ════════════════════════════════════════════════════════
// EVENT LISTENERS — registrados aquí en lugar de onclick=
// en el HTML, lo que permite endurecer la CSP eliminando
// script-src-attr: 'unsafe-inline'.
// ════════════════════════════════════════════════════════

// Nav tabs (Exportar POS / Catálogo)
document.querySelectorAll('.nav-tab').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab))
})

// Botones de resultados (Pedidos / UUID)
document.querySelectorAll('.results-tab').forEach(btn => {
  btn.addEventListener('click', () => switchResults(btn.dataset.panel))
})

// Consultar pedidos
document.getElementById('btn-consultar').addEventListener('click', consultar)

// Descargar CSV
document.getElementById('btn-export').addEventListener('click', descargar)

// Importar catálogo
document.getElementById('btn-import').addEventListener('click', importCatalog)

// Limpiar tabla (los 3 botones de papelera usan data-clear-table)
document.querySelectorAll('[data-clear-table]').forEach(btn => {
  btn.addEventListener('click', () => clearCatalog(btn.dataset.clearTable))
})

document.getElementById('btn-sync-preview')
  .addEventListener('click', previewCatalogSync)
document.getElementById('btn-sync-apply')
  .addEventListener('click', applyCatalogSync)
loadCatalogSyncStatus()
