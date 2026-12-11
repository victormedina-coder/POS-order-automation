import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'catalog-crud-repo-'))
process.env.DATABASE_PATH = join(dir, 'catalog.db')
const { default: db } = await import('../src/db/client.js')
const { runMigrations } = await import('../src/db/schema.js')
const repo = await import('../src/infrastructure/catalogCrudRepository.js')
runMigrations()
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

const audit = () => repo.listAudit({ pageSize: 100 }).entries

test('items: create, conflict, update, list with escaped search, bulk delete; each change audited', () => {
  assert.deepEqual(repo.createItem({ sku: 'A_1', internal_id: '1' }, 'u@x').record, { sku: 'A_1', internal_id: '1' })
  repo.createItem({ sku: 'AB1', internal_id: '2' }, 'u@x')
  assert.deepEqual(repo.createItem({ sku: 'A_1', internal_id: '9' }, 'u@x'), { ok: false, reason: 'conflict', field: 'sku' })
  assert.equal(repo.updateItem('NOPE', '1', 'u@x').reason, 'not_found')
  assert.equal(repo.updateItem('AB1', '3', 'u@x').ok, true)
  // "_" es literal, no comodín: solo A_1
  assert.deepEqual(repo.listItemsPage({ q: 'A_' }).items.map(i => i.sku), ['A_1'])
  assert.equal(repo.listItemsPage({ q: '%' }).total, 0)
  const page = repo.listItemsPage({ page: 1, pageSize: 1 })
  assert.equal(page.total, 2)
  assert.equal(page.items.length, 1)
  assert.equal(repo.listItemsPage({ pageSize: 9999 }).pageSize, 100)
  assert.deepEqual(repo.deleteItems(['A_1', 'AB1', 'ZZ'], 'u@x'), { deleted: ['A_1', 'AB1'], notFound: ['ZZ'] })
  const update = audit().find(e => e.action === 'update')
  assert.deepEqual([update.old_value.internal_id, update.new_value.internal_id, update.actor_email], ['2', '3', 'u@x'])
  assert.equal(audit().filter(e => e.table_name === 'items').length, 5)
})

test('payment methods: create, conflict, update, delete', () => {
  assert.equal(repo.createPaymentMethod({ clave: '9', payment_type: 'X' }, 'u@x').ok, true)
  assert.equal(repo.createPaymentMethod({ clave: '9', payment_type: 'Y' }, 'u@x').reason, 'conflict')
  assert.equal(repo.updatePaymentMethod('9', 'Z', 'u@x').record.payment_type, 'Z')
  assert.equal(repo.deletePaymentMethod('9', 'u@x').ok, true)
  assert.equal(repo.deletePaymentMethod('9', 'u@x').reason, 'not_found')
})

test('locations: unique store_name and shopify_location per brand, update and delete', () => {
  const base = { brand: 'ariat', store_name: 'Centro', oracle_location: 'O', rep_id: 'R', shopify_location: 'SH1' }
  assert.equal(repo.createLocation(base, 'u@x').ok, true)
  assert.deepEqual(repo.createLocation({ ...base, store_name: 'CENTRO', shopify_location: 'SH2' }, 'u@x'), { ok: false, reason: 'conflict', field: 'store_name' })
  assert.deepEqual(repo.createLocation({ ...base, store_name: ' centro ', shopify_location: 'SH3' }, 'u@x'), { ok: false, reason: 'conflict', field: 'store_name' })
  assert.deepEqual(repo.createLocation({ ...base, store_name: 'Otra', shopify_location: ' sh1' }, 'u@x'), { ok: false, reason: 'conflict', field: 'shopify_location' })
  assert.equal(repo.createLocation({ ...base, brand: 'stetson' }, 'u@x').ok, true)
  // editar sin cambiar la llave no choca consigo misma
  const { brand, ...fields } = base
  assert.equal(repo.updateLocation('ariat', 'Centro', { ...fields, rep_id: 'R2' }, 'u@x').ok, true)
  assert.equal(repo.updateLocation('ariat', 'Nope', fields, 'u@x').reason, 'not_found')
  assert.equal(repo.deleteLocation('ariat', 'Centro', 'u@x').ok, true)
  const del = audit().find(e => e.action === 'delete' && e.table_name === 'locations')
  assert.equal(del.record_key, 'ariat/Centro')
  assert.equal(del.old_value.rep_id, 'R2')
})

test('audit failure rolls back the change', () => {
  db.exec('ALTER TABLE catalog_audit RENAME TO catalog_audit_off')
  assert.throws(() => repo.createItem({ sku: 'RB', internal_id: '1' }, 'u@x'))
  db.exec('ALTER TABLE catalog_audit_off RENAME TO catalog_audit')
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM catalog_items WHERE sku = 'RB'").get().n, 0)
})

test('listAudit filters by table and orders newest first', () => {
  const { entries, total } = repo.listAudit({ table: 'payment_methods' })
  assert.equal(total, 3)
  assert.ok(entries.every(e => e.table_name === 'payment_methods'))
  assert.ok(entries[0].id > entries[1].id)
})
