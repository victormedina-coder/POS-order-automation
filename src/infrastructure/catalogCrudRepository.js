import db from '../db/client.js'
import { withImmediateTransaction } from '../db/transaction.js'

export const MAX_PAGE_SIZE = 100
export const AUDIT_TABLES = ['items', 'locations', 'payment_methods']

const LOCATION_COLUMNS = 'brand, store_name, oracle_location, rep_id, shopify_location'
const notFound = { ok: false, reason: 'not_found' }
const conflict = field => ({ ok: false, reason: 'conflict', field })

function pageOf(page, pageSize, max = MAX_PAGE_SIZE) {
  const size = Math.min(Math.max(Number.parseInt(pageSize, 10) || 25, 1), max)
  const current = Math.max(Number.parseInt(page, 10) || 1, 1)
  return { page: current, pageSize: size, offset: (current - 1) * size }
}

const plain = row => (row ? { ...row } : null)

// Se llama DENTRO de la transacción del cambio: si falla, todo hace rollback.
export function recordAudit({ actor, table, action, key, oldValue = null, newValue = null }) {
  db.prepare(`
    INSERT INTO catalog_audit (occurred_at, actor_email, table_name, action, record_key, old_value, new_value)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    new Date().toISOString(), actor, table, action, key,
    oldValue === null ? null : JSON.stringify(oldValue),
    newValue === null ? null : JSON.stringify(newValue)
  )
}

const escapeLike = value => value.replace(/[\\%_]/g, '\\$&')

// ── items ───────────────────────────────────────────────────────────────────

export function listItemsPage({ q = '', page, pageSize } = {}) {
  const paging = pageOf(page, pageSize)
  const term = String(q).trim()
  // shortcut: LIKE '%q%' recorre la tabla (~24 ms p95 con 60k medido); revisar si el catálogo pasa de ~100k filas.
  const where = term === '' ? '' : "WHERE sku LIKE ? ESCAPE '\\' OR internal_id LIKE ? ESCAPE '\\'"
  const args = term === '' ? [] : [`%${escapeLike(term)}%`, `%${escapeLike(term)}%`]
  const total = db.prepare(`SELECT COUNT(*) AS n FROM catalog_items ${where}`).get(...args).n
  const items = db
    .prepare(`SELECT sku, internal_id FROM catalog_items ${where} ORDER BY sku LIMIT ? OFFSET ?`)
    .all(...args, paging.pageSize, paging.offset)
    .map(plain)
  return { items, total, page: paging.page, pageSize: paging.pageSize }
}

const findItem = sku => plain(db.prepare('SELECT sku, internal_id FROM catalog_items WHERE sku = ?').get(sku))

export function createItem({ sku, internal_id }, actor) {
  return withImmediateTransaction(() => {
    if (findItem(sku)) return conflict('sku')
    db.prepare('INSERT INTO catalog_items (sku, internal_id) VALUES (?, ?)').run(sku, internal_id)
    const record = { sku, internal_id }
    recordAudit({ actor, table: 'items', action: 'create', key: sku, newValue: record })
    return { ok: true, record }
  })
}

export function updateItem(sku, internalId, actor) {
  return withImmediateTransaction(() => {
    const before = findItem(sku)
    if (!before) return notFound
    db.prepare('UPDATE catalog_items SET internal_id = ? WHERE sku = ?').run(internalId, sku)
    const record = { sku, internal_id: internalId }
    recordAudit({ actor, table: 'items', action: 'update', key: sku, oldValue: before, newValue: record })
    return { ok: true, record }
  })
}

export function deleteItems(skus, actor) {
  return withImmediateTransaction(() => {
    const deleted = []
    const missing = []
    for (const sku of skus) {
      const before = findItem(sku)
      if (!before) { missing.push(sku); continue }
      db.prepare('DELETE FROM catalog_items WHERE sku = ?').run(sku)
      recordAudit({ actor, table: 'items', action: 'delete', key: sku, oldValue: before })
      deleted.push(sku)
    }
    return { deleted, notFound: missing }
  })
}

// ── payment_methods ─────────────────────────────────────────────────────────

const findPayment = clave => plain(db.prepare('SELECT clave, payment_type FROM catalog_payment_methods WHERE clave = ?').get(clave))

export function createPaymentMethod({ clave, payment_type }, actor) {
  return withImmediateTransaction(() => {
    if (findPayment(clave)) return conflict('clave')
    db.prepare('INSERT INTO catalog_payment_methods (clave, payment_type) VALUES (?, ?)').run(clave, payment_type)
    const record = { clave, payment_type }
    recordAudit({ actor, table: 'payment_methods', action: 'create', key: clave, newValue: record })
    return { ok: true, record }
  })
}

export function updatePaymentMethod(clave, paymentType, actor) {
  return withImmediateTransaction(() => {
    const before = findPayment(clave)
    if (!before) return notFound
    db.prepare('UPDATE catalog_payment_methods SET payment_type = ? WHERE clave = ?').run(paymentType, clave)
    const record = { clave, payment_type: paymentType }
    recordAudit({ actor, table: 'payment_methods', action: 'update', key: clave, oldValue: before, newValue: record })
    return { ok: true, record }
  })
}

export function deletePaymentMethod(clave, actor) {
  return withImmediateTransaction(() => {
    const before = findPayment(clave)
    if (!before) return notFound
    db.prepare('DELETE FROM catalog_payment_methods WHERE clave = ?').run(clave)
    recordAudit({ actor, table: 'payment_methods', action: 'delete', key: clave, oldValue: before })
    return { ok: true, record: before }
  })
}

// ── locations ───────────────────────────────────────────────────────────────

const locationKey = (brand, storeName) => `${brand}/${storeName}`
const findLocation = (brand, storeName) => db
  .prepare(`SELECT rowid AS id, ${LOCATION_COLUMNS} FROM catalog_locations WHERE brand = ? AND store_name = ?`)
  .get(brand, storeName)

// Misma regla que los índices únicos; se revisa aquí para dar el campo y por si el índice no existe.
function locationClash({ brand, store_name, shopify_location }, ownId = -1) {
  const row = db.prepare(`
    SELECT LOWER(TRIM(store_name)) = LOWER(TRIM(?)) AS same_store FROM catalog_locations
    WHERE brand = ? AND rowid != ? AND (LOWER(TRIM(store_name)) = LOWER(TRIM(?)) OR LOWER(TRIM(shopify_location)) = LOWER(TRIM(?)))
    ORDER BY same_store DESC LIMIT 1
  `).get(store_name, brand, ownId, store_name, shopify_location)
  if (!row) return null
  return row.same_store ? 'store_name' : 'shopify_location'
}

const stripId = ({ id, ...rest }) => rest

export function createLocation(value, actor) {
  return withImmediateTransaction(() => {
    const field = locationClash(value)
    if (field) return conflict(field)
    db.prepare(`INSERT INTO catalog_locations (${LOCATION_COLUMNS}) VALUES (?, ?, ?, ?, ?)`)
      .run(value.brand, value.store_name, value.oracle_location, value.rep_id, value.shopify_location)
    recordAudit({ actor, table: 'locations', action: 'create', key: locationKey(value.brand, value.store_name), newValue: value })
    return { ok: true, record: value }
  })
}

export function updateLocation(brand, storeName, value, actor) {
  return withImmediateTransaction(() => {
    const before = findLocation(brand, storeName)
    if (!before) return notFound
    const field = locationClash({ ...value, brand }, before.id)
    if (field) return conflict(field)
    db.prepare(`
      UPDATE catalog_locations SET store_name = ?, oracle_location = ?, rep_id = ?, shopify_location = ?
      WHERE rowid = ?
    `).run(value.store_name, value.oracle_location, value.rep_id, value.shopify_location, before.id)
    const record = { brand, ...value }
    recordAudit({
      actor, table: 'locations', action: 'update', key: locationKey(brand, storeName),
      oldValue: stripId(before), newValue: record,
    })
    return { ok: true, record }
  })
}

export function deleteLocation(brand, storeName, actor) {
  return withImmediateTransaction(() => {
    const before = findLocation(brand, storeName)
    if (!before) return notFound
    db.prepare('DELETE FROM catalog_locations WHERE rowid = ?').run(before.id)
    recordAudit({ actor, table: 'locations', action: 'delete', key: locationKey(brand, storeName), oldValue: stripId(before) })
    return { ok: true, record: stripId(before) }
  })
}

// ── audit ───────────────────────────────────────────────────────────────────

const parseJson = text => (text === null ? null : JSON.parse(text))

export function listAudit({ table, page, pageSize } = {}) {
  const paging = pageOf(page, pageSize)
  const where = table ? 'WHERE table_name = ?' : ''
  const args = table ? [table] : []
  const total = db.prepare(`SELECT COUNT(*) AS n FROM catalog_audit ${where}`).get(...args).n
  const entries = db.prepare(`
    SELECT id, occurred_at, actor_email, table_name, action, record_key, old_value, new_value
    FROM catalog_audit ${where} ORDER BY id DESC LIMIT ? OFFSET ?
  `).all(...args, paging.pageSize, paging.offset).map(row => ({
    ...row, old_value: parseJson(row.old_value), new_value: parseJson(row.new_value),
  }))
  return { entries, total, page: paging.page, pageSize: paging.pageSize }
}
