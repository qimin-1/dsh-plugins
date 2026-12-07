import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PerceptionStore } from '../lib/store.js'
import { buildSkeletonBlock, skeletonInfo } from '../lib/prompt.js'

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-perception-prompt-'))
  return new PerceptionStore({ dataDir: dir })
}

test('the injected block is environment-neutral and demotes examples to illustrations', () => {
  const store = tempStore()
  store.add(0, 'hosts', '')
  const block = buildSkeletonBlock(store, {})
  assert.match(block, /this user's world/)
  assert.match(block, /scaffolding, not a closed set/)
  assert.match(block, /illustrations, not observations/)
  assert.match(block, /Never write credential values/)
  assert.match(block, /#2 hosts/)
  // Neither phone-only nor server-only framing may survive in what every
  // request carries.
  assert.ok(!/on the phone/.test(block))
  assert.ok(!/computing environment/.test(block))
  const info = skeletonInfo(store, {})
  assert.ok(info.shown >= 2)
  assert.equal(info.truncated, false)
})

test('a map with only the standard still injects the pointer to it', () => {
  const store = tempStore()
  const block = buildSkeletonBlock(store, {})
  assert.match(block, /_framework/)
  assert.match(block, /Filing standard: node #1/)
  const info = skeletonInfo(store, {})
  assert.equal(info.shown, 1)
  assert.equal(info.total, 1)
})