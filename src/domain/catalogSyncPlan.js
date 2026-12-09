import { normalizeSku, isSuspiciousSku } from './normalizeSku.js'

export class UnsafeCatalogPlanError extends Error {
  constructor(brands) {
    super('Catalog sync exceeds the safety threshold')
    this.name = 'UnsafeCatalogPlanError'
    this.brands = brands
  }
}

export function buildCatalogPlan(items, currentByBrand, enabledBrands) {
  const owners = new Map()
  let noKeyItems = 0
  let suspiciousSku = 0

  for (const item of items) {
    const id = String(item.id ?? '').trim()
    if (!/^\d+$/.test(id)) throw new Error('NetSuite item has invalid id')

    const keys = new Set(
      [normalizeSku(item.upccode), normalizeSku(item.custitem87)].filter(Boolean)
    )
    // «Sin llave» conserva el significado medido en NetSuite:
    // ambas columnas vacías antes de descartar notación científica.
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

  const brands = enabledBrands.map(brand => {
    const current = currentByBrand[brand] ?? []
    const existing = new Map(current.map(row => [row.sku, String(row.internal_id)]))
    const inserts = []
    const updates = []
    let unchanged = 0

    for (const [sku, newInternalId] of unique) {
      const oldInternalId = existing.get(sku)
      if (oldInternalId === undefined) inserts.push({ sku, newInternalId })
      else if (oldInternalId === newInternalId) unchanged++
      else updates.push({ sku, oldInternalId, newInternalId })
    }

    const threshold = Math.max(50, Math.floor(current.length * 0.05))
    return {
      brand,
      currentCount: current.length,
      inserts,
      updates,
      unchanged,
      ambiguous: ambiguousKeys.length,
      noKey: noKeyItems,
      suspiciousSku,
      threshold,
      blocked: inserts.length + updates.length > threshold,
    }
  })

  return { brands, ambiguousKeys, noKeyItems, suspiciousSku }
}

export function assertSafePlan(plan) {
  const blocked = plan.brands.filter(brand => brand.blocked).map(brand => brand.brand)
  if (blocked.length) throw new UnsafeCatalogPlanError(blocked)
}
