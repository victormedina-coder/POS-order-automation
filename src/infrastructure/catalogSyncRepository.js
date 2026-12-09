import db from '../db/client.js'

const now = () => new Date().toISOString()

export function readCurrent(brands) {
  const query = db.prepare(
    'SELECT sku, internal_id FROM catalog_items WHERE brand = ? ORDER BY sku'
  )
  return Object.fromEntries(brands.map(brand => [brand, query.all(brand)]))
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
    INSERT INTO catalog_items (brand, sku, internal_id)
    VALUES (?, ?, ?)
    ON CONFLICT(brand, sku)
    DO UPDATE SET internal_id = excluded.internal_id
  `)
  const change = db.prepare(`
    INSERT INTO catalog_sync_changes
      (run_id, brand, sku, old_internal_id, new_internal_id)
    VALUES (?, ?, ?, ?, ?)
  `)

  db.exec('BEGIN IMMEDIATE')
  try {
    for (const brandPlan of plan.brands) {
      for (const item of brandPlan.inserts) {
        upsert.run(brandPlan.brand, item.sku, item.newInternalId)
        change.run(runId, brandPlan.brand, item.sku, null, item.newInternalId)
      }
      for (const item of brandPlan.updates) {
        upsert.run(brandPlan.brand, item.sku, item.newInternalId)
        change.run(
          runId,
          brandPlan.brand,
          item.sku,
          item.oldInternalId,
          item.newInternalId
        )
      }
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

export function getLastCatalogSyncRun() {
  const row = db.prepare(`
    SELECT id, mode, status, started_at, finished_at,
           actor_email, approved_by, summary_json, error_code
    FROM catalog_sync_runs
    ORDER BY id DESC
    LIMIT 1
  `).get()
  if (!row) return null
  const { summary_json: json, ...rest } = row
  return { ...rest, summary: json ? JSON.parse(json) : null }
}

export function recoverAbandonedCatalogSyncRuns() {
  return db.prepare(`
    UPDATE catalog_sync_runs
    SET status = 'error', error_code = 'ABANDONED', finished_at = ?
    WHERE status = 'running'
  `).run(now()).changes
}
