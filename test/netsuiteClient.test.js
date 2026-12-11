import { test } from 'node:test'
import assert from 'node:assert/strict'
import { constants, generateKeyPairSync, verify } from 'node:crypto'
import {
  NetSuiteClient,
  NetSuiteError,
  createClientAssertion,
  netsuiteConfigFromEnv,
} from '../src/infrastructure/netsuiteClient.js'

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
})
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const env = {
  NETSUITE_ACCOUNT_ID: '1234567_SB1',
  NETSUITE_CLIENT_ID: 'client',
  NETSUITE_CERT_ID: 'cert',
  NETSUITE_PRIVATE_KEY: pem,
}
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers })
const token = value => json({ access_token: value, expires_in: 3600 })
const page = items => json({ items, hasMore: false })

function harness(responses) {
  const calls = []
  const sleeps = []
  const events = []
  let now = 1_700_000_000_000
  const client = new NetSuiteClient(netsuiteConfigFromEnv(env), {
    now: () => now,
    sleep: async ms => { sleeps.push(ms) },
    log: event => { events.push(event) },
    fetch: async (url, init) => {
      calls.push({ url: String(url), init })
      const next = responses.shift()
      if (next === undefined) throw new Error('Unexpected request')
      return typeof next === 'function' ? next() : next
    },
  })
  return { client, calls, sleeps, events, advance: ms => { now += ms } }
}

test('parses escaped PEM and normalizes account host', () => {
  const config = netsuiteConfigFromEnv({
    ...env,
    NETSUITE_PRIVATE_KEY: pem.trim().replaceAll('\n', '\\n'),
  })
  assert.equal(config.accountHost, '1234567-sb1')
})

test('rejects invalid configuration without echoing supplied values', () => {
  assert.throws(
    () => netsuiteConfigFromEnv({ NETSUITE_ACCOUNT_ID: 'secret-value' }),
    error => !error.message.includes('secret-value')
  )
  assert.throws(
    () => netsuiteConfigFromEnv({ ...env, NETSUITE_ACCOUNT_ID: 'bad.example/x' }),
    /NETSUITE_ACCOUNT_ID/
  )
})

test('signs a verifiable PS256 client assertion', () => {
  const assertion = createClientAssertion(
    netsuiteConfigFromEnv(env),
    1_700_000_000_000
  )
  const [header, payload, signature] = assertion.split('.')
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
  assert.deepEqual(
    JSON.parse(Buffer.from(header, 'base64url').toString()),
    { alg: 'PS256', typ: 'JWT', kid: 'cert' }
  )
  assert.equal(claims.exp - claims.iat, 3000)
  assert.equal(
    verify(
      'sha256',
      Buffer.from(`${header}.${payload}`),
      {
        key: publicKey,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: 32,
      },
      Buffer.from(signature, 'base64url')
    ),
    true
  )
})

test('posts SuiteQL and reuses a cached token', async () => {
  const h = harness([
    token('t1'),
    page([{ id: '1' }]),
    page([{ id: '2' }]),
  ])
  assert.equal((await h.client.queryPage('SELECT id FROM item', 0, 1000)).items.length, 1)
  await h.client.queryPage('SELECT id FROM item', 0, 1000)
  assert.equal(h.calls.length, 3)
  assert.equal(h.calls[1].init.headers.Authorization, 'Bearer t1')
  assert.equal(h.calls[1].init.headers.Prefer, 'transient')
  assert.deepEqual(JSON.parse(h.calls[1].init.body), { q: 'SELECT id FROM item' })
})

test('refreshes once after a 401', async () => {
  const h = harness([
    token('old'),
    json({}, 401),
    token('new'),
    page([{ id: '1' }]),
  ])
  assert.equal((await h.client.queryPage('SELECT id FROM item', 0, 1000)).items.length, 1)
  assert.equal(h.calls.at(-1).init.headers.Authorization, 'Bearer new')
})

test('retries 429 and 503 with bounded waits', async () => {
  const h = harness([
    token('t'),
    json({}, 429, { 'retry-after': '2' }),
    json({}, 503),
    page([]),
  ])
  await h.client.queryPage('SELECT id FROM item', 0, 1000)
  assert.deepEqual(h.sleeps, [2000, 2000])
})

test('rejects a malformed page', async () => {
  const h = harness([token('t'), json({ items: [], hasMore: 'false' })])
  await assert.rejects(
    h.client.queryPage('SELECT id FROM item', 0, 1000),
    { kind: 'RESPONSE' }
  )
})

test('does not include remote error details in exceptions', async () => {
  const h = harness([
    token('t'),
    json({ 'o:errorDetails': [{ detail: 'secret-marker' }] }, 400),
  ])
  await assert.rejects(
    h.client.queryPage('SELECT id FROM item', 0, 1000),
    error =>
      error instanceof NetSuiteError &&
      error.status === 400 &&
      !error.message.includes('secret-marker')
  )
})
