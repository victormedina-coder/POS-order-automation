import { constants, createPrivateKey, sign } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const REQUIRED = [
  'NETSUITE_ACCOUNT_ID',
  'NETSUITE_CLIENT_ID',
  'NETSUITE_CERT_ID',
  'NETSUITE_PRIVATE_KEY',
]
const RETRIES = 3
const TIMEOUT_MS = 30_000

export class NetSuiteError extends Error {
  constructor(kind, status = null) {
    super(`NetSuite ${kind.toLowerCase()}${status === null ? '' : ` (${status})`}`)
    this.name = 'NetSuiteError'
    this.kind = kind
    this.status = status
  }
}

export function netsuiteConfigFromEnv(env = process.env) {
  const missing = REQUIRED.filter(name => !env[name]?.trim())
  if (missing.length) {
    throw new Error(`Missing NetSuite configuration: ${missing.join(', ')}`)
  }

  const accountId = env.NETSUITE_ACCOUNT_ID.trim()
  if (!/^[A-Za-z0-9_-]+$/.test(accountId)) {
    throw new Error('NETSUITE_ACCOUNT_ID has invalid characters')
  }

  let privateKey
  try {
    privateKey = createPrivateKey(
      env.NETSUITE_PRIVATE_KEY.trim().replaceAll('\\n', '\n')
    )
  } catch {
    throw new Error('NETSUITE_PRIVATE_KEY is not a valid PEM private key')
  }
  if (
    privateKey.asymmetricKeyType !== 'rsa' ||
    (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  ) {
    throw new Error('NETSUITE_PRIVATE_KEY must be an RSA key of at least 2048 bits')
  }

  return {
    accountHost: accountId.toLowerCase().replaceAll('_', '-'),
    clientId: env.NETSUITE_CLIENT_ID.trim(),
    certId: env.NETSUITE_CERT_ID.trim(),
    privateKey,
  }
}

const tokenUrl = config =>
  `https://${config.accountHost}.suitetalk.api.netsuite.com/services/rest/auth/oauth2/v1/token`
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')

export function createClientAssertion(config, nowMs) {
  const iat = Math.floor(nowMs / 1000)
  const unsigned =
    `${encode({ alg: 'PS256', typ: 'JWT', kid: config.certId })}.` +
    encode({
      iss: config.clientId,
      scope: ['rest_webservices'],
      aud: tokenUrl(config),
      iat,
      exp: iat + 3000,
    })
  const signature = sign('sha256', Buffer.from(unsigned), {
    key: config.privateKey,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
  })
  return `${unsigned}.${signature.toString('base64url')}`
}

export class NetSuiteClient {
  constructor(config, deps = {}) {
    this.config = config
    this.fetch = deps.fetch ?? fetch
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? delay
    this.log = deps.log ?? (() => {})
    this.cached = null
  }

  async queryPage(sql, offset, limit) {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 1000 ||
      offset % limit !== 0
    ) {
      throw new RangeError('Invalid SuiteQL page')
    }

    const url =
      `https://${this.config.accountHost}.suitetalk.api.netsuite.com` +
      `/services/rest/query/v1/suiteql?limit=${limit}&offset=${offset}`
    let result = await this.authorized(url, sql)
    if (result.response.status === 401) {
      this.cached = null
      result = await this.authorized(url, sql)
      if (result.response.status === 401) {
        throw new NetSuiteError('AUTH', 401)
      }
    }
    if (!result.response.ok) {
      throw new NetSuiteError(
        result.response.status === 403 ? 'AUTH' : 'REQUEST',
        result.response.status
      )
    }

    const { items, hasMore, totalResults } = result.body
    if (
      !Array.isArray(items) ||
      items.some(item => item === null || typeof item !== 'object' || Array.isArray(item)) ||
      typeof hasMore !== 'boolean'
    ) {
      throw new NetSuiteError('RESPONSE', result.response.status)
    }

    this.log({ event: 'netsuite_query_page', offset, count: items.length, hasMore })
    return {
      items,
      hasMore,
      totalResults: typeof totalResults === 'number' ? totalResults : null,
    }
  }

  async authorized(url, sql) {
    const token = await this.accessToken()
    return this.send(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Prefer: 'transient',
      },
      body: JSON.stringify({ q: sql }),
    })
  }

  async accessToken() {
    if (this.cached && this.now() < this.cached.validUntil) return this.cached.value

    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: createClientAssertion(this.config, this.now()),
    })
    const { response, body } = await this.send(tokenUrl(this.config), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    })
    if (!response.ok || typeof body.access_token !== 'string' || !body.access_token) {
      throw new NetSuiteError(
        response.status >= 500 ? 'UNAVAILABLE' : 'AUTH',
        response.status
      )
    }

    const lifetime =
      (typeof body.expires_in === 'number' ? body.expires_in : 3600) * 1000
    this.cached = {
      value: body.access_token,
      validUntil: this.now() + lifetime - 60_000,
    }
    this.log({
      event: 'netsuite_token_refreshed',
      expiresInSeconds: lifetime / 1000,
    })
    return this.cached.value
  }

  async send(url, init) {
    for (let attempt = 0; ; attempt++) {
      let response = null
      let cause = null
      try {
        response = await this.fetch(url, {
          ...init,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
      } catch (error) {
        const rawCode = error?.code ?? error?.cause?.code
        cause = {
          name: typeof error?.name === 'string' ? error.name.slice(0, 50) : 'UnknownError',
          code: typeof rawCode === 'string' && /^[A-Z0-9_]{1,40}$/.test(rawCode)
            ? rawCode
            : null,
        }
      }

      const retryable =
        response === null || response.status === 429 || response.status >= 500
      if (!retryable) {
        const parsed = await response.json().catch(() => ({}))
        return {
          response,
          body: parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? parsed
            : {},
        }
      }

      await response?.body?.cancel().catch(() => {})
      if (attempt >= RETRIES) {
        throw new NetSuiteError('UNAVAILABLE', response?.status ?? null)
      }
      const after = Number(response?.headers.get('retry-after'))
      const waitMs = Number.isFinite(after) && after > 0
        ? Math.min(after * 1000, 30_000)
        : 1000 * 2 ** attempt
      this.log({
        event: 'netsuite_retry',
        attempt: attempt + 1,
        status: response?.status ?? null,
        waitMs,
        ...(cause ? { errorName: cause.name, errorCode: cause.code } : {}),
      })
      await this.sleep(waitMs)
    }
  }
}
