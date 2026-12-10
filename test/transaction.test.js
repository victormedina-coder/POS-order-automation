import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'catalog-transaction-'))
process.env.DATABASE_PATH = join(dir, 'catalog.db')
const { default: db } = await import('../src/db/client.js')
const { withImmediateTransaction } = await import('../src/db/transaction.js')
after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })

test('preserves the original error when SQLite has already ended the transaction', () => {
  const original = new Error('action failed')
  assert.throws(() => withImmediateTransaction(() => {
    db.exec('ROLLBACK')
    throw original
  }), error => error === original)
})
