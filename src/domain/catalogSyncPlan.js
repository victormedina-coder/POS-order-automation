import { normalizeSku, isSuspiciousSku } from './normalizeSku.js'

export class UnsafeCatalogPlanError extends Error {
  constructor(threshold, changes) {
    super('Catalog sync exceeds the safety threshold')
    this.name = 'UnsafeCatalogPlanError'
    this.threshold = threshold
    this.changes = changes
  }
}

export function buildCatalogPlan(items, currentRows) {
  const owners = new Map()
  let noKeyItems = 0
  let suspiciousSku = 0

  for (const item of items) {
    const id = String(item.id ?? '').trim()
    if (!/^\d+$/.test(id)) throw new Error('NetSuite item has invalid id')
    const keys = new Set([normalizeSku(item.upccode), normalizeSku(item.custitem87)].filter(Boolean))
    if (keys.size === 0) noKeyItems++
    for (const sku of keys) {
      if (isSuspiciousSku(sku)) {
        suspiciousSku++
        continue
      }
      if (!owners.has(sku)) owners.set(sku, new Set())
      owners.get(sku).add(id)
    }
  }

  const ambiguousKeys = []
  const unique = new Map()
  for (const [sku, ids] of owners) {
    if (ids.size > 1) ambiguousKeys.push(sku)
    else unique.set(sku, ids.values().next().value)
  }

  const existing = new Map(currentRows.map(row => [row.sku, String(row.internal_id)]))
  const inserts = []
  const updates = []
  let unchanged = 0
  for (const [sku, newInternalId] of unique) {
    const oldInternalId = existing.get(sku)
    if (oldInternalId === undefined) inserts.push({ sku, newInternalId })
    else if (oldInternalId === newInternalId) unchanged++
    else updates.push({ sku, oldInternalId, newInternalId })
  }

  const currentCount = currentRows.length
  const threshold = Math.max(50, Math.floor(currentCount * 0.05))
  return {
    inserts, updates, unchanged, ambiguousKeys, noKeyItems, suspiciousSku,
    currentCount, threshold, blocked: inserts.length + updates.length > threshold,
  }
}

export function assertSafePlan(plan) {
  if (plan.blocked) {
    throw new UnsafeCatalogPlanError(plan.threshold, plan.inserts.length + plan.updates.length)
  }
}
