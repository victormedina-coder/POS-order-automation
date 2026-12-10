# POS Order Automation — Shopify → NetSuite

Servidor Node.js con interfaz web que exporta los pedidos POS de Shopify a un CSV
listo para importar en NetSuite. Reemplaza el Google Apps Script original. Incluye
catálogo de SKUs/sucursales en SQLite, autenticación con Google OAuth restringida por
dominio, y enriquecimiento opcional de la columna UUID vía la API de Facturama.

## Stack

- **Runtime:** Node.js 22 (usa `node:sqlite` nativo con `--experimental-sqlite`)
- **Framework:** Fastify 5
- **Base de datos:** SQLite (`node:sqlite`) — catálogo de items y sucursales
- **Auth:** Google OAuth 2.0 (`@fastify/oauth2`) con restricción por dominio
- **Sesiones:** `@fastify/session` + `@fastify/cookie` (cookie firmada)
- **Seguridad:** `@fastify/helmet` (CSP) + `@fastify/rate-limit`
- **Uploads:** `@fastify/multipart` + `csv-parse` (importación de catálogo)
- **Integraciones:** Shopify GraphQL Admin API · Facturama API (CFDI)
- **Deploy:** Railway

## Requisitos

- Node.js >= 22 < 23
- Credenciales de Google OAuth (Cloud Console)
- Apps de Shopify con OAuth `client_credentials` y credenciales por marca
- (Opcional) Credenciales de la API de Facturama

## Setup

```bash
npm install
cp .env.example .env   # y rellena las variables (ver abajo)
npm run dev            # servidor con --watch en http://localhost:3000
```

### Variables de entorno

```
# Shopify por marca (OAuth client_credentials)
ARIAT_SHOPIFY_STORE=
ARIAT_SHOPIFY_CLIENT_ID=
ARIAT_SHOPIFY_CLIENT_SECRET=
STETSON_SHOPIFY_STORE=
STETSON_SHOPIFY_CLIENT_ID=
STETSON_SHOPIFY_CLIENT_SECRET=
WB_SHOPIFY_STORE=
WB_SHOPIFY_CLIENT_ID=
WB_SHOPIFY_CLIENT_SECRET=

# Auth
ALLOWED_DOMAIN=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
SESSION_SECRET=            # mínimo 32 caracteres (se valida al arrancar)

# Servidor
PORT=3000
BASE_URL=http://localhost:3000   # en prod: https://<tu-app>.up.railway.app
DATABASE_PATH=./data/catalog.db  # en Railway: /data/catalog.db

# Facturama (opcional — enriquece la columna UUID)
FACTURAMA_USER=
FACTURAMA_PASS=
FACTURAMA_BASE_URL=

# Solo desarrollo local — IGNORADO en producción
SKIP_AUTH=false
```

## Scripts

```bash
npm run dev                                                   # servidor con --watch
npm start                                                     # producción
npm run import-catalog -- --file items.csv --table items      # importar catálogo por CLI
npm run import-catalog -- --file sucursales.csv --table locations --brand ariat
npm run import-catalog -- --file pagos.csv --table payment_methods
```

## Endpoints

| Método | Ruta | Descripción |
|--------|------|-------------|
| GET | `/pos-export` | Interfaz web |
| GET | `/pos-export/locations` | Sucursales para el selector |
| POST | `/pos-export/preview` | Vista previa de pedidos (paso "Consultar") |
| POST | `/pos-export/download` | Descarga del CSV (paso "Descargar") |
| GET | `/pos-export/uuids` | UUIDs de Facturama por fecha (opcional) |
| POST | `/catalog/import?table=` | Importa CSV al catálogo |
| GET | `/catalog/items?q=&page=&pageSize=` | Artículos paginados y con búsqueda en el servidor (máx 100 por página): `{ok, items, total, page, pageSize}` |
| POST · PUT · DELETE | `/catalog/items` · `/catalog/items/:sku` | Alta (201), edición del internal_id y baja de un artículo |
| POST | `/catalog/items/delete` | Baja múltiple `{skus:[1..100]}` → `{deleted, notFound}` |
| GET | `/catalog/locations?brand=` | Sucursales de la marca |
| POST · PUT · DELETE | `/catalog/locations` · `/catalog/locations/:brand/:storeName` | Alta, edición y baja de sucursal |
| GET | `/catalog/payment-methods` | Métodos de pago |
| POST · PUT · DELETE | `/catalog/payment-methods` · `/catalog/payment-methods/:clave` | Alta, edición y baja (409 en las claves 1, 4 y 28) |
| GET | `/catalog/audit?table=&page=&pageSize=` | Auditoría del catálogo, más reciente primero (50 por página) |
| GET | `/catalog/sync/runs` · `/catalog/sync/runs/:id/changes?limit=` | Últimas 10 corridas del sync y sus cambios |
| GET | `/auth/google` · `/auth/callback` · `/auth/me` · `/auth/logout` | Flujo de autenticación |
| GET | `/health` | Healthcheck (sin auth) |

Los endpoints que modifican estado o exponen datos (`POST`/`DELETE`) requieren el
header `X-Requested-With: XMLHttpRequest` (defensa CSRF) y sesión autenticada.

## Catálogo

El catálogo vive en SQLite y se carga vía CSV (UI o CLI). Tres tablas:

