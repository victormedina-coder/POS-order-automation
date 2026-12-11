import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'catalog-sync-repo-'))
process.env.DATABASE_PATH = join(dir, 'catalog.db')
const { runMigrations } = await import('../src/db/schema.js')
const repository = await import('../src/infrastructure/catalogSyncRepository.js')
const { default: db } = await import('../src/db/client.js')
runMigrations()
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

test('applyPlan commits global items and audit rows with nullable brand', () => {
  db.prepare("INSERT INTO catalog_items (sku, internal_id) VALUES ('EXISTING', '10')").run()
  const runId = repository.recordRun('apply', 'operator@example.test', 'operator@example.test')
  const summary = { inserts: 1, updates: 1 }
  repository.applyPlan(runId, {
    inserts: [{ sku: 'NEW', newInternalId: '20' }],
    updates: [{ sku: 'EXISTING', oldInternalId: '10', newInternalId: '11' }],
  }, summary)
  assert.deepEqual(repository.readCurrent().map(row => ({ ...row })), [
    { sku: 'EXISTING', internal_id: '11' }, { sku: 'NEW', internal_id: '20' },
  ])
  const changes = db.prepare('SELECT brand, sku, old_internal_id, new_internal_id FROM catalog_sync_changes WHERE run_id = ? ORDER BY sku').all(runId).map(row => ({ ...row }))
  assert.deepEqual(changes, [
    { brand: null, sku: 'EXISTING', old_internal_id: '10', new_internal_id: '11' },
    { brand: null, sku: 'NEW', old_internal_id: null, new_internal_id: '20' },
  ])
  const completed = repository.getLastCatalogSyncRun()
  assert.deepEqual(completed.summary, summary)
  assert.equal(completed.status, 'ok')
  assert.equal(completed.approved_by, 'operator@example.test')
  assert.ok(Number.isFinite(Date.parse(completed.finished_at)))
})

test('applyPlan rolls back catalog and audit on error', () => {
  const runId = repository.recordRun('apply')
  assert.throws(() => repository.applyPlan(runId, {
    inserts: [{ sku: 'FIRST', newInternalId: '30' }, { sku: null, newInternalId: '31' }],
    updates: [],
  }, {}))
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM catalog_items WHERE sku = 'FIRST'").get().count, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catalog_sync_changes WHERE run_id = ?').get(runId).count, 0)
})

test('applyPlan preserves the write error when SQLite rolls back the transaction', () => {
  const runId = repository.recordRun('apply')
  db.exec(`CREATE TEMP TRIGGER fail_catalog_sync_write BEFORE INSERT ON catalog_items
    WHEN NEW.sku = 'ROLLBACK_TRIGGER'
    BEGIN SELECT RAISE(ROLLBACK, 'injected write failure'); END`)
  try {
    assert.throws(() => repository.applyPlan(runId, {
      inserts: [
        { sku: 'BEFORE_TRIGGER', newInternalId: '40' },
        { sku: 'ROLLBACK_TRIGGER', newInternalId: '41' },
      ],
      updates: [],
    }, {}), /injected write failure/)
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM catalog_items WHERE sku = 'BEFORE_TRIGGER'").get().count, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catalog_sync_changes WHERE run_id = ?').get(runId).count, 0)
  } finally {
    db.exec('DROP TRIGGER fail_catalog_sync_write')
  }
})

test('startup recovery closes running runs as ABANDONED', () => {
  const runId = repository.recordRun('dry', 'operator@example.test')
  assert.equal(repository.recoverAbandonedCatalogSyncRuns() >= 1, true)
  const recovered = db.prepare('SELECT status, error_code, finished_at FROM catalog_sync_runs WHERE id = ?').get(runId)
  assert.equal(recovered.status, 'error')
  assert.equal(recovered.error_code, 'ABANDONED')
  assert.ok(Number.isFinite(Date.parse(recovered.finished_at)))
  assert.equal(repository.recoverAbandonedCatalogSyncRuns(), 0)
})

test('listRecentRuns returns the newest runs first with parsed summary; listRunChanges pages and signals missing runs', () => {
  const runId = repository.recordRun('apply', null, null)
  repository.applyPlan(runId, {
    inserts: [{ sku: 'R1', newInternalId: '1' }, { sku: 'R2', newInternalId: '2' }], updates: [],
  }, { inserts: 2, updates: 0 })
  const [latest, ...older] = repository.listRecentRuns(2)
  assert.equal(latest.id, runId)
  assert.deepEqual(latest.summary, { inserts: 2, updates: 0 })
  assert.equal(older.length, 1)
  assert.equal(repository.listRecentRuns(1).length, 1)
  assert.deepEqual(repository.listRunChanges(runId, 1), { changes: [{ sku: 'R1', old_internal_id: null, new_internal_id: '1' }], total: 2 })
  assert.equal(repository.listRunChanges(999999), null)
})
