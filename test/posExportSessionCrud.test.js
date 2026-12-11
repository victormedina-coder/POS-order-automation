import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const script = name => readFileSync(new URL(`../src/ui/posExport.${name}.js`, import.meta.url), 'utf8')

function browser(fetchResponse) {
  const elements = new Map()
  const requests = []
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      id, listeners: {}, dataset: {}, style: {}, classList: { add() {}, remove() {} },
      addEventListener(type, handler) { this.listeners[type] = handler },
      querySelectorAll() { return [] }, querySelector() { return null },
      setAttribute(name, value) { this[name] = value }, removeAttribute(name) { delete this[name] },
      focus() { this.focused = true },
    })
    return elements.get(id)
  }
  const context = vm.createContext({
    document: { getElementById: element, querySelectorAll: () => [], querySelector: () => null, addEventListener() {} },
    fetch: async (url, options) => { requests.push({ url, options }); return fetchResponse },
    URLSearchParams, FormData: class { *[Symbol.iterator]() {} },
    clearTimeout() {}, setTimeout() {},
  })
  return { context, element, requests }
}

test('shared fetch marks GET and preserves custom POST headers as XHR', async () => {
  const { context, requests } = browser({ status: 200, ok: true, json: async () => ({ ok: true }) })
  vm.runInContext(script('shared'), context)
  await vm.runInContext("fetchJson('/catalog/items')", context)
  await vm.runInContext("fetchJson('/catalog/items', { method: 'POST', headers: { 'Content-Type': 'application/json' } })", context)
  assert.deepEqual({ ...requests[0].options.headers }, { 'X-Requested-With': 'XMLHttpRequest' })
  assert.deepEqual({ ...requests[1].options.headers }, {
    'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json',
  })
})

test('expired session displays a persistent sign-in action for shared fetch users', async () => {
  const { context, element } = browser({ status: 401, ok: false, json: async () => ({ ok: false, error: 'SESSION_EXPIRED' }) })
  vm.runInContext(script('shared'), context)
  await assert.rejects(vm.runInContext("fetchJson('/catalog/items')", context), /Tu sesión caducó/)
  vm.runInContext("showError('Otra falla'); hideError()", context)
  assert.match(element('error-banner').innerHTML, /Tu sesión caducó/)
  assert.match(element('error-banner').innerHTML, /href="\/auth\/google"/)
  assert.equal(element('error-banner').style.display, 'block')
})

test('expired session during CSV download displays the same sign-in action', async () => {
  const { context, element } = browser({ status: 401, ok: false, json: async () => ({ ok: false, error: 'SESSION_EXPIRED' }) })
  vm.runInContext(script('shared'), context)
  vm.runInContext(script('export'), context)
  vm.runInContext('lastRows = [{ "Internal ID": "1" }]', context)
  for (const id of ['date-from', 'date-to', 'store', 'brand']) element(id).value = 'x'
  await vm.runInContext('descargar()', context)
  assert.match(element('error-banner').innerHTML, /href="\/auth\/google"/)
})

test('CRUD validation message marks the named form field', async () => {
  const { context, element } = browser()
  vm.runInContext(script('shared'), context)
  context.fetchJson = async () => ({ response: { ok: false, status: 400 }, data: {
    ok: false, error: 'VALIDATION', field: 'internal_id', message: 'Campo no permitido',
  } })
  const control = element('internal_id')
  element('crud-form').elements = { internal_id: control }
  vm.runInContext(script('crud'), context)
  const error = await vm.runInContext("crudRequest('POST', '/catalog/items', {})", context).then(
    () => null, failure => failure)
  vm.runInContext('showCrudError(globalThis.validationError)', Object.assign(context, { validationError: error }))
  assert.equal(element('crud-error').textContent, 'Campo no permitido')
  assert.equal(control['aria-invalid'], 'true')
  assert.equal(control.focused, true)
})

test('successful save stays successful when reload throws and the table offers Retry', async () => {
  const { context, element } = browser()
  context.escapeHtml = value => String(value)
  context.stateBlock = (message, actions) => `<p>${message}</p>${actions}`
  const dialog = element('crud-dialog')
  dialog.showModal = () => { dialog.open = true }
  dialog.close = () => { dialog.open = false }
  element('crud-form').elements = {}
  vm.runInContext(script('crud'), context)
  context.mutationRequest = async () => ({ ok: true })
  context.reloadTable = async () => { throw new Error('Recarga falló') }
  vm.runInContext("saveForm({ title: 'Guardar', fields: [], submitLabel: 'Guardar', request: mutationRequest, reload: reloadTable, tableId: 'items', message: 'Guardado' })", context)
  await element('crud-form').listeners.submit({ preventDefault() {} })
  assert.equal(dialog.open, false)
  assert.equal(element('crud-status').textContent, 'Guardado')
  assert.equal(element('crud-error').hidden, true)
  assert.match(element('table-items').innerHTML, /Recarga falló.*Reintentar/s)
})

test('successful save stays successful when reload paints its own error and returns false', async () => {
  const { context, element } = browser()
  context.escapeHtml = value => String(value)
  const dialog = element('crud-dialog')
  dialog.showModal = () => { dialog.open = true }
  dialog.close = () => { dialog.open = false }
  element('crud-form').elements = {}
  vm.runInContext(script('crud'), context)
  context.mutationRequest = async () => ({ ok: true })
  context.reloadTable = async () => { element('table-items').innerHTML = 'Error · Reintentar'; return false }
  vm.runInContext("saveForm({ title: 'Guardar', fields: [], submitLabel: 'Guardar', request: mutationRequest, reload: reloadTable, tableId: 'items', message: 'Guardado' })", context)
  await element('crud-form').listeners.submit({ preventDefault() {} })
  assert.equal(element('crud-status').textContent, 'Guardado')
  assert.equal(element('table-items').innerHTML, 'Error · Reintentar')
})

test('catalog reload resolves false after painting its own error and Retry', async () => {
  const { context, element } = browser()
  context.fetchJson = async () => { throw new Error('Recarga falló') }
  context.escapeHtml = value => String(value)
  context.bindTabKeys = () => {}
  context.localStorage = { setItem() {} }
  vm.runInContext(script('catalog'), context)
  const reloaded = await vm.runInContext('loadItems()', context)
  assert.equal(reloaded, false)
  assert.match(element('table-items').innerHTML, /Recarga falló.*data-retry="items".*Reintentar/s)
})
