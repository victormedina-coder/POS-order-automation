// Vista Catálogo: Artículos, Sucursales y Métodos de pago (el Sync vive en posExport.sync.js).
// Cada tabla tiene su propio cargador: cambiar de marca o importar solo recarga lo afectado
// (los artículos son ~80k filas y no deben re-descargarse por cambios ajenos).

const catalogState = { items: [], locations: [], paymentMethods: [], page: 0 }
const ITEMS_PAGE_SIZE = 25
const catalogVersions = { items: 0, locations: 0, 'payment-methods': 0 }
let catalogLoaded = false

function switchCatalogTab(tab) {
  document.querySelectorAll('.catalog-tab').forEach(button => {
    const selected = button.dataset.catalogTab === tab
    button.setAttribute('aria-selected', String(selected))
    button.tabIndex = selected ? 0 : -1
    document.getElementById('catalog-' + button.dataset.catalogTab).hidden = !selected
  })
  document.getElementById('catalog-import').classList.add('hidden')
}

async function catalogResponse(url) {
  const { response, data } = await fetchJson(url)
  if (!response.ok || data.ok === false) throw new Error(data.error || 'No se pudo cargar el catálogo')
  return data
}

/** Carga una tabla; devuelve false solo si falló (true también si otra carga la reemplazó). */
async function loadCatalogTable(id, url, onData) {
  const version = ++catalogVersions[id]
  const target = document.getElementById('table-' + id)
  target.textContent = 'Cargando…'
  try {
    const data = await catalogResponse(url)
    if (version === catalogVersions[id]) onData(data)
    return true
  } catch (error) {
    if (version !== catalogVersions[id]) return true
    target.textContent = error.message
    return false
  }
}

const loadItems = () => loadCatalogTable('items', '/catalog/items', data => {
  catalogState.items = data.items || []
  catalogState.page = 0
  renderItems()
})

function loadCatalogLocations() {
  const brand = document.getElementById('catalog-brand').value
  return loadCatalogTable('locations',
    '/catalog/locations' + (brand ? '?brand=' + encodeURIComponent(brand) : ''), data => {
      catalogState.locations = data.locations || []
      renderCatalogTable('locations', catalogState.locations,
        ['brand', 'store_name', 'oracle_location', 'rep_id', 'shopify_location'])
    })
}

const loadPaymentMethods = () => loadCatalogTable('payment-methods', '/catalog/payment-methods', data => {
  catalogState.paymentMethods = data.paymentMethods || []
  renderCatalogTable('payment-methods', catalogState.paymentMethods, ['clave', 'payment_type'])
})

// Carga inicial (primera vez que se abre la pestaña Catálogo).
async function loadCatalog() {
  catalogLoaded = true
  const results = await Promise.all([loadItems(), loadCatalogLocations(), loadPaymentMethods()])
  if (results.includes(false)) catalogLoaded = false   // reintenta al volver a la pestaña
}

const IMPORT_RELOAD = { items: loadItems, locations: loadCatalogLocations, payment_methods: loadPaymentMethods }

function renderCatalogTable(id, rows, columns) {
  document.getElementById('count-' + id).textContent = rows.length.toLocaleString('es-MX') + ' registros'
  const target = document.getElementById('table-' + id)
  if (!rows.length) {
    target.textContent = 'Sin registros. Puedes importar un CSV.'
    return
  }
  target.innerHTML = '<table><thead><tr>' +
    columns.map(column => '<th scope="col">' + escapeHtml(column) + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows.map(row => '<tr>' + columns.map(column => '<td>' + escapeHtml(row[column]) + '</td>').join('') + '</tr>').join('') +
    '</tbody></table>'
}

function renderItems() {
  const query = document.getElementById('items-search').value.trim().toLowerCase()
  const filtered = query
    ? catalogState.items.filter(row =>
      String(row.sku ?? '').toLowerCase().includes(query) ||
      String(row.internal_id ?? '').toLowerCase().includes(query))
    : catalogState.items
  const pages = Math.max(1, Math.ceil(filtered.length / ITEMS_PAGE_SIZE))
  catalogState.page = Math.min(catalogState.page, pages - 1)
  const offset = catalogState.page * ITEMS_PAGE_SIZE
  renderCatalogTable('items', filtered.slice(offset, offset + ITEMS_PAGE_SIZE), ['sku', 'internal_id'])
  document.getElementById('count-items').textContent =
    filtered.length.toLocaleString('es-MX') + ' de ' +
    catalogState.items.length.toLocaleString('es-MX') + ' artículos'
  document.getElementById('items-page').textContent = 'Página ' + (catalogState.page + 1) + ' de ' + pages
  document.getElementById('items-prev').disabled = catalogState.page === 0
  document.getElementById('items-next').disabled = catalogState.page >= pages - 1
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
    if (!response.ok || !data.ok) throw new Error(data.error || 'Falló la importación')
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
let itemsSearchTimer = null
document.getElementById('items-search').addEventListener('input', () => {
  clearTimeout(itemsSearchTimer)   // ~80k filas: evita filtrar en cada tecla
  itemsSearchTimer = setTimeout(() => {
    catalogState.page = 0
    renderItems()
  }, 150)
})
document.getElementById('items-prev').addEventListener('click', () => { catalogState.page--; renderItems() })
document.getElementById('items-next').addEventListener('click', () => { catalogState.page++; renderItems() })
document.querySelectorAll('[data-import-table]').forEach(button => {
  button.addEventListener('click', () => {
    document.getElementById('import-table').value = button.dataset.importTable
    document.getElementById('catalog-import').classList.remove('hidden')
    document.getElementById('import-file').focus()
  })
})
