import { readFile } from 'fs/promises'
import { fileURLToPath } from 'url'
import path from 'path'

const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../ui')
const JS = 'application/javascript; charset=utf-8'

// Allowlist: el nombre pedido solo se usa como llave del Map; nunca se concatena a una ruta.
const ASSETS = new Map([
  ['posExport.css', { file: 'posExport.css', type: 'text/css; charset=utf-8' }],
  ['shared.js', { file: 'posExport.shared.js', type: JS }],
  ['export.js', { file: 'posExport.export.js', type: JS }],
  ['catalog.js', { file: 'posExport.catalog.js', type: JS }],
  ['crud.js', { file: 'posExport.crud.js', type: JS }],
  ['audit.js', { file: 'posExport.audit.js', type: JS }],
  ['sync.js', { file: 'posExport.sync.js', type: JS }],
  ['main.js', { file: 'posExport.main.js', type: JS }],
])

// Sin requireAuth, igual que el /pos-export/app.js anterior: son estáticos sin datos.
export default async function posExportAssetsRoutes(fastify) {
  fastify.get('/pos-export/static/:name', async (request, reply) => {
    const asset = ASSETS.get(request.params.name)
    if (!asset) return reply.status(404).send({ ok: false, error: 'No encontrado' })
    const content = await readFile(path.join(UI_DIR, asset.file), 'utf-8')
    return reply.type(asset.type).send(content)
  })
}
