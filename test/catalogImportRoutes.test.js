import { test } from 'node:test'
import assert from 'node:assert/strict'
import catalogImportRoutes from '../src/routes/catalogImport.js'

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
