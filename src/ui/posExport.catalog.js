// Vista Catálogo: listados de Artículos, Sucursales y Métodos de pago (el Sync vive en
// posExport.sync.js; altas/ediciones/bajas en posExport.crud.js; auditoría en posExport.audit.js).
// Cada tabla tiene su propio cargador: cambiar de marca o importar solo recarga lo afectado.
// Los artículos (~80k) se paginan y buscan en el servidor.

const ITEMS_PAGE_SIZE = 25
const PROTECTED_PAYMENT_KEYS = ['1', '4', '28']   // espejo de src/domain/catalogRecords.js
const PROTECTED_PAYMENT_TIP = 'Usada por el mapeo de pagos'
const catalogState = { items: [], total: 0, page: 1, q: '', locations: [], paymentMethods: [], selected: new Set() }
const catalogVersions = {}
const catalogTabHooks = {}   // pestaña → función que carga al abrirla (la registra audit.js)
let catalogLoaded = false

function switchCatalogTab(tab) {
  document.querySelectorAll('.catalog-tab').forEach(button => {
    const selected = button.dataset.catalogTab === tab
    button.setAttribute('aria-selected', String(selected))
    button.tabIndex = selected ? 0 : -1
    document.getElementById('catalog-' + button.dataset.catalogTab).hidden = !selected
  })
  document.getElementById('catalog-import').classList.add('hidden')
  document.getElementById('crud-status').textContent = ''
  catalogTabHooks[tab]?.()
}

async function catalogResponse(url) {
  const { response, data } = await fetchJson(url)
  if (!response.ok || data.ok === false) throw new Error(apiErrorMessage(data, 'No se pudo cargar el catálogo'))
  return data
}

/** Bloque de estado (cargando / vacío / error) con acciones opcionales ya escapadas. */
function stateBlock(message, actionsHtml = '') {
  return '<div class="catalog-state"><p>' + escapeHtml(message) + '</p>' +
    (actionsHtml ? '<div class="catalog-state-actions">' + actionsHtml + '</div>' : '') + '</div>'
}

/** Carga una tabla; devuelve false solo si falló (true también si otra carga la reemplazó). */
async function loadCatalogTable(id, url, onData) {
  const version = catalogVersions[id] = (catalogVersions[id] ?? 0) + 1
  const target = document.getElementById('table-' + id)
  target.innerHTML = stateBlock('Cargando…')
  try {
    const data = await catalogResponse(url)
    if (version === catalogVersions[id]) onData(data)
    return true
  } catch (error) {
    if (version !== catalogVersions[id]) return true
    target.innerHTML = stateBlock(error.message,
      '<button class="btn btn-import" type="button" data-retry="' + escapeHtml(id) + '">Reintentar</button>')
    return false
  }
}

const loadItems = () => loadCatalogTable('items', '/catalog/items?' + new URLSearchParams({
  q: catalogState.q, page: catalogState.page, pageSize: ITEMS_PAGE_SIZE,
}), data => {
  const pages = Math.max(1, Math.ceil(data.total / ITEMS_PAGE_SIZE))
  if (catalogState.page > pages) {   // se dio de baja la última fila de la última página
    catalogState.page = pages
    loadItems()
    return
  }
  catalogState.items = data.items || []
  catalogState.total = data.total
  catalogState.selected.clear()
  renderItems()
})

function loadCatalogLocations() {
  const brand = document.getElementById('catalog-brand').value
  return loadCatalogTable('locations',
    '/catalog/locations' + (brand ? '?brand=' + encodeURIComponent(brand) : ''), data => {
      catalogState.locations = data.locations || []
      renderLocations()
    })
}

const loadPaymentMethods = () => loadCatalogTable('payment-methods', '/catalog/payment-methods', data => {
  catalogState.paymentMethods = data.paymentMethods || []
  renderPaymentMethods()
})

// Carga inicial (primera vez que se abre la pestaña Catálogo).
async function loadCatalog() {
  catalogLoaded = true
  const results = await Promise.all([loadItems(), loadCatalogLocations(), loadPaymentMethods()])
  if (results.includes(false)) catalogLoaded = false   // reintenta al volver a la pestaña
}

const IMPORT_RELOAD = { items: loadItems, locations: loadCatalogLocations, payment_methods: loadPaymentMethods }
const CATALOG_RETRY = () => ({
  items: loadItems, locations: loadCatalogLocations, 'payment-methods': loadPaymentMethods,
  audit: loadAudit, 'sync-runs': loadSyncRuns,
})

const attr = (name, value) => ' data-' + name + '="' + escapeHtml(value) + '"'
const actionButton = (action, label, ariaLabel, attrs, extra = '') =>
  '<button class="btn btn-quiet" type="button" data-crud="' + action + '"' + attrs +
  ' aria-label="' + escapeHtml(ariaLabel) + '"' + extra + '>' + label + '</button>'

