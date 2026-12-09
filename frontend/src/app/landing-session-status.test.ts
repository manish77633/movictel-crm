import assert from 'node:assert/strict'
import { test } from 'node:test'
import { landingSessionDecision } from './landing-session-status'

test('Landing hides Log in during API outages and keeps a confirmed Dashboard', () => {
  assert.deepEqual(landingSessionDecision(200, false), { signedIn: true, retry: false })
  assert.deepEqual(landingSessionDecision(401, true), { signedIn: false, retry: false })
  for (const status of [500, 503, 0]) {
    assert.deepEqual(landingSessionDecision(status, true), { signedIn: true, retry: true })
    assert.deepEqual(landingSessionDecision(status, false), { signedIn: false, retry: true })
  }
})
