import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isBotSession, looksLikeBotSession, scopedPromptText } from '../lib/session-scope.js'

/**
 * The filter exists because a Bot received 390 kB of the operator's private
 * archive on every wake. These cases pin both halves: bots are silent, the
 * operator's own sessions are unchanged.
 */

test('room, standalone and supervisor sessions are recognised by id', () => {
  for (const id of ['teamkit-ops', 'teamkit-solo-test-047', 'teamkit-supervisor', 'teamkit-a-b-c']) {
    assert.equal(looksLikeBotSession(id), true, id)
  }
  for (const id of ['', 'lead', 'session-123', 'myteamkit-x', 'team-kit']) {
    assert.equal(looksLikeBotSession(id), false, id)
  }
})

test('a subagent child of a room is a bot session through its parent chain', () => {
  // The shape a real assembly sees: the live Session exposes header.parentSession.
  const liveChild = { id: '05c075c9-uuid', header: { id: '05c075c9-uuid', parentSession: 'teamkit-probe-p1' } }
  assert.equal(isBotSession(liveChild), true, 'no resolver needed for the direct parent')
  const headers = new Map([
    ['child-uuid', { id: 'child-uuid', parentSession: 'teamkit-research' }],
    ['grandchild', { id: 'grandchild', parentSession: 'child-uuid' }],
    ['operator', { id: 'operator', parentSession: undefined }],
    ['deep-1', { id: 'deep-1', parentSession: 'plain-2' }],
    ['plain-2', { id: 'plain-2', parentSession: 'teamkit-deep' }],
  ])
  const resolve = (id) => headers.get(id)
  assert.equal(isBotSession({ id: 'child-uuid' }, resolve), true)
  assert.equal(isBotSession({ id: 'grandchild' }, resolve), true)
  assert.equal(isBotSession({ id: 'deep-1' }, resolve), true, 'a grandchild two hops away')
  assert.equal(isBotSession({ id: 'operator' }, resolve), false)
  // Without a resolver only the id and its own direct parent decide.
  assert.equal(isBotSession({ id: 'child-uuid' }), false)
  assert.equal(isBotSession({ id: 'teamkit-ops' }), true)
  // A cycle in a corrupt log terminates instead of hanging a prompt assembly.
  const cyclic = () => ({ parentSession: 'loop' })
  assert.equal(isBotSession({ id: 'loop' }, cyclic), false)
})

test('the provider is silent for a bot and unchanged for the operator', () => {
  let built = 0
  const text = scopedPromptText({
    body: () => { built += 1; return 'MEMORY BLOCK' },
  })
  assert.equal(text({ session: { id: 'teamkit-ops' } }), '')
  assert.equal(built, 0, 'nothing is computed for a bot turn')
  assert.equal(text({ session: { id: 'operator-session' } }), 'MEMORY BLOCK')
  assert.equal(built, 1)
  // A registry-only assembly (no session) keeps the historical behaviour.
  assert.equal(text({}), 'MEMORY BLOCK')
})

test('an explicit opt-in restores the block for bots', () => {
  const text = scopedPromptText({
    injectIntoBots: true,
    body: () => 'FULL',
    botBody: () => 'BOT VIEW',
  })
  assert.equal(text({ session: { id: 'teamkit-ops' } }), 'BOT VIEW')
  assert.equal(text({ session: { id: 'other' } }), 'FULL')
})