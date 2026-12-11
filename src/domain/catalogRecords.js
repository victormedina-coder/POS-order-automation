import { normalizeSku, isSuspiciousSku } from './normalizeSku.js'

export const MAX_FIELD_LENGTH = 128
// Claves de pago que usa el mapeo GATEWAY_TO_CLAVE (src/services/posTransform.js): no se pueden dar de baja.
export const PROTECTED_PAYMENT_KEYS = ['1', '4', '28']

const fail = (field, error) => ({ ok: false, field, error })
const text = value => (typeof value === 'string' ? value.trim() : '')

function requiredText(value, field, label) {
  const trimmed = text(value)
  if (trimmed === '') return fail(field, `${label} es obligatorio`)
  if (trimmed.length > MAX_FIELD_LENGTH) return fail(field, `${label} excede ${MAX_FIELD_LENGTH} caracteres`)
  return { ok: true, value: trimmed }
}

function validateFields(input, specs) {
  const value = {}
  for (const [field, label] of specs) {
    const result = requiredText(input?.[field], field, label)
    if (!result.ok) return result
    value[field] = result.value
  }
  return { ok: true, value }
}

export function validateItem(input) {
  const sku = normalizeSku(input?.sku)
  if (sku === '') return fail('sku', 'SKU es obligatorio')
  if (sku.length > MAX_FIELD_LENGTH) return fail('sku', `SKU excede ${MAX_FIELD_LENGTH} caracteres`)
  if (isSuspiciousSku(sku)) return fail('sku', 'SKU en notación científica (posible export corrupto)')
  const internalId = text(input?.internal_id)
  if (!/^\d+$/.test(internalId)) return fail('internal_id', 'Internal ID debe ser numérico')
  return { ok: true, value: { sku, internal_id: internalId } }
}

export function validatePaymentMethod(input) {
  const clave = text(input?.clave)
  if (!/^\d{1,3}$/.test(clave)) return fail('clave', 'Clave debe ser numérica de 1 a 3 dígitos')
  const type = requiredText(input?.payment_type, 'payment_type', 'Tipo de pago')
  if (!type.ok) return type
  return { ok: true, value: { clave, payment_type: type.value } }
}

export function isProtectedPaymentKey(clave) {
  return PROTECTED_PAYMENT_KEYS.includes(String(clave).trim())
}

export function validateLocation(input, brands) {
  const brand = text(input?.brand)
  if (!brands.includes(brand)) return fail('brand', 'Marca inválida')
  const fields = validateFields(input, [
    ['store_name', 'Sucursal'],
    ['oracle_location', 'Oracle location'],
    ['rep_id', 'Rep ID'],
    ['shopify_location', 'Shopify location'],
  ])
  if (!fields.ok) return fields
  return { ok: true, value: { brand, ...fields.value } }
}
