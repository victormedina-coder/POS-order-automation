import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'catalog-sync-routes-'))
process.env.DATABASE_PATH = join(dir, 'catalog.db')
const { runMigrations } = await import('../src/db/schema.js')
const { default: db } = await import('../src/db/client.js')
const { runCatalogSync } = await import('../src/application/runCatalogSync.js')
const { default: catalogSyncRoutes } = await import('../src/routes/catalogSync.js')
runMigrations()
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

test('/catalog/sync/status exposes active progress and clears it after completion', async () => {
  const routes = new Map()
  const fastify = {
    get(path, _options, handler) { routes.set(`GET ${path}`, handler) },
    post(path, _options, handler) { routes.set(`POST ${path}`, handler) },
  }
  await catalogSyncRoutes(fastify)
  const statusHandler = routes.get('GET /catalog/sync/status')
  assert.equal(typeof statusHandler, 'function')

  let release
  const source = {
    async readActiveItems(onPage) {
      onPage({ count: 1, lastId: 1, totalResults: 2 })
      await new Promise(resolve => { release = resolve })
      return [{ id: '1', upccode: 'SKU-1' }]
    },
  }
  const repository = {
    recordRun() { return 100 },
    readCurrent() { return [] },
    finishRun() {},
  }
  const log = { info() {}, warn() {}, error() {} }
  const run = runCatalogSync({ dryRun: true }, { source, repository, log })
  const active = await statusHandler()
  assert.equal(active.progress.runId, 100)
  assert.equal(active.progress.rowsRead, 1)
  assert.equal(active.progress.totalRows, 2)
  assert.ok(active.progress.elapsedMs >= 0)
  release()
  await run
  assert.equal((await statusHandler()).progress, null)
})
