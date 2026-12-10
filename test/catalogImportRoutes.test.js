import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// catalogImport -> services/catalog -> db/client abre la base al importarse: fijar la ruta antes.
const dir = mkdtempSync(join(tmpdir(), 'catalog-import-routes-'))
process.env.DATABASE_PATH = join(dir, 'catalog.db')
const { default: catalogImportRoutes } = await import('../src/routes/catalogImport.js')
const { default: db } = await import('../src/db/client.js')
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

test('locations import rejects missing and unknown brand before reading upload', async () => {
  const routes = new Map()
  const fastify = {
    get(path, _options, handler) { routes.set(`GET ${path}`, handler) },
    post(path, _options, handler) { routes.set(`POST ${path}`, handler) },
    delete(path, _options, handler) { routes.set(`DELETE ${path}`, handler) },
  }
  await catalogImportRoutes(fastify)
  assert.equal(routes.has('DELETE /catalog/clear'), false)
  const handler = routes.get('POST /catalog/import')
  for (const brand of [undefined, 'unknown']) {
    let fileRead = false
    const request = { query: { table: 'locations', brand }, file() { fileRead = true }, log: { error() {} } }
    const reply = { status(code) { this.code = code; return this }, send(body) { this.body = body; return body } }
    await handler(request, reply)
    assert.equal(reply.code, 400)
    assert.equal(fileRead, false)
  }
})
