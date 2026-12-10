import { requireAuth, requireXhr, sessionEmail } from '../middleware/requireAuth.js'
import { createCatalogCrud } from '../application/catalogCrud.js'
import { listItemsPage, listAudit, AUDIT_TABLES, MAX_PAGE_SIZE } from '../infrastructure/catalogCrudRepository.js'

const text = { type: 'string', maxLength: 256 }
const strict = (properties, required) => ({ type: 'object', additionalProperties: false, required, properties })
const paging = { page: { type: 'integer', minimum: 1, maximum: 100000 }, pageSize: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE } }

const itemBody = strict({ sku: text, internal_id: text }, ['sku', 'internal_id'])
const itemUpdateBody = strict({ internal_id: text }, ['internal_id'])
const locationFields = { store_name: text, oracle_location: text, rep_id: text, shopify_location: text }
const locationBody = strict({ brand: text, ...locationFields }, ['brand', ...Object.keys(locationFields)])
const locationUpdateBody = strict(locationFields, Object.keys(locationFields))
const paymentBody = strict({ clave: text, payment_type: text }, ['clave', 'payment_type'])
const paymentUpdateBody = strict({ payment_type: text }, ['payment_type'])
const bulkDeleteBody = strict({ skus: { type: 'array', minItems: 1, maxItems: MAX_PAGE_SIZE, items: text } }, ['skus'])

export default async function catalogCrudRoutes(fastify, { crud = createCatalogCrud() } = {}) {
  const mutating = { preHandler: [requireAuth, requireXhr] }

  // Ejecuta el caso de uso con el email de sesión; sin email → 401.
  const run = (action) => async (request, reply) => {
    const actor = sessionEmail(request)
    if (!actor) return reply.status(401).send({ ok: false, error: 'No autenticado' })
    const { status, body } = action(request, actor)
    return reply.status(status).send(body)
  }

  fastify.get('/catalog/items', {
    preHandler: requireAuth,
    schema: { querystring: strict({ q: { type: 'string', maxLength: 128 }, ...paging }) },
  }, async (request) => ({ ok: true, ...listItemsPage(request.query) }))

  fastify.post('/catalog/items', { ...mutating, schema: { body: itemBody } },
    run(({ body }, actor) => crud.createItem(body, actor)))
  fastify.put('/catalog/items/:sku', { ...mutating, schema: { body: itemUpdateBody } },
    run(({ params, body }, actor) => crud.updateItem(params.sku, body, actor)))
  fastify.delete('/catalog/items/:sku', mutating,
    run(({ params }, actor) => crud.deleteItem(params.sku, actor)))
  fastify.post('/catalog/items/delete', { ...mutating, schema: { body: bulkDeleteBody } },
    run(({ body }, actor) => crud.deleteItems(body.skus, actor)))

  fastify.post('/catalog/locations', { ...mutating, schema: { body: locationBody } },
    run(({ body }, actor) => crud.createLocation(body, actor)))
  fastify.put('/catalog/locations/:brand/:storeName', { ...mutating, schema: { body: locationUpdateBody } },
    run(({ params, body }, actor) => crud.updateLocation(params.brand, params.storeName, body, actor)))
  fastify.delete('/catalog/locations/:brand/:storeName', mutating,
    run(({ params }, actor) => crud.deleteLocation(params.brand, params.storeName, actor)))

  fastify.post('/catalog/payment-methods', { ...mutating, schema: { body: paymentBody } },
    run(({ body }, actor) => crud.createPaymentMethod(body, actor)))
  fastify.put('/catalog/payment-methods/:clave', { ...mutating, schema: { body: paymentUpdateBody } },
    run(({ params, body }, actor) => crud.updatePaymentMethod(params.clave, body, actor)))
  fastify.delete('/catalog/payment-methods/:clave', mutating,
    run(({ params }, actor) => crud.deletePaymentMethod(params.clave, actor)))

  fastify.get('/catalog/audit', {
    preHandler: requireAuth,
    schema: { querystring: strict({ table: { type: 'string', enum: AUDIT_TABLES }, ...paging }) },
  }, async (request) => ({ ok: true, ...listAudit({ pageSize: 50, ...request.query }) }))
}
