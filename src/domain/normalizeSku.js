export const SCI_NOTATION = /^\d+(\.\d+)?[eE]\+?\d+$/

export function normalizeSku(raw) {
  return String(raw ?? '').trim().replace(/\.0+$/, '')
}

export function isSuspiciousSku(sku) {
  return SCI_NOTATION.test(sku)
}