| Tabla | Columnas esperadas | Alias aceptados (en el encabezado del CSV) |
|-------|--------------------|--------------------------------------------|
| `items` | `sku`, `internal_id` | `UPC Code`, `UPC` → sku |
| `locations` | `store_name`, `oracle_location`, `rep_id`, `shopify_location` | `Stores`/`Store`, `Oracle Location`, `Rep ID`, `Shopify Location` |
| `payment_methods` | `clave`, `payment_type` | `Payment Type` |

Los encabezados se normalizan (trim + minúsculas + espacios→`_`). Si las columnas no
coinciden con la tabla seleccionada, la importación devuelve un error claro en vez de
importar 0 filas en silencio.

Artículos y métodos de pago son globales. Las sucursales siguen asociadas a una marca;
su importación exige `brand` en la URL o `--brand` en CLI. La sincronización de
NetSuite solo agrega o actualiza artículos y conserva los métodos de pago manuales.

La primera migración global conserva `catalog_items_by_brand_legacy` y
`catalog_payment_methods_by_brand_legacy`, y crea un respaldo `.bak` junto al archivo
SQLite mediante `VACUUM INTO`. Para restaurar las tablas por marca, establecer
`CATALOG_GLOBAL_ROLLBACK=true` en Railway y reiniciar: la restauración termina con un
error intencional para impedir que arranque el código global. Después, desplegar el
commit anterior y retirar la variable. Las escrituras posteriores a la migración se
pierden en la restauración; las tablas `_legacy` y el respaldo se conservan.

### Edición manual y auditoría

La pestaña Catálogo permite alta, edición y baja (con confirmación) de artículos,
sucursales y métodos de pago. No hay roles: cualquier usuario autenticado puede editar.
Cada cambio, y cada importación CSV (un registro resumen por import), se guarda en
`catalog_audit` en la misma transacción que el cambio (quién, cuándo, antes y después).
El apply del sync no se audita ahí: ya queda en `catalog_sync_runs` y `catalog_sync_changes`.

- **El sync de NetSuite sobrescribe las ediciones manuales de artículos.**
- Una sucursal se identifica por `store_name` (único por marca, sin distinguir mayúsculas);
  `shopify_location` solo filtra pedidos y también es único por marca.
- Las claves de pago 1, 4 y 28 las usa el mapeo de pagos del CSV: no se pueden dar de baja.
  Se pueden crear otras claves, pero el CSV solo usa esas tres.
- Una baja masiva puede bloquear el siguiente sync por el umbral de seguridad automático.
- Happy Socks ya no es una marca: vende en la tienda de Western Brothers y sus sucursales
  pasan a esa marca en la migración (ver logs `catalog_brand_merge*`).

## Reglas de negocio (export POS)

Una línea de pedido entra al CSV solo si cumple las 7 reglas heredadas del AppScript:

1. `sourceName === 'pos'`
2. `physicalLocation.name` coincide con `shopify_location` del catálogo (case-insensitive)
3. `displayFinancialStatus` ∈ `{PAID, PARTIALLY_REFUNDED, PARTIALLY_PAID}`
4. `cancelledAt === null`
5. `effectiveQty = qty − returnedQty` por línea (omitir si ≤ 0)
6. El SKU debe existir en el catálogo (si no, se omite la línea)
7. `netPrice = (unitPrice − totalDiscount/qty) / 1.16` con 6 decimales

### Columnas del CSV (en orden)

`Order Date, Order Number, Sales Rep ID, Internal ID, Net Price, Item Qty,
Payment Method UUID, Oracle Location, UUID, Price Level`

- `Order Date`: `DD/MM/YYYY` ajustado a CST (-06:00)
- `UUID`: se autocompleta desde Facturama por fecha de venta (si está configurado); si no, se llena manualmente
- `Price Level`: siempre `"Personalizado"`
- El BOM se agrega en el cliente al descargar

## Seguridad

- Google OAuth con validación de dominio en el callback (antes de crear la sesión)
- Regeneración de sesión al login, `SESSION_SECRET` validado al arrancar, expiración de 8h
- `SKIP_AUTH` solo funciona fuera de producción
- Helmet (CSP) + rate limiting + header CSRF en mutaciones
- Escape de salida en la UI, validación de uploads (5 MB máx., tipo CSV), sanitización
  de nombres de archivo y de fórmulas CSV
- Detrás del proxy de Railway: `trustProxy: true` (obligatorio para que la cookie
  `secure` persista; sin él, el login entra en loop)

## Deploy (Railway)

- Builder: nixpacks · Start: `npm start`
- Volume montado en `/data` (catálogo persistente) → `DATABASE_PATH=/data/catalog.db`
- Variables del dashboard: `NODE_ENV=production`, `SESSION_SECRET`, `BASE_URL=https://…`
  (sin espacios), `ALLOWED_DOMAIN`, credenciales de Shopify/Google/Facturama
- En Google Cloud Console, el redirect URI debe ser exactamente `{BASE_URL}/auth/callback`

## Estructura

```
src/
  app.js                  # bootstrap Fastify (plugins, seguridad, rutas)
  routes/                 # auth, posExport, catalogImport
  middleware/             # requireAuth, requireXhr (CSRF)
  services/               # shopify, posTransform, csvGenerator, catalog,
                          # catalogNormalize, facturama
  db/                     # client + schema SQLite
  ui/                     # posExport.html + posExport.css + posExport.{shared,export,catalog,sync,main}.js (servidos por /pos-export/static/:name con allowlist)
scripts/importCatalog.js  # importación de catálogo por CLI
```
