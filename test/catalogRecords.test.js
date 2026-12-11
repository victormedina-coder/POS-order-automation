import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateItem, validatePaymentMethod, validateLocation, isProtectedPaymentKey } from '../src/domain/catalogRecords.js'

test('validateItem normalizes sku and requires numeric internal_id', () => {
  assert.deepEqual(validateItem({ sku: ' 123.0 ', internal_id: ' 55 ' }), { ok: true, value: { sku: '123', internal_id: '55' } })
  assert.equal(validateItem({ sku: '', internal_id: '1' }).field, 'sku')
  assert.equal(validateItem({ sku: '1E+12', internal_id: '1' }).field, 'sku')
  assert.equal(validateItem({ sku: 'x'.repeat(129), internal_id: '1' }).field, 'sku')
  for (const bad of ['', 'abc', '1.5', undefined, 5]) assert.equal(validateItem({ sku: 'A', internal_id: bad }).field, 'internal_id')
})

test('validatePaymentMethod needs a 1-3 digit clave and a type', () => {
  assert.deepEqual(validatePaymentMethod({ clave: ' 4 ', payment_type: ' 04 - Tarjeta ' }), { ok: true, value: { clave: '4', payment_type: '04 - Tarjeta' } })
  for (const bad of ['', 'a', '1234']) assert.equal(validatePaymentMethod({ clave: bad, payment_type: 'x' }).field, 'clave')
  assert.equal(validatePaymentMethod({ clave: '1', payment_type: '  ' }).field, 'payment_type')
  assert.equal(validatePaymentMethod({ clave: '1', payment_type: 'x'.repeat(129) }).field, 'payment_type')
})

test('isProtectedPaymentKey covers 1, 4 and 28 only', () => {
  assert.deepEqual(['1', '4', '28', '2', ' 28 '].map(isProtectedPaymentKey), [true, true, true, false, true])
})

test('validateLocation checks brand and four trimmed fields', () => {
  const input = { brand: 'ariat', store_name: ' Centro ', oracle_location: 'O', rep_id: 'R', shopify_location: 'S' }
  assert.deepEqual(validateLocation(input, ['ariat']), { ok: true, value: { ...input, store_name: 'Centro' } })
  assert.equal(validateLocation(input, ['stetson']).field, 'brand')
  for (const field of ['store_name', 'oracle_location', 'rep_id', 'shopify_location']) {
    assert.equal(validateLocation({ ...input, [field]: ' ' }, ['ariat']).field, field)
    assert.equal(validateLocation({ ...input, [field]: 'x'.repeat(129) }, ['ariat']).field, field)
  }
})
