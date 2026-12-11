import { normalizeSku } from './normalizeSku.js'

// No IO: the caller supplies the configured priority order.
export function mergeCatalogRows(rows, keyField, valueField, brandPriority) {
  const priority = new Map(brandPriority.map((brand, index) => [brand, index]))
  const ordered = [...rows].sort((left, right) => {
    const a = priority.get(left.brand) ?? Infinity
    const b = priority.get(right.brand) ?? Infinity
    return a - b || String(left.brand).localeCompare(String(right.brand))
  })
  const groups = new Map()
  for (const row of ordered) {
    const key = keyField === 'sku' ? normalizeSku(row[keyField]) : String(row[keyField] ?? '').trim()
    if (!key) continue
    const value = String(row[valueField] ?? '').trim()
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push({ brand: row.brand, value })
  }

  const merged = []
  const conflicts = []
  for (const [key, candidates] of groups) {
    const nonempty = candidates.filter(candidate => candidate.value !== '')
    const winner = nonempty[0] ?? candidates[0]
    merged.push({ [keyField]: key, [valueField]: winner.value })
    const values = [...new Set(nonempty.map(candidate => candidate.value))]
    if (values.length > 1) {
      conflicts.push({ key, winnerBrand: winner.brand, winnerValue: winner.value, values })
    }
  }
  return { rows: merged, conflicts }
}
