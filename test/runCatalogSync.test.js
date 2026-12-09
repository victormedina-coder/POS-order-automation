import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runCatalogSync } from '../src/application/runCatalogSync.js'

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
    readCurrent(brands) {
      return Object.fromEntries(brands.map(brand => [brand, []]))
    },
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
  assert.equal(result.summary.brands[0].inserts, 51)
  assert.equal(f.calls.apply, 0)
  assert.deepEqual(f.calls.recorded[0], ['dry', 'operator@example.test', null])
})

test('scheduled apply blocks above threshold for every brand', async () => {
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

  release([{ id: '1', upccode: 'SKU-1' }])
  assert.equal((await first).status, 'ok')
})
