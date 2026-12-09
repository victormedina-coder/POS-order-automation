import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCatalogPlan,
  assertSafePlan,
  UnsafeCatalogPlanError,
} from '../src/domain/catalogSyncPlan.js'

const plan = (items, current = []) =>
  buildCatalogPlan(items, { ariat: current }, ['ariat']).brands[0]

test('two keys on one item map to the same ID', () => {
  const result = plan([{ id: '109078', upccode: '100001', custitem87: 'HAT-01' }])
  assert.deepEqual(result.inserts, [
    { sku: '100001', newInternalId: '109078' },
    { sku: 'HAT-01', newInternalId: '109078' },
  ])
})

test('identical double key is inserted once', () => {
  const result = plan([{ id: '1', upccode: 'ABC.0', custitem87: 'ABC' }])
  assert.deepEqual(result.inserts, [{ sku: 'ABC', newInternalId: '1' }])
})

test('ambiguous key is excluded', () => {
  const result = plan([
    { id: '1', upccode: 'X' },
    { id: '2', custitem87: 'X' },
  ])
  assert.equal(result.ambiguous, 1)
  assert.deepEqual(result.inserts, [])
})

test('Hat Doctor service is included without type or brand filter', () => {
  const result = plan([{ id: '109078', itemtype: 'Service', upccode: '100001' }])
  assert.equal(result.inserts[0].newInternalId, '109078')
})

test('CSV row absent in NetSuite is never scheduled for deletion', () => {
  const result = plan([], [{ sku: 'CSV-ONLY', internal_id: '7' }])
  assert.equal(result.inserts.length + result.updates.length, 0)
})

test('existing ambiguous CSV row is preserved', () => {
  const result = plan(
    [{ id: '1', upccode: 'X' }, { id: '2', custitem87: 'X' }],
    [{ sku: 'X', internal_id: '9' }]
  )
  assert.deepEqual(result.inserts, [])
  assert.deepEqual(result.updates, [])
})

test('guard allows 50 changes and blocks 51 on empty catalog', () => {
  const items = Array.from({ length: 51 }, (_, n) => ({
    id: String(n + 1),
    upccode: `SKU-${n}`,
  }))
  assert.doesNotThrow(() =>
    assertSafePlan(buildCatalogPlan(items.slice(0, 50), { ariat: [] }, ['ariat']))
  )
  assert.throws(
    () => assertSafePlan(buildCatalogPlan(items, { ariat: [] }, ['ariat'])),
    UnsafeCatalogPlanError
  )
})

test('no-key items are counted', () => {
  assert.equal(plan([{ id: '1', upccode: null, custitem87: null }]).noKey, 1)
})
test('scientific notation is excluded and counted without changing no-key meaning', () => {
  const result = plan([
    { id: '1', upccode: '7.5065E+12', custitem87: null },
    { id: '2', upccode: null, custitem87: null },
  ])
  assert.deepEqual(result.inserts, [])
  assert.equal(result.suspiciousSku, 1)
  assert.equal(result.noKey, 1)
})
