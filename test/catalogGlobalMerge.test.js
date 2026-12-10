import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeCatalogRows } from '../src/domain/catalogGlobalMerge.js'

const priorities = ['ariat', 'stetson', 'western brothers', 'happy socks']

test('normalizes SKU and chooses nonempty value over priority', () => {
  const result = mergeCatalogRows([
    { brand: 'ariat', sku: ' ABC.0 ', internal_id: '' },
    { brand: 'stetson', sku: 'ABC', internal_id: '123' },
  ], 'sku', 'internal_id', priorities)
  assert.deepEqual(result.rows, [{ sku: 'ABC', internal_id: '123' }])
  assert.deepEqual(result.conflicts, [])
})

test('keeps empty value when every brand is empty', () => {
  const result = mergeCatalogRows([
    { brand: 'ariat', clave: ' 1 ', payment_type: ' ' },
    { brand: 'stetson', clave: '1', payment_type: '' },
  ], 'clave', 'payment_type', priorities)
  assert.deepEqual(result.rows, [{ clave: '1', payment_type: '' }])
})

test('records conflicting nonempty values and applies configured priority', () => {
  const result = mergeCatalogRows([
    { brand: 'stetson', clave: '1', payment_type: 'B' },
    { brand: 'ariat', clave: '1', payment_type: 'A' },
  ], 'clave', 'payment_type', priorities)
  assert.deepEqual(result.rows, [{ clave: '1', payment_type: 'A' }])
  assert.equal(result.conflicts.length, 1)
  assert.deepEqual(result.conflicts[0].values, ['A', 'B'])
})

test('unconfigured brands sort alphabetically after configured brands', () => {
  const result = mergeCatalogRows([
    { brand: 'zebra', sku: 'X', internal_id: 'Z' },
    { brand: 'alpha', sku: 'X', internal_id: 'A' },
  ], 'sku', 'internal_id', priorities)
  assert.equal(result.rows[0].internal_id, 'A')
})
