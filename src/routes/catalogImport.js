import { requireAuth, requireXhr, sessionEmail } from '../middleware/requireAuth.js'
import { bulkUpsert, DuplicateLocationsError, listAllLocations, listAllPaymentMethods } from '../services/catalog.js'
import { listBrands } from '../config/brands.js'
import { parse } from 'csv-parse/sync'
import {
  EXPECTED_COLUMNS,
  COLUMN_ALIASES,  // re-exportado por si algún consumidor lo necesita
  normalizeKey,
  normalizeRecords,
} from '../services/catalogNormalize.js'

export default async function catalogImportRoutes(fastify) {
  fastify.get('/catalog/locations', { preHandler: requireAuth }, async (request, reply) => {
    const brand = request.query.brand ?? undefined
    return { ok: true, locations: listAllLocations(brand) }
  })

  fastify.get('/catalog/payment-methods', { preHandler: requireAuth }, async (request, reply) => {
    return { ok: true, paymentMethods: listAllPaymentMethods() }
  })

  // mimetypes aceptados para importación CSV. Se acepta también por extensión .csv
  // porque algunos navegadores/SO (p.ej. Windows + Chrome) reportan un CSV legítimo
  // como application/octet-stream o cadena vacía. La validación real es el parseo.
  const ALLOWED_MIME = new Set([
    'text/csv', 'application/vnd.ms-excel', 'text/plain',
    'application/csv', 'application/octet-stream', '',
  ])
  const isAllowedCsv = (data) =>
    ALLOWED_MIME.has(data.mimetype) || /\.csv$/i.test(data.filename ?? '')

  // Límite más estricto en import (10/min) para evitar abuso de carga de archivos
  fastify.post('/catalog/import', {
    preHandler: [requireAuth, requireXhr],  // H-6: CSRF defense
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const table = request.query.table

    if (!EXPECTED_COLUMNS[table]) {
      return reply.status(400).send({ error: 'Parámetro table debe ser "items", "locations" o "payment_methods"' })
    }

    const brand = request.query.brand ?? undefined
    if (table === 'locations' && !listBrands().some(item => item.key === brand)) {
      return reply.status(400).send({ error: 'Marca inválida para sucursales' })
    }

    let data
    try {
      data = await request.file()
    } catch (err) {
      // @fastify/multipart lanza un error con código FST_REQ_FILE_TOO_LARGE cuando
      // se supera el límite configurado en app.js (CATALOG_MAX_UPLOAD_MB).
      if (err?.code === 'FST_REQ_FILE_TOO_LARGE') {
        request.log.error({ event: 'catalog_import_error', table, reason: 'file_too_large' }, 'catalog import: archivo excede el límite')
        return reply.status(413).send({ error: 'El archivo supera el tamaño máximo permitido' })
      }
      return reply.status(400).send({ error: 'Error procesando el archivo' })
    }

    if (!data) return reply.status(400).send({ error: 'No se recibió archivo' })

    // validar que sea CSV (por mimetype o por extensión) antes de leer el contenido.
    if (!isAllowedCsv(data)) {
      return reply.status(400).send({ error: 'Tipo de archivo no permitido. Se esperaba un archivo .csv' })
    }

    const startedAt = Date.now()

    let buffer
    try {
      buffer = await data.toBuffer()
    } catch (err) {
      // @fastify/multipart también puede lanzar FST_REQ_FILE_TOO_LARGE aquí si el
      // límite se excede mientras se drena el stream hacia el buffer.
      if (err?.code === 'FST_REQ_FILE_TOO_LARGE') {
        request.log.error({ event: 'catalog_import_error', table, brand, reason: 'file_too_large' }, 'catalog import: archivo excede el límite')
        return reply.status(413).send({ error: 'El archivo supera el tamaño máximo permitido' })
      }
      request.log.error({ event: 'catalog_import_error', table, brand, reason: 'buffer_read_failed', err: err?.message }, 'catalog import: fallo leyendo el archivo')
      return reply.status(400).send({ error: 'Error procesando el archivo' })
    }

    // Guarda contra truncamiento silencioso: si @fastify/multipart cortó el stream
    // porque se alcanzó el límite de tamaño, el archivo llega incompleto pero sin
    // lanzar error. Sin esta verificación se importarían filas de un CSV truncado
    // reportando éxito.
    if (data.file?.truncated === true) {
      request.log.error({ event: 'catalog_import_error', table, brand, reason: 'truncated' }, 'catalog import: archivo truncado por límite de tamaño')
      return reply.status(413).send({ error: 'El archivo supera el tamaño máximo permitido y fue truncado' })
    }

    const fileBytes = buffer.length
    const content = buffer.toString('utf-8')

    let raw
    try {
      raw = parse(content, { columns: true, skip_empty_lines: true, trim: true })
    } catch (err) {
      request.log.error({ event: 'catalog_import_error', table, brand, reason: 'csv_parse_failed', err: err?.message }, 'catalog import: fallo parseando CSV')
      return reply.status(400).send({ error: 'Error al parsear el archivo CSV' })
    }

    if (raw.length === 0) {
      return reply.status(400).send({ error: 'El archivo CSV no contiene filas de datos' })
    }

    // Validar los encabezados del CSV (ya normalizados) contra las columnas esperadas
    // de la tabla seleccionada. Detecta el caso de elegir la tabla equivocada en el
    // selector (p.ej. importar un CSV de pagos con la tabla "items"), que antes filtraba
    // todas las filas y devolvía "0 importados" silenciosamente.
    const headerKeys = Object.keys(raw[0]).map(k => normalizeKey(k, table))
    const missing = EXPECTED_COLUMNS[table].filter(c => !headerKeys.includes(c))
    if (missing.length > 0) {
      return reply.status(400).send({
        error: `El CSV no coincide con la tabla "${table}". Faltan columnas: ${missing.join(', ')}. `
          + `Encabezados encontrados: ${Object.keys(raw[0]).join(', ')}`,
      })
    }

    const actor = sessionEmail(request)
    if (!actor) return reply.status(401).send({ error: 'No autenticado' })

    const records = normalizeRecords(raw, table)
    let summary
    try {
      summary = bulkUpsert(table, records, brand, { actor, fileBytes })
    } catch (err) {
      if (err instanceof DuplicateLocationsError || (table === 'locations' && /UNIQUE/.test(err?.message ?? ''))) {
        request.log.warn({ event: 'catalog_import_error', table, brand, reason: 'duplicate_locations' }, 'catalog import: sucursales duplicadas')
        return reply.status(400).send({ error: err instanceof DuplicateLocationsError ? err.message : 'El CSV repite sucursales o Shopify locations' })
      }
      throw err
    }
    const elapsedMs = Date.now() - startedAt

    request.log.info(
      { event: 'catalog_import_complete', table, brand, fileBytes, ...summary, elapsedMs },
      'catalog import complete'
    )
    if (summary.skippedEmptySku > 0 || summary.duplicatesCollapsed > 0) {
      request.log.warn(
        { event: 'catalog_import_rows_dropped', table, brand, skippedEmptySku: summary.skippedEmptySku, duplicatesCollapsed: summary.duplicatesCollapsed },
        'catalog import: rows dropped'
      )
    }
    if (summary.suspiciousSku > 0) {
      request.log.warn(
        { event: 'catalog_import_suspicious_sku', table, brand, suspiciousSku: summary.suspiciousSku },
        'catalog import: SKUs en notación científica (posible export corrupto)'
      )
    }

    return { ok: true, table, ...summary, imported: summary.inserted }
  })
}
