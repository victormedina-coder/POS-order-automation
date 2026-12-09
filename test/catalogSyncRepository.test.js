import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tempDir = mkdtempSync(join(tmpdir(), 'catalog-sync-repo-'))
process.env.DATABASE_PATH = join(tempDir, 'catalog.db')

const { runMigrations } = await import('../src/db/schema.js')
const repository = await import('../src/infrastructure/catalogSyncRepository.js')
const { default: db } = await import('../src/db/client.js')
runMigrations()

after(() => {
  db.close()
  rmSync(tempDir, { recursive: true, force: true })
})

test('applyPlan commits items and old/new audit rows atomically', () => {
  db.prepare(`
    INSERT INTO catalog_items (brand, sku, internal_id)
    VALUES ('ariat', 'EXISTING', '10')
  `).run()
  const runId = repository.recordRun('apply', 'operator@example.test', 'operator@example.test')
  repository.applyPlan(runId, {
    brands: [{
      brand: 'ariat',
      inserts: [{ sku: 'NEW', newInternalId: '20' }],
      updates: [{
        sku: 'EXISTING',
        oldInternalId: '10',
        newInternalId: '11',
      }],
    }],
  }, { brands: [{ brand: 'ariat', inserts: 1, updates: 1 }] })

  const items = db.prepare(`
    SELECT sku, internal_id FROM catalog_items
    WHERE brand = 'ariat' AND sku IN ('NEW', 'EXISTING')
    ORDER BY sku
  `).all().map((row) => ({ ...row }))
  assert.deepEqual(items, [
    { sku: 'EXISTING', internal_id: '11' },
    { sku: 'NEW', internal_id: '20' },
  ])

  const changes = db.prepare(`
    SELECT sku, old_internal_id, new_internal_id
    FROM catalog_sync_changes WHERE run_id = ? ORDER BY sku
  `).all(runId).map((row) => ({ ...row }))
  assert.deepEqual(changes, [
    { sku: 'EXISTING', old_internal_id: '10', new_internal_id: '11' },
    { sku: 'NEW', old_internal_id: null, new_internal_id: '20' },
  ])

  const last = repository.getLastCatalogSyncRun()
  assert.equal(last.id, runId)
  assert.equal(last.status, 'ok')
  assert.equal(last.approved_by, 'operator@example.test')
  assert.deepEqual(last.summary, {
    brands: [{ brand: 'ariat', inserts: 1, updates: 1 }],
  })
})

test('applyPlan rolls back catalog and audit if a later row fails', () => {
  const runId = repository.recordRun('apply')
  assert.throws(() => repository.applyPlan(runId, {
    brands: [{
      brand: 'ariat',
      inserts: [
        { sku: 'FIRST', newInternalId: '30' },
        { sku: null, newInternalId: '31' },
      ],
      updates: [],
    }],
  }, {}))

  assert.equal(
    db.prepare(`
      SELECT COUNT(*) AS count FROM catalog_items
      WHERE brand = 'ariat' AND sku = 'FIRST'
    `).get().count,
    0
  )
  assert.equal(
    db.prepare(`
      SELECT COUNT(*) AS count FROM catalog_sync_changes WHERE run_id = ?
    `).get(runId).count,
    0
  )
})

test('startup recovery closes running runs as ABANDONED', () => {
  const runId = repository.recordRun('dry', 'operator@example.test')
  assert.equal(repository.recoverAbandonedCatalogSyncRuns() >= 1, true)

  const row = db.prepare(`
    SELECT status, error_code, finished_at
    FROM catalog_sync_runs WHERE id = ?
  `).get(runId)
  assert.equal(row.status, 'error')
  assert.equal(row.error_code, 'ABANDONED')
  assert.ok(row.finished_at)
  assert.equal(repository.recoverAbandonedCatalogSyncRuns(), 0)
})
