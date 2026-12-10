import db from '../db/client.js'

const now = () => new Date().toISOString()

export function readCurrent() {
  return db.prepare('SELECT sku, internal_id FROM catalog_items ORDER BY sku').all()
}

export function recordRun(mode, actorEmail = null, approvedBy = null) {
  const result = db.prepare(`
    INSERT INTO catalog_sync_runs
      (mode, status, started_at, actor_email, approved_by)
    VALUES (?, 'running', ?, ?, ?)
  `).run(mode, now(), actorEmail, approvedBy)
  return Number(result.lastInsertRowid)
}

export function finishRun(runId, status, summary = null, errorCode = null) {
  db.prepare(`
    UPDATE catalog_sync_runs
    SET status = ?, finished_at = ?, summary_json = ?, error_code = ?
    WHERE id = ?
  `).run(
    status,
    now(),
    summary === null ? null : JSON.stringify(summary),
    errorCode,
    runId
  )
}

export function applyPlan(runId, plan, summary) {
  const upsert = db.prepare(`
    INSERT INTO catalog_items (sku, internal_id)
    VALUES (?, ?)
    ON CONFLICT(sku)
    DO UPDATE SET internal_id = excluded.internal_id
  `)
  const change = db.prepare(`
    INSERT INTO catalog_sync_changes
      (run_id, brand, sku, old_internal_id, new_internal_id)
    VALUES (?, NULL, ?, ?, ?)
  `)

  db.exec('BEGIN IMMEDIATE')
  try {
    for (const item of plan.inserts) {
      upsert.run(item.sku, item.newInternalId)
      change.run(runId, item.sku, null, item.newInternalId)
    }
    for (const item of plan.updates) {
      upsert.run(item.sku, item.newInternalId)
      change.run(runId, item.sku, item.oldInternalId, item.newInternalId)
    }

    db.prepare(`
      UPDATE catalog_sync_runs
      SET status = 'ok', finished_at = ?, summary_json = ?
      WHERE id = ?
    `).run(now(), JSON.stringify(summary), runId)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

const RUN_COLUMNS = `id, mode, status, started_at, finished_at,
           actor_email, approved_by, summary_json, error_code`

function runFromRow(row) {
  const { summary_json: json, ...rest } = row
  return { ...rest, summary: json ? JSON.parse(json) : null }
}

export function getLastCatalogSyncRun() {
  const row = db.prepare(`SELECT ${RUN_COLUMNS} FROM catalog_sync_runs ORDER BY id DESC LIMIT 1`).get()
  return row ? runFromRow(row) : null
}

export function listRecentRuns(limit = 10) {
  return db.prepare(`SELECT ${RUN_COLUMNS} FROM catalog_sync_runs ORDER BY id DESC LIMIT ?`).all(limit).map(runFromRow)
}

// null = la corrida no existe.
export function listRunChanges(runId, limit = 100) {
  if (!db.prepare('SELECT 1 FROM catalog_sync_runs WHERE id = ?').get(runId)) return null
  const total = db.prepare('SELECT COUNT(*) AS n FROM catalog_sync_changes WHERE run_id = ?').get(runId).n
  const changes = db.prepare(`
    SELECT sku, old_internal_id, new_internal_id FROM catalog_sync_changes
    WHERE run_id = ? ORDER BY id LIMIT ?
  `).all(runId, limit).map(row => ({ ...row }))
  return { changes, total }
}

export function recoverAbandonedCatalogSyncRuns() {
  return db.prepare(`
    UPDATE catalog_sync_runs
    SET status = 'error', error_code = 'ABANDONED', finished_at = ?
    WHERE status = 'running'
  `).run(now()).changes
}
