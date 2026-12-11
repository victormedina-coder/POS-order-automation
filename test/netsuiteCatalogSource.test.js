import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createNetSuiteCatalogSource,
} from '../src/infrastructure/netsuiteCatalogSource.js'

test('keyset paging reads active rows including unkeyed', async () => {
  const calls = []
  const client = {
    async queryPage(sql, offset, limit) {
      calls.push({ sql, offset, limit })
      return calls.length === 1
        ? {
            items: [
              { id: '1', upccode: null, custitem87: null },
              { id: '2', upccode: 'A' },
            ],
            hasMore: true,
          }
        : { items: [{ id: '3', custitem87: 'B' }], hasMore: false }
    },
  }

  const rows = await createNetSuiteCatalogSource(client).readActiveItems()
  assert.equal(rows.length, 3)
  assert.equal(rows[0].upccode, null)
  assert.match(calls[1].sql, /id > 2/)
  assert.deepEqual(calls.map(call => call.offset), [0, 0])
  assert.ok(calls.every(call => call.limit === 1000))
})

test('rejects nonmonotonic IDs', async () => {
  const client = {
    async queryPage() {
      return {
        items: [{ id: '2' }, { id: '1' }],
        hasMore: false,
      }
    },
  }
  await assert.rejects(
    createNetSuiteCatalogSource(client).readActiveItems(),
    { kind: 'RESPONSE' }
  )
})

test('passes remaining totalResults to progress callback', async () => {
  const pages = []
  const client = { async queryPage() { return {
    items: [{ id: '1', upccode: 'A' }], hasMore: false, totalResults: 4,
  } } }
  await createNetSuiteCatalogSource(client).readActiveItems(page => pages.push(page))
  assert.deepEqual(pages, [{ count: 1, lastId: 1, totalResults: 4 }])
})
