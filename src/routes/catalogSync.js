import { requireAuth, requireXhr } from '../middleware/requireAuth.js'
import { runCatalogSync, getCatalogSyncProgress } from '../application/runCatalogSync.js'
import { NetSuiteError } from '../infrastructure/netsuiteClient.js'
import {
  getLastCatalogSyncRun,
} from '../infrastructure/catalogSyncRepository.js'

function enabled(reply) {
  if (process.env.NETSUITE_SYNC_ENABLED !== 'true') {
    reply.status(503).send({
      ok: false,
      error: 'Sincronización NetSuite desactivada',
    })
    return false
  }
  return true
}

function actor(request, reply) {
  const email = request.session.user?.email
  if (!email) {
    reply.status(401).send({ ok: false, error: 'No autenticado' })
    return null
  }
  return email
}

function sendSyncError(request, reply, error, route) {
  const fields = {
    event: 'catalog_sync_route_error',
    route,
    errName: error?.name ?? 'UnknownError',
  }
  if (error instanceof NetSuiteError) {
    fields.kind = error.kind
    fields.status = error.status
  } else {
    fields.err = error
  }
  request.log.error(fields, 'catalog sync route failed')

  const status = error instanceof NetSuiteError ? 502 : 500
  return reply.status(status).send({
    ok: false,
    error: 'Falló la sincronización del catálogo',
  })
}

export default async function catalogSyncRoutes(fastify) {
  fastify.get(
    '/catalog/sync/status',
    { preHandler: requireAuth },
    async () => ({
      ok: true,
      enabled: process.env.NETSUITE_SYNC_ENABLED === 'true',
      lastRun: getLastCatalogSyncRun(),
      progress: getCatalogSyncProgress(),
    })
  )

  fastify.post(
    '/catalog/sync/preview',
    { preHandler: [requireAuth, requireXhr] },
    async (request, reply) => {
      if (!enabled(reply)) return
      const email = actor(request, reply)
      if (!email) return

      try {
        const result = await runCatalogSync({
          dryRun: true,
          actorEmail: email,
        })
        if (result.status === 'busy') {
          return reply.status(409).send({
            ok: false,
            error: 'Ya hay una sincronización en curso',
          })
        }
        return { ok: true, ...result }
      } catch (error) {
        return sendSyncError(request, reply, error, 'preview')
      }
    }
  )

  fastify.post(
    '/catalog/sync/apply',
    {
      preHandler: [requireAuth, requireXhr],
      schema: {
        body: {
          type: 'object',
          required: ['confirm'],
          additionalProperties: false,
          properties: { confirm: { const: true } },
        },
      },
    },
    async (request, reply) => {
      if (!enabled(reply)) return
      const email = actor(request, reply)
      if (!email) return

      try {
        const result = await runCatalogSync({
          dryRun: false,
          actorEmail: email,
          approvedBy: email,
        })
        if (result.status === 'busy') {
          return reply.status(409).send({
            ok: false,
            error: 'Ya hay una sincronización en curso',
          })
        }
        return { ok: true, ...result }
      } catch (error) {
        return sendSyncError(request, reply, error, 'apply')
      }
    }
  )
}
