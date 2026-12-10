import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCatalogPlan, assertSafePlan, UnsafeCatalogPlanError } from '../src/domain/catalogSyncPlan.js'

test('plans one global insert for a shared key', () => {
  const plan = buildCatalogPlan([{ id: '7', upccode: 'ABC.0' }], [])
  assert.deepEqual(plan.inserts, [{ sku: 'ABC', newInternalId: '7' }])
  assert.equal(plan.currentCount, 0)
})

test('updates once and never deletes rows absent from NetSuite', () => {
  const plan = buildCatalogPlan([{ id: '7', upccode: 'A' }], [
    { sku: 'A', internal_id: '1' }, { sku: 'CSV-ONLY', internal_id: '2' },
  ])
  assert.deepEqual(plan.updates, [{ sku: 'A', oldInternalId: '1', newInternalId: '7' }])
  assert.equal(plan.inserts.length, 0)
})

test('ambiguous keys are preserved and excluded', () => {
  const plan = buildCatalogPlan([
    { id: '1', upccode: 'X' }, { id: '2', custitem87: 'X' },
  ], [{ sku: 'X', internal_id: '9' }])
  assert.deepEqual(plan.ambiguousKeys, ['X'])
  assert.deepEqual(plan.updates, [])
})

test('threshold uses global count and blocks only above max(50, 5%)', () => {
  const items = Array.from({ length: 51 }, (_, n) => ({ id: String(n + 1), upccode: `SKU-${n}` }))
  assert.doesNotThrow(() => assertSafePlan(buildCatalogPlan(items.slice(0, 50), [])))
  assert.throws(() => assertSafePlan(buildCatalogPlan(items, [])), UnsafeCatalogPlanError)
  const current = Array.from({ length: 2000 }, (_, n) => ({ sku: `OLD-${n}`, internal_id: '1' }))
  const plan = buildCatalogPlan(items, current)
  assert.equal(plan.threshold, 100)
  assert.equal(plan.blocked, false)
})

test('no-key and suspicious SKU counts remain separate', () => {
  const plan = buildCatalogPlan([
    { id: '1', upccode: '7.5065E+12' },
    { id: '2', upccode: null, custitem87: null },
  ], [])
  assert.equal(plan.suspiciousSku, 1)
  assert.equal(plan.noKeyItems, 1)
  assert.deepEqual(plan.inserts, [])
})

test('both distinct keys on one item map to the same internal ID', () => {
  const plan = buildCatalogPlan([{ id: '42', upccode: 'UPC-42', custitem87: 'SKU-42' }], [])
  assert.deepEqual(plan.inserts, [
    { sku: 'UPC-42', newInternalId: '42' },
    { sku: 'SKU-42', newInternalId: '42' },
  ])
  assert.deepEqual(plan.ambiguousKeys, [])
})

test('identical keys on one item produce only one insert', () => {
  const plan = buildCatalogPlan([{ id: '43', upccode: 'SAME', custitem87: 'SAME' }], [])
  assert.deepEqual(plan.inserts, [{ sku: 'SAME', newInternalId: '43' }])
})

test('Hat Doctor items are included regardless of item type', () => {
  const plan = buildCatalogPlan([
    { id: '44', upccode: 'HAT-DOCTOR', itemtype: 'NonInvtPart' },
  ], [])
  assert.deepEqual(plan.inserts, [{ sku: 'HAT-DOCTOR', newInternalId: '44' }])
})
