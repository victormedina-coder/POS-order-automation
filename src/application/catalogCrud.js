import * as defaultRepo from '../infrastructure/catalogCrudRepository.js'
import { listBrands } from '../config/brands.js'
import logger from '../lib/logger.js'
import { normalizeSku } from '../domain/normalizeSku.js'
import {
  validateItem, validateLocation, validatePaymentMethod, isProtectedPaymentKey,
} from '../domain/catalogRecords.js'

const bad = ({ field, error }) => ({ status: 400, body: { ok: false, error, field } })
const missing = label => ({ status: 404, body: { ok: false, error: `${label} no existe` } })
const duplicate = (label, field) => ({ status: 409, body: { ok: false, error: `${label} ya existe`, field } })

/**
 * Casos de uso del CRUD de catálogo. Devuelven { status, body }; las rutas solo traducen.
 * `repo`, `brandKeys` y `log` se inyectan para poder probarlos sin base real.
 */
export function createCatalogCrud({
  repo = defaultRepo,
  brandKeys = () => listBrands().map(brand => brand.key),
  log = logger,
} = {}) {
  const logged = (action, table, key) => log.info({ event: 'catalog_crud', action, table, key }, 'catalog crud')

  // Traduce el resultado del repositorio; `onOk` arma el cuerpo de éxito.
  function reply(result, { label, field, table, action, key, okStatus = 200, okBody }) {
    if (!result.ok && result.reason === 'not_found') return missing(label)
    if (!result.ok) return duplicate(label, result.field ?? field)
    logged(action, table, key)
    return { status: okStatus, body: { ok: true, ...okBody(result) } }
  }

  return {
    createItem(input, actor) {
      const valid = validateItem(input)
      if (!valid.ok) return bad(valid)
      return reply(repo.createItem(valid.value, actor), {
        label: 'El SKU', field: 'sku', table: 'items', action: 'create', key: valid.value.sku,
        okStatus: 201, okBody: r => ({ item: r.record }),
      })
    },

    updateItem(sku, input, actor) {
      const valid = validateItem({ sku, internal_id: input?.internal_id })
      if (!valid.ok) return bad(valid)
      return reply(repo.updateItem(valid.value.sku, valid.value.internal_id, actor), {
        label: 'El SKU', table: 'items', action: 'update', key: valid.value.sku, okBody: r => ({ item: r.record }),
      })
    },

    deleteItems(skus, actor) {
      const result = repo.deleteItems([...new Set(skus.map(normalizeSku))], actor)
      for (const sku of result.deleted) logged('delete', 'items', sku)
      return { status: 200, body: { ok: true, deleted: result.deleted.length, notFound: result.notFound } }
    },

    deleteItem(sku, actor) {
      const key = normalizeSku(sku)
      const result = repo.deleteItems([key], actor)
      if (result.deleted.length === 0) return missing('El SKU')
      logged('delete', 'items', key)
      return { status: 200, body: { ok: true } }
    },

    createLocation(input, actor) {
      const valid = validateLocation(input, brandKeys())
      if (!valid.ok) return bad(valid)
      const { brand, store_name: storeName } = valid.value
      return reply(repo.createLocation(valid.value, actor), {
        label: 'La sucursal', table: 'locations', action: 'create', key: `${brand}/${storeName}`,
        okStatus: 201, okBody: r => ({ location: r.record }),
      })
    },

    updateLocation(brand, storeName, input, actor) {
      const valid = validateLocation({ ...input, brand }, brandKeys())
      if (!valid.ok) return bad(valid)
      const { brand: _brand, ...fields } = valid.value
      return reply(repo.updateLocation(brand, storeName, fields, actor), {
        label: 'La sucursal', table: 'locations', action: 'update', key: `${brand}/${storeName}`,
        okBody: r => ({ location: r.record }),
      })
    },

    deleteLocation(brand, storeName, actor) {
      return reply(repo.deleteLocation(brand, storeName, actor), {
        label: 'La sucursal', table: 'locations', action: 'delete', key: `${brand}/${storeName}`, okBody: () => ({}),
      })
    },

    createPaymentMethod(input, actor) {
      const valid = validatePaymentMethod(input)
      if (!valid.ok) return bad(valid)
      return reply(repo.createPaymentMethod(valid.value, actor), {
        label: 'La clave', field: 'clave', table: 'payment_methods', action: 'create', key: valid.value.clave,
        okStatus: 201, okBody: r => ({ paymentMethod: r.record }),
      })
    },

    updatePaymentMethod(clave, input, actor) {
      const valid = validatePaymentMethod({ clave, payment_type: input?.payment_type })
      if (!valid.ok) return bad(valid)
      return reply(repo.updatePaymentMethod(valid.value.clave, valid.value.payment_type, actor), {
        label: 'La clave', table: 'payment_methods', action: 'update', key: valid.value.clave,
        okBody: r => ({ paymentMethod: r.record }),
      })
    },

    deletePaymentMethod(clave, actor) {
      const key = String(clave).trim()
      if (isProtectedPaymentKey(key)) {
        return { status: 409, body: { ok: false, error: 'La clave la usa el mapeo de pagos y no se puede dar de baja', field: 'clave' } }
      }
      return reply(repo.deletePaymentMethod(key, actor), {
        label: 'La clave', table: 'payment_methods', action: 'delete', key, okBody: () => ({}),
      })
    },
  }
}
