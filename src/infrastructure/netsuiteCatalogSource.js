import { NetSuiteError } from './netsuiteClient.js'

const PAGE_SIZE = 1000

export function createNetSuiteCatalogSource(client) {
  return {
    async readActiveItems(onPage = () => {}) {
      const items = []
      let lastId = 0

      for (;;) {
        const sql =
          'SELECT id, upccode, custitem87 FROM item ' +
          `WHERE isinactive = 'F' AND id > ${lastId} ORDER BY id`
        const page = await client.queryPage(sql, 0, PAGE_SIZE)

        if (
          page.items.length > PAGE_SIZE ||
          (page.hasMore && page.items.length === 0)
        ) {
          throw new NetSuiteError('RESPONSE')
        }

        for (const item of page.items) {
          const id = Number(item.id)
          if (!Number.isSafeInteger(id) || id <= lastId) {
            throw new NetSuiteError('RESPONSE')
          }
          items.push(item)
          lastId = id
        }

        onPage({ count: page.items.length, lastId, totalResults: page.totalResults ?? null })
        if (!page.hasMore) return items
      }
    },
  }
}
