import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  millisecondsUntilNextSync,
  startCatalogSyncScheduler,
} from '../src/application/catalogSyncScheduler.js'

test('05:00 CDMX is 11:00 UTC with fixed UTC-6', () => {
  assert.equal(
    millisecondsUntilNextSync(new Date('2026-12-09T10:59:00.000Z')),
    60_000
  )
  assert.equal(
    millisecondsUntilNextSync(new Date('2026-12-09T11:00:00.000Z')),
    24 * 60 * 60 * 1000
  )
  assert.equal(
    millisecondsUntilNextSync(new Date('2026-12-09T23:00:00.000Z')),
    12 * 60 * 60 * 1000
  )
})

test('rescheduling after a run has a minimum delay of one minute', async () => {
  const previous = process.env.NETSUITE_SYNC_ENABLED
  process.env.NETSUITE_SYNC_ENABLED = 'true'
  try {
    const delays = []
    let callback
    startCatalogSyncScheduler({
      run: async () => ({ status: 'ok' }),
      clock: () => new Date('2026-12-09T10:59:59.999Z'),
      schedule: (fn, delay) => {
        callback = fn
        delays.push(delay)
        return 1
      },
      log: { info() {}, error() {} },
    })
    await callback()
    assert.equal(delays[0], 1)
    assert.equal(delays[1], 24 * 60 * 60 * 1000 + 1)
  } finally {
    if (previous === undefined) delete process.env.NETSUITE_SYNC_ENABLED
    else process.env.NETSUITE_SYNC_ENABLED = previous
  }
})

test('early timer does not schedule another run in the same minute', async () => {
  const previous = process.env.NETSUITE_SYNC_ENABLED
  process.env.NETSUITE_SYNC_ENABLED = 'true'
  try {
    const delays = []
    let callback
    startCatalogSyncScheduler({
      run: async () => ({ status: 'ok' }),
      clock: () => new Date('2026-12-09T10:59:59.995Z'),
      schedule: (fn, delay) => {
        callback = fn
        delays.push(delay)
        return 1
      },
      log: { info() {}, error() {} },
    })
    await callback()
    assert.equal(delays[0], 5)
    assert.equal(delays[1], 24 * 60 * 60 * 1000 + 5)
  } finally {
    if (previous === undefined) delete process.env.NETSUITE_SYNC_ENABLED
    else process.env.NETSUITE_SYNC_ENABLED = previous
  }
})
