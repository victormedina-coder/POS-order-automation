import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const script = name => readFileSync(new URL(`../src/ui/posExport.${name}.js`, import.meta.url), 'utf8')

function browser() {
  const elements = new Map()
  const element = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        id, listeners: {}, dataset: {}, classList: { add() {}, remove() {} },
        addEventListener(type, handler) { this.listeners[type] = handler },
        querySelectorAll() { return [] }, querySelector() { return null },
        focus() {}, setAttribute() {}, removeAttribute() {},
      })
    }
    return elements.get(id)
  }
  const requests = []
  const context = vm.createContext({
    document: { getElementById: element, querySelectorAll: () => [], querySelector: () => null, addEventListener() {} },
    URLSearchParams, FormData: class { constructor() {} },
    fetchJson: url => { requests.push(url); return new Promise(() => {}) },
    escapeHtml: value => String(value), bindTabKeys() {}, localStorage: { setItem() {} },
    clearTimeout() {}, setTimeout() {},
  })
  return { context, element, requests }
}

test('API errors show the message before the error code and use a fallback when absent', () => {
  const { context } = browser()
  vm.runInContext(script('shared'), context)
  assert.equal(vm.runInContext("apiErrorMessage({ message: 'Readable detail', error: 'VALIDATION' }, 'Fallback')", context), 'Readable detail')
  assert.equal(vm.runInContext("apiErrorMessage({ error: 'Other error' }, 'Fallback')", context), 'Other error')
  assert.equal(vm.runInContext("apiErrorMessage({ error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Try later' } }, 'Fallback')", context), 'Try later')
  assert.equal(vm.runInContext("apiErrorMessage({ message: 429, error: { message: 'Try later' } }, 'Fallback')", context), 'Try later')
  assert.equal(vm.runInContext("apiErrorMessage({ message: {}, error: { message: 429 } }, 'Fallback')", context), 'Fallback')
  assert.equal(vm.runInContext("apiErrorMessage({}, 'Fallback')", context), 'Fallback')
})

test('item pager does not request pages before 1 or after the known last page', () => {
  const { context, element, requests } = browser()
  vm.runInContext(script('catalog'), context)
  vm.runInContext('catalogState.total = 25', context)
  element('items-prev').listeners.click()
  element('items-prev').listeners.click()
  element('items-next').listeners.click()
  assert.deepEqual(requests, [])
  assert.equal(vm.runInContext('catalogState.page', context), 1)
})

test('item pager permits the last known page once', () => {
  const { context, element, requests } = browser()
  vm.runInContext(script('catalog'), context)
  vm.runInContext('catalogState.total = 50', context)
  element('items-next').listeners.click()
  element('items-next').listeners.click()
  assert.deepEqual(requests, ['/catalog/items?q=&page=2&pageSize=25'])
})

test('audit pager does not request pages before 1 or after the known last page', () => {
  const { context, element, requests } = browser()
  vm.runInContext(script('catalog'), context)
  vm.runInContext(script('audit'), context)
  vm.runInContext('renderAudit({ total: 50, page: 1, entries: [] })', context)
  element('audit-prev').listeners.click()
  element('audit-prev').listeners.click()
  element('audit-next').listeners.click()
  assert.deepEqual(requests, [])
  assert.equal(vm.runInContext('auditState.page', context), 1)
})

test('audit pager permits the last known page once', () => {
  const { context, element, requests } = browser()
  vm.runInContext(script('catalog'), context)
  vm.runInContext(script('audit'), context)
  vm.runInContext('renderAudit({ total: 100, page: 1, entries: [] })', context)
  element('audit-next').listeners.click()
  element('audit-next').listeners.click()
  assert.deepEqual(requests, ['/catalog/audit?page=2&pageSize=50'])
})

test('a pending CRUD request cannot close the dialog and its error remains visible', async () => {
  const { context, element } = browser()
  const dialog = element('crud-dialog')
  dialog.open = true
  dialog.close = () => { dialog.open = false }
  const form = element('crud-form')
  form.elements = {}
  context.FormData = class { *[Symbol.iterator]() {} }
  vm.runInContext(script('crud'), context)
  vm.runInContext('crudSubmitHandler = () => new Promise((resolve, reject) => { globalThis.rejectRequest = reject })', context)
  const submit = form.listeners.submit({ preventDefault() {} })
  const cancelEvent = { prevented: false, preventDefault() { this.prevented = true } }
  dialog.listeners.cancel(cancelEvent)
  element('crud-cancel').listeners.click()
  assert.equal(cancelEvent.prevented, true)
  assert.equal(dialog.open, true)
  vm.runInContext('rejectRequest(new Error("Request failed"))', context)
  await submit
  assert.equal(element('crud-error').textContent, 'Request failed')
  assert.equal(element('crud-error').hidden, false)
})