function emptyCta(message, newId, newLabel, table) {
  return stateBlock(message,
    '<button class="btn btn-primary" type="button" data-crud="' + newId + '">' + newLabel + '</button>' +
    '<button class="btn btn-import" type="button" data-import-table="' + table + '">Importar CSV</button>')
}

function renderRecords(id, countText, headers, rowsHtml, emptyHtml) {
  document.getElementById('count-' + id).textContent = countText
  const target = document.getElementById('table-' + id)
  target.innerHTML = rowsHtml
    ? '<table><thead><tr>' + headers.join('') + '</tr></thead><tbody>' + rowsHtml + '</tbody></table>'
    : emptyHtml
}

const th = label => '<th scope="col">' + label + '</th>'
const thActions = th('<span class="sr-only">Acciones</span>')

function renderItems() {
  const { items, total, q } = catalogState
  const pages = Math.max(1, Math.ceil(total / ITEMS_PAGE_SIZE))
  const rows = items.map(row =>
    '<tr><td class="col-check"><input type="checkbox"' + attr('select-sku', row.sku) +
    ' aria-label="Seleccionar ' + escapeHtml(row.sku) + '"' + (catalogState.selected.has(row.sku) ? ' checked' : '') + '></td>' +
    '<td>' + escapeHtml(row.sku) + '</td><td>' + escapeHtml(row.internal_id) + '</td>' +
    '<td class="col-actions">' +
    actionButton('item-edit', 'Editar', 'Editar ' + row.sku, attr('sku', row.sku)) +
    actionButton('item-delete', 'Dar de baja', 'Dar de baja ' + row.sku, attr('sku', row.sku)) +
    '</td></tr>').join('')
  const empty = q
    ? stateBlock('Sin resultados para "' + q + '".',
      '<button class="btn btn-import" type="button" data-crud="items-clear-search">Limpiar búsqueda</button>')
    : emptyCta('Aún no hay artículos en el catálogo.', 'item-new', 'Nuevo artículo', 'items')
  renderRecords('items', total.toLocaleString('es-MX') + (q ? ' resultados' : ' artículos'), [
    th('<input type="checkbox" data-select-all aria-label="Seleccionar todos los artículos de esta página">'),
    th('SKU'), th('Internal ID'), thActions,
  ], rows, empty)
  document.getElementById('items-page').textContent = 'Página ' + catalogState.page + ' de ' + pages
  document.getElementById('items-prev').disabled = catalogState.page <= 1
  document.getElementById('items-next').disabled = catalogState.page >= pages
  refreshItemsSelection()
}

/** Barra "N seleccionados" y estado del checkbox de encabezado (sin volver a renderizar). */
function refreshItemsSelection() {
  const count = catalogState.selected.size
  document.getElementById('items-selection').hidden = count === 0
  document.getElementById('items-selected-count').textContent =
    count + (count === 1 ? ' seleccionado' : ' seleccionados')
  const header = document.querySelector('#table-items [data-select-all]')
  if (!header) return
  header.checked = count > 0 && count === catalogState.items.length
  header.indeterminate = count > 0 && count < catalogState.items.length
}

const brandLabel = key => {
  const option = [...document.querySelectorAll('#catalog-brand option')].find(item => item.value === key)
  return option ? option.textContent : key
}

function renderLocations() {
  const brand = document.getElementById('catalog-brand').value
  const rows = catalogState.locations.map(row => {
    const keys = attr('brand', brand) + attr('store', row.store_name)
    return '<tr><td>' + escapeHtml(row.store_name) + '</td><td>' + escapeHtml(row.oracle_location) +
      '</td><td>' + escapeHtml(row.rep_id) + '</td><td>' + escapeHtml(row.shopify_location) + '</td>' +
      '<td class="col-actions">' +
      actionButton('location-edit', 'Editar', 'Editar ' + row.store_name, keys) +
      actionButton('location-delete', 'Dar de baja', 'Dar de baja ' + row.store_name, keys) +
      '</td></tr>'
  }).join('')
  renderRecords('locations', catalogState.locations.length.toLocaleString('es-MX') + ' sucursales',
    [th('Sucursal'), th('Oracle location'), th('Rep ID'), th('Shopify location'), thActions], rows,
    emptyCta('Esta marca aún no tiene sucursales.', 'location-new', 'Nueva sucursal', 'locations'))
}

