// Altas, ediciones y bajas del catálogo con un <dialog> modal único.
// Requiere posExport.shared.js (escapeHtml, fetchJson) y posExport.catalog.js (cargadores, estado).

const crudDialog = document.getElementById('crud-dialog')
const crudForm = document.getElementById('crud-form')
const crudError = document.getElementById('crud-error')
const crudSubmit = document.getElementById('crud-submit')
const crudStatus = document.getElementById('crud-status')
let crudSubmitHandler = null
let crudReturnFocus = null
let crudFallbackFocus = null
let crudBusy = false
let crudStatusTimer = null

function crudField({ name, label, value = '', readonly = false, options = null, hint = '' }) {
  const id = 'crud-f-' + name
  const control = options
    ? '<select id="' + id + '" name="' + name + '">' + options.map(option =>
      '<option value="' + escapeHtml(option.value) + '"' + (option.value === value ? ' selected' : '') + '>' +
      escapeHtml(option.label) + '</option>').join('') + '</select>'
    : '<input id="' + id + '" name="' + name + '" type="text" value="' + escapeHtml(value) +
      '" maxlength="128" autocomplete="off"' + (readonly ? ' readonly' : '') + '>'
  return '<label class="field" for="' + id + '"><span class="label">' + escapeHtml(label) +
    (readonly ? ' (no editable)' : '') + '</span>' + control +
    (hint ? '<span class="field-hint">' + escapeHtml(hint) + '</span>' : '') + '</label>'
}

function clearCrudError() {
  crudError.hidden = true
  crudError.textContent = ''
  crudForm.querySelectorAll('[aria-invalid]').forEach(control => {
    control.removeAttribute('aria-invalid')
    control.removeAttribute('aria-describedby')
  })
}

// El mensaje va en role=alert; el campo culpable (p. ej. la llave en un 409) se marca y recibe el foco.
function showCrudError(error) {
  crudError.textContent = error.message
  crudError.hidden = false
  const control = error.field ? crudForm.elements[error.field] : null
  if (control) {
    control.setAttribute('aria-invalid', 'true')
    control.setAttribute('aria-describedby', 'crud-error')
    control.focus()
  }
}

/** Anuncia el resultado en la región aria-live y lo muestra unos segundos. */
function announceCrud(message) {
  crudStatus.textContent = message
  clearTimeout(crudStatusTimer)
  crudStatusTimer = setTimeout(() => { crudStatus.textContent = '' }, 8000)
}

/**
 * Abre el modal. `submit(values)` hace la petición y devuelve mensaje, tabla y recarga;
 * solo un fallo de la petición se muestra dentro del modal.
 */
function openCrud({ title, introHtml = '', fields = [], submitLabel, danger = false, trigger, fallback, submit }) {
  document.getElementById('crud-title').textContent = title
  document.getElementById('crud-intro').innerHTML = introHtml
  document.getElementById('crud-fields').innerHTML = fields.join('')
  crudSubmit.textContent = submitLabel
  crudSubmit.className = 'btn ' + (danger ? 'btn-danger' : 'btn-primary')
  clearCrudError()
  crudSubmitHandler = submit
  crudReturnFocus = trigger
  crudFallbackFocus = fallback
  crudDialog.showModal()
}

crudForm.addEventListener('submit', async event => {
  event.preventDefault()
  if (crudBusy) return
  clearCrudError()
  crudBusy = true
  crudSubmit.disabled = true
  let result
  try {
    result = await crudSubmitHandler(Object.fromEntries(new FormData(crudForm)))
  } catch (error) {
    showCrudError(error)
    return
  } finally {
    crudBusy = false
    crudSubmit.disabled = false
  }
  crudDialog.close()
  announceCrud(result.message)
  try {
    await result.reload()
  } catch (error) {
    document.getElementById('table-' + result.tableId).innerHTML = stateBlock(error.message,
      '<button class="btn btn-import" type="button" data-retry="' + result.tableId + '">Reintentar</button>')
  }
})
crudDialog.addEventListener('cancel', event => {
  if (crudBusy) event.preventDefault()
})
document.getElementById('crud-cancel').addEventListener('click', () => {
  if (!crudBusy) crudDialog.close()
})
crudForm.addEventListener('input', event => {
  event.target.removeAttribute('aria-invalid')
  event.target.removeAttribute('aria-describedby')
})
// Esc, Cancelar y éxito: el foco vuelve al disparador; si la fila ya no existe, al botón "Nuevo".
crudDialog.addEventListener('close', () => {
  const target = crudReturnFocus?.isConnected ? crudReturnFocus : crudFallbackFocus
  target?.focus()
})

