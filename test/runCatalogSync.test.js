import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runCatalogSync, getCatalogSyncProgress } from '../src/application/runCatalogSync.js'

const silentLog = { info() {}, warn() {}, error() {} }

function fixture(itemCount) {
  const items = Array.from({ length: itemCount }, (_, index) => ({
    id: String(index + 1),
    upccode: `SKU-${index}`,
  }))
  const calls = { apply: 0, finished: [], recorded: [] }
  const repository = {
    recordRun(...args) {
      calls.recorded.push(args)
      return 1
    },
    readCurrent() { return [] },
    finishRun(...args) {
      calls.finished.push(args)
    },
    applyPlan() {
      calls.apply++
    },
  }
  const source = { async readActiveItems() { return items } }
  return { calls, repository, source }
}

test('dry run records actor and never applies catalog changes', async () => {
  const f = fixture(51)
  const result = await runCatalogSync(
    { dryRun: true, actorEmail: 'operator@example.test' },
    { source: f.source, repository: f.repository, log: silentLog }
  )
  assert.equal(result.status, 'ok')
  assert.equal(result.summary.inserts, 51)
  assert.equal(f.calls.apply, 0)
  assert.deepEqual(f.calls.recorded[0], ['dry', 'operator@example.test', null])
})

test('scheduled apply blocks above global threshold', async () => {
  const f = fixture(51)
  const result = await runCatalogSync(
    { dryRun: false },
    { source: f.source, repository: f.repository, log: silentLog }
  )
  assert.equal(result.status, 'blocked')
  assert.equal(f.calls.apply, 0)
})

test('explicit manual approval applies above threshold and records email', async () => {
  const f = fixture(51)
  const result = await runCatalogSync(
    {
      dryRun: false,
      actorEmail: 'operator@example.test',
      approvedBy: 'operator@example.test',
    },
    { source: f.source, repository: f.repository, log: silentLog }
  )
  assert.equal(result.status, 'ok')
  assert.equal(f.calls.apply, 1)
  assert.deepEqual(f.calls.recorded[0], [
    'apply',
    'operator@example.test',
    'operator@example.test',
  ])
})

test('source failure leaves an error audit row without exposing details', async () => {
  const f = fixture(0)
  f.source.readActiveItems = async () => { throw new Error('sensitive marker') }
  await assert.rejects(
    runCatalogSync(
      { dryRun: true },
      { source: f.source, repository: f.repository, log: silentLog }
    )
  )
  assert.equal(f.calls.finished[0][1], 'error')
  assert.equal(f.calls.finished[0][3], 'INTERNAL')
  assert.equal(getCatalogSyncProgress(), null)
})

test('a second concurrent run returns busy without recording another run', async () => {
  const f = fixture(1)
  let release
  f.source.readActiveItems = () => new Promise(resolve => {
    release = resolve
  })

  const first = runCatalogSync(
    { dryRun: true },
    { source: f.source, repository: f.repository, log: silentLog }
  )

  // La primera llamada alcanza readActiveItems sin esperar I/O externo.
  const second = await runCatalogSync(
    { dryRun: true },
    { source: f.source, repository: f.repository, log: silentLog }
  )
  assert.deepEqual(second, { status: 'busy' })
  assert.equal(f.calls.recorded.length, 1)
  const snapshot = getCatalogSyncProgress()
  assert.equal(snapshot.runId, 1)
  assert.equal(snapshot.mode, 'dry')
  assert.equal(snapshot.rowsRead, 0)
  assert.equal(snapshot.totalRows, null)
  assert.ok(snapshot.elapsedMs >= 0)

  release([{ id: '1', upccode: 'SKU-1' }])
  assert.equal((await first).status, 'ok')
  assert.equal(getCatalogSyncProgress(), null)
})

test('page progress uses rows read before page plus remaining totalResults', async () => {
  const f = fixture(0)
  let releaseFirst
  let releaseSecond
  f.source.readActiveItems = async onPage => {
    onPage({ count: 2, totalResults: 5, lastId: 2 })
    await new Promise(resolve => { releaseFirst = resolve })
    onPage({ count: 2, totalResults: 3, lastId: 4 })
    await new Promise(resolve => { releaseSecond = resolve })
    return []
  }
  const run = runCatalogSync({ dryRun: true }, { source: f.source, repository: f.repository, log: silentLog })
  assert.equal(getCatalogSyncProgress().rowsRead, 2)
  assert.equal(getCatalogSyncProgress().totalRows, 5)
  releaseFirst()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(getCatalogSyncProgress().rowsRead, 4)
  assert.equal(getCatalogSyncProgress().totalRows, 5)
  releaseSecond()
  await run
  assert.equal(getCatalogSyncProgress(), null)
})

test('unknown page total preserves null totalRows while counting rows', async () => {
  const f = fixture(0)
  let release
  f.source.readActiveItems = async onPage => {
    onPage({ count: 1, totalResults: null, lastId: 1 })
    await new Promise(resolve => { release = resolve })
    return [{ id: '1', upccode: 'SKU-1' }]
  }
  const run = runCatalogSync({ dryRun: true }, { source: f.source, repository: f.repository, log: silentLog })
  const progress = getCatalogSyncProgress()
  assert.equal(progress.rowsRead, 1)
  assert.equal(progress.totalRows, null)
  release()
  await run
  assert.equal(getCatalogSyncProgress(), null)
})

// Solo prueba el estado en proceso: /catalog/sync/status NO puede observar 'applying'
// porque applyPlan es síncrono y bloquea el event loop; la UI infiere esa fase por sí misma.
test('in-process progress.phase is reading while paging and applying right before applyPlan', async () => {
  const f = fixture(3)
  const seen = []
  f.source.readActiveItems = async onPage => {
    onPage({ count: 3, lastId: 3, totalResults: 3 })
    seen.push(getCatalogSyncProgress().phase)
    return [{ id: '1', upccode: 'A' }]
  }
  f.repository.applyPlan = () => { seen.push(getCatalogSyncProgress().phase) }
  await runCatalogSync(
    { dryRun: false, approvedBy: 'operator@example.test' },
    { source: f.source, repository: f.repository, log: silentLog }
  )
  assert.deepEqual(seen, ['reading', 'applying'])
  assert.equal(getCatalogSyncProgress(), null)
})