function renderPaymentMethods() {
  const rows = catalogState.paymentMethods.map(row => {
    const keys = attr('clave', row.clave)
    const locked = PROTECTED_PAYMENT_KEYS.includes(String(row.clave).trim())
    const remove = actionButton('payment-delete', 'Dar de baja', 'Dar de baja la clave ' + row.clave, keys, locked ? ' disabled' : '')
    return '<tr><td>' + escapeHtml(row.clave) + '</td><td>' + escapeHtml(row.payment_type) + '</td>' +
      '<td class="col-actions">' + actionButton('payment-edit', 'Editar', 'Editar la clave ' + row.clave, keys) +
      (locked ? '<span class="tip" title="' + PROTECTED_PAYMENT_TIP + '">' + remove +
        '<span class="sr-only">' + PROTECTED_PAYMENT_TIP + '</span></span>' : remove) + '</td></tr>'
  }).join('')
  renderRecords('payment-methods', catalogState.paymentMethods.length.toLocaleString('es-MX') + ' métodos',
    [th('Clave'), th('Tipo de pago'), thActions], rows,
    emptyCta('Aún no hay métodos de pago.', 'payment-new', 'Nuevo método de pago', 'payment_methods'))
}

async function importCatalog() {
  const table = document.getElementById('import-table').value
  const fileInput = document.getElementById('import-file')
  const status = document.getElementById('import-status')
  const button = document.getElementById('btn-import')
  if (!fileInput.files[0]) {
    status.textContent = 'Selecciona un archivo CSV'
    status.className = 'import-status err'
    return
  }
  const brand = document.getElementById('catalog-brand').value
  if (table === 'locations' && !brand) {
    status.textContent = 'Selecciona una marca para importar sucursales'
    status.className = 'import-status err'
    return
  }
  const body = new FormData()
  body.append('file', fileInput.files[0])
  button.disabled = true
  status.textContent = 'Importando…'
  try {
    const url = '/catalog/import?table=' + encodeURIComponent(table) +
      (table === 'locations' ? '&brand=' + encodeURIComponent(brand) : '')
    const { response, data } = await fetchJson(url, {
      method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' }, body,
    })
    if (!response.ok || !data.ok) throw new Error(apiErrorMessage(data, 'Falló la importación'))
    status.textContent = 'Recibidos: ' + data.received + ' · Insertados: ' + data.inserted +
      (data.duplicatesCollapsed ? ' · Duplicados colapsados: ' + data.duplicatesCollapsed : '') +
      (data.skippedEmptySku ? ' · Sin SKU: ' + data.skippedEmptySku : '') +
      (data.suspiciousSku ? ' · SKU sospechosos: ' + data.suspiciousSku : '')
    status.className = 'import-status ok'
    fileInput.value = ''
    await IMPORT_RELOAD[table]?.()
  } catch (error) {
    status.textContent = error.message
    status.className = 'import-status err'
  } finally {
    button.disabled = false
  }
}

// ════════════════════════════════════════════════════════
// EVENTOS DE LA VISTA
// ════════════════════════════════════════════════════════
document.getElementById('btn-import').addEventListener('click', importCatalog)
document.querySelectorAll('.catalog-tab').forEach(button => {
  button.addEventListener('click', () => switchCatalogTab(button.dataset.catalogTab))
})
bindTabKeys('.catalog-tab', tab => switchCatalogTab(tab.dataset.catalogTab))
document.getElementById('catalog-brand').addEventListener('change', event => {
  localStorage.setItem('pos-catalog-brand', event.target.value)
  loadCatalogLocations()
})

// Búsqueda en el servidor: debounce de 250 ms para no pedir en cada tecla.
let itemsSearchTimer = null
document.getElementById('items-search').addEventListener('input', event => {
  clearTimeout(itemsSearchTimer)
  itemsSearchTimer = setTimeout(() => {
    catalogState.q = event.target.value.trim()
    catalogState.page = 1
    catalogState.total = 0
    loadItems()
  }, 250)
})
document.getElementById('items-prev').addEventListener('click', () => {
  if (catalogState.page <= 1) return
  catalogState.page--
  loadItems()
})
document.getElementById('items-next').addEventListener('click', () => {
  if (catalogState.page >= Math.max(1, Math.ceil(catalogState.total / ITEMS_PAGE_SIZE))) return
  catalogState.page++
  loadItems()
})

// Botones que se renderizan dinámicamente (estados vacíos, reintentar, importar).
document.addEventListener('click', event => {
  const retry = event.target.closest('[data-retry]')
  if (retry) CATALOG_RETRY()[retry.dataset.retry]?.()
  const importButton = event.target.closest('[data-import-table]')
  if (importButton) {
    document.getElementById('import-table').value = importButton.dataset.importTable
    document.getElementById('catalog-import').classList.remove('hidden')
    document.getElementById('import-file').focus()
  }
})