async function crudRequest(method, url, body) {
  const headers = { 'X-Requested-With': 'XMLHttpRequest' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const { response, data } = await fetchJson(url, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok || data.ok === false) {
    throw Object.assign(new Error(data.message || data.error || 'No se pudo completar la operación'), { field: data.field })
  }
  return data
}

const enc = encodeURIComponent
const AUDIT_NOTE = 'Queda registrado en la auditoría.'
const byId = id => document.getElementById(id)
const strong = text => '<strong class="crud-key">' + escapeHtml(text) + '</strong>'

function confirmDelete({ title, key, extra = '', trigger, fallback, request, reload, tableId, message }) {
  openCrud({
    title, trigger, fallback, danger: true, submitLabel: 'Dar de baja',
    introHtml: 'Se dará de baja ' + key + '. ' + escapeHtml(extra) + ' ' + AUDIT_NOTE,
    submit: async () => {
      const data = await request()
      return { message: typeof message === 'function' ? message(data) : message, reload, tableId }
    },
  })
}

function saveForm({ title, intro = '', fields, submitLabel, trigger, fallback, request, reload, tableId, message }) {
  openCrud({
    title, submitLabel, trigger, fallback, fields,
    introHtml: escapeHtml(intro),
    submit: async values => {
      await request(values)
      return { message, reload, tableId }
    },
  })
}

const brandOptions = () => [...document.querySelectorAll('#catalog-brand option')]
  .map(option => ({ value: option.value, label: option.textContent }))

const CRUD_ACTIONS = {
  'item-new': trigger => saveForm({
    title: 'Nuevo artículo', submitLabel: 'Crear artículo', trigger, fallback: byId('btn-item-new'),
    fields: [crudField({ name: 'sku', label: 'SKU' }), crudField({ name: 'internal_id', label: 'Internal ID', hint: 'Solo dígitos' })],
    request: values => crudRequest('POST', '/catalog/items', { sku: values.sku, internal_id: values.internal_id }),
    reload: loadItems, tableId: 'items', message: 'Artículo creado',
  }),
  'item-edit': trigger => {
    const sku = trigger.dataset.sku
    const row = catalogState.items.find(item => item.sku === sku)
    saveForm({
      title: 'Editar artículo', submitLabel: 'Guardar cambios', trigger, fallback: byId('btn-item-new'),
      intro: 'El sync de NetSuite sobrescribe las ediciones manuales.',
      fields: [crudField({ name: 'sku', label: 'SKU', value: sku, readonly: true }),
        crudField({ name: 'internal_id', label: 'Internal ID', value: row?.internal_id ?? '', hint: 'Solo dígitos' })],
      request: values => crudRequest('PUT', '/catalog/items/' + enc(sku), { internal_id: values.internal_id }),
      reload: loadItems, tableId: 'items', message: 'Artículo actualizado',
    })
  },
  'item-delete': trigger => {
    const sku = trigger.dataset.sku
    confirmDelete({
      title: 'Dar de baja artículo', key: strong(sku), trigger, fallback: byId('btn-item-new'),
      extra: 'El sync de NetSuite puede volver a crearlo.',
      request: () => crudRequest('DELETE', '/catalog/items/' + enc(sku)),
      reload: loadItems, tableId: 'items', message: 'Artículo dado de baja',
    })
  },
  'items-delete-selected': trigger => {
    const skus = [...catalogState.selected]
    confirmDelete({
      title: 'Dar de baja artículos', trigger, fallback: byId('btn-item-new'),
      key: strong(skus.length + (skus.length === 1 ? ' artículo' : ' artículos')) + ' de esta página',
      extra: 'El sync de NetSuite puede volver a crearlos.',
      request: () => crudRequest('POST', '/catalog/items/delete', { skus }),
      reload: loadItems, tableId: 'items',
      message: data => data.deleted + (data.deleted === 1 ? ' artículo dado de baja' : ' artículos dados de baja') +
        (data.notFound.length ? ' · ya no existían: ' + data.notFound.length : ''),
    })
  },
  'items-clear-search': () => {
    byId('items-search').value = ''
    catalogState.q = ''
    catalogState.page = 1
    loadItems()
    byId('items-search').focus()
  },

  'location-new': trigger => {
    const selected = byId('catalog-brand').value
    saveForm({
      title: 'Nueva sucursal', submitLabel: 'Crear sucursal', trigger, fallback: byId('btn-location-new'),
      fields: [crudField({ name: 'brand', label: 'Marca', value: selected, options: brandOptions() }),
        ...locationFields({})],
      request: values => crudRequest('POST', '/catalog/locations', values),
      reload: loadCatalogLocations, tableId: 'locations', message: 'Sucursal creada',
    })
  },
  'location-edit': trigger => {
    const { brand, store } = trigger.dataset
    const row = catalogState.locations.find(item => item.store_name === store) ?? {}
    saveForm({
      title: 'Editar sucursal', submitLabel: 'Guardar cambios', trigger, fallback: byId('btn-location-new'),
      fields: [crudField({ name: 'brand_label', label: 'Marca', value: brandLabel(brand), readonly: true }),
        ...locationFields(row)],
      request: values => crudRequest('PUT', '/catalog/locations/' + enc(brand) + '/' + enc(store), {
        store_name: values.store_name, oracle_location: values.oracle_location,
        rep_id: values.rep_id, shopify_location: values.shopify_location,
      }),
      reload: loadCatalogLocations, tableId: 'locations', message: 'Sucursal actualizada',
    })
  },
  'location-delete': trigger => {
    const { brand, store } = trigger.dataset
    confirmDelete({
      title: 'Dar de baja sucursal', key: strong(brandLabel(brand) + ' / ' + store), trigger,
      fallback: byId('btn-location-new'),
      request: () => crudRequest('DELETE', '/catalog/locations/' + enc(brand) + '/' + enc(store)),
      reload: loadCatalogLocations, tableId: 'locations', message: 'Sucursal dada de baja',
    })
  },

  'payment-new': trigger => saveForm({
    title: 'Nuevo método de pago', submitLabel: 'Crear método', trigger, fallback: byId('btn-payment-new'),
    intro: 'Solo las claves 1, 4 y 28 se usan en el CSV.',
    fields: [crudField({ name: 'clave', label: 'Clave', hint: '1 a 3 dígitos' }),
      crudField({ name: 'payment_type', label: 'Tipo de pago' })],
    request: values => crudRequest('POST', '/catalog/payment-methods', values),
    reload: loadPaymentMethods, tableId: 'payment-methods', message: 'Método de pago creado',
  }),
  'payment-edit': trigger => {
    const clave = trigger.dataset.clave
    const row = catalogState.paymentMethods.find(item => item.clave === clave)
    saveForm({
      title: 'Editar método de pago', submitLabel: 'Guardar cambios', trigger, fallback: byId('btn-payment-new'),
      fields: [crudField({ name: 'clave', label: 'Clave', value: clave, readonly: true }),
        crudField({ name: 'payment_type', label: 'Tipo de pago', value: row?.payment_type ?? '' })],
      request: values => crudRequest('PUT', '/catalog/payment-methods/' + enc(clave), { payment_type: values.payment_type }),
      reload: loadPaymentMethods, tableId: 'payment-methods', message: 'Método de pago actualizado',
    })
  },
  'payment-delete': trigger => {
    const clave = trigger.dataset.clave
    confirmDelete({
      title: 'Dar de baja método de pago', key: 'la clave ' + strong(clave), trigger, fallback: byId('btn-payment-new'),
      request: () => crudRequest('DELETE', '/catalog/payment-methods/' + enc(clave)),
      reload: loadPaymentMethods, tableId: 'payment-methods', message: 'Método de pago dado de baja',
    })
  },
}

function locationFields(row) {
  return [
    crudField({ name: 'store_name', label: 'Sucursal', value: row.store_name ?? '' }),
    crudField({ name: 'oracle_location', label: 'Oracle location', value: row.oracle_location ?? '' }),
    crudField({ name: 'rep_id', label: 'Rep ID', value: row.rep_id ?? '' }),
    crudField({ name: 'shopify_location', label: 'Shopify location', value: row.shopify_location ?? '' }),
  ]
}

document.addEventListener('click', event => {
  const trigger = event.target.closest('[data-crud]')
  if (trigger && !trigger.disabled) CRUD_ACTIONS[trigger.dataset.crud]?.(trigger)
})

// Selección múltiple de artículos: solo la página visible.
document.getElementById('table-items').addEventListener('change', event => {
  const { target } = event
  if (target.matches('[data-select-all]')) {
    catalogState.selected = new Set(target.checked ? catalogState.items.map(item => item.sku) : [])
    document.querySelectorAll('#table-items [data-select-sku]').forEach(box => { box.checked = target.checked })
  } else if (target.matches('[data-select-sku]')) {
    if (target.checked) catalogState.selected.add(target.dataset.selectSku)
    else catalogState.selected.delete(target.dataset.selectSku)
  } else return
  refreshItemsSelection()
})
