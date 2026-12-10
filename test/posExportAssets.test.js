import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import posExportAssetsRoutes from '../src/routes/posExportAssets.js'

async function build() {
  const app = Fastify()
  await app.register(posExportAssetsRoutes)
  return app
}

test('serves allowlisted assets with the right content type', async () => {
  const app = await build()
  const js = await app.inject('/pos-export/static/shared.js')
  assert.equal(js.statusCode, 200)
  assert.match(js.headers['content-type'], /application\/javascript/)
  const css = await app.inject('/pos-export/static/posExport.css')
  assert.equal(css.statusCode, 200)
  assert.match(css.headers['content-type'], /text\/css/)
  await app.close()
})

test('crud.js and audit.js are served as javascript', async () => {
  const app = await build()
  for (const name of ['crud.js', 'audit.js', 'catalog.js']) {
    const res = await app.inject('/pos-export/static/' + name)
    assert.equal(res.statusCode, 200, name)
    assert.match(res.headers['content-type'], /application\/javascript/)
    assert.ok(res.body.length > 100, name)
  }
  await app.close()
})

test('names outside the allowlist return 404', async () => {
  const app = await build()
  for (const name of ['secret.js', '..%2Fapp.js', '..%5C..%5C.env', '__proto__', 'posExport.shared.js']) {
    const res = await app.inject('/pos-export/static/' + name)
    assert.equal(res.statusCode, 404, name)
  }
  await app.close()
})
