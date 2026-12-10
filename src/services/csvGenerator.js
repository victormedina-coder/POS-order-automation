// Neutraliza CSV injection. Los saltos de línea se normalizan a espacio: ningún campo
// legítimo del export los lleva, y así no puede nacer una línea nueva que empiece con '='.
function sanitizeCsvValue(raw) {
  const s = String(raw ?? '').replace(/\r\n|\r|\n/g, ' ')
  // \s* cubre espacios previos (p. ej. "\n=1" normalizado a " =1")
  return /^\s*[=+\-@]|^\t/.test(s) ? `'${s}` : s
}

// RFC 4180: entrecomilla si hay coma o comilla (los saltos ya no llegan aquí)
function escapeCsvField(val) {
  return /[",]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val
}

export function generateCSV(rows) {
  if (rows.length === 0) return ''

  const headers = Object.keys(rows[0])
  const lines = [headers.join(',')]

  for (const row of rows) {
    lines.push(headers.map(h => escapeCsvField(sanitizeCsvValue(row[h]))).join(','))
  }

  return lines.join('\n')
}
