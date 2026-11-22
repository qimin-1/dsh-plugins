import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../lib/store.js'
import { estimateTokens, score, rank, renderBlock, buildMemoryBlock, TITLES } from '../lib/prompt.js'
import { STORE_USER, STORE_SELF, CORRECTION_DIM } from '../lib/dims.js'

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-prompt-'))
  return new MemoryStore({ dataDir: dir })
}

const CFG = { memoryBudget: 350000, selfBudget: 100000 }

test('token estimate is ASCII-light and CJK-heavy, as documented', () => {
  assert.equal(estimateTokens('abcd'), 1)
  assert.equal(estimateTokens('ab'), 1)
  assert.equal(estimateTokens(''), 0)
  // Four Chinese characters cost about six tokens (1.5 each).
  assert.equal(estimateTokens('中文中文'), 6)
  assert.ok(estimateTokens('中文中文') > estimateTokens('abcd'))
})

test('score is bounded in [0, 1] and prefers importance', () => {
  const now = Date.now()
  const low = { importance: 0.5, createdAt: now, lastRecalledAt: 0, recalls: 0 }
  const high = { importance: 0.9, createdAt: now, lastRecalledAt: 0, recalls: 0 }
  assert.ok(score(high, now) > score(low, now))
  for (const e of [low, high]) {
    const s = score(e, now)
    assert.ok(s >= 0 && s <= 1, `score ${s} out of range`)
  }
})

test('recency decays: an entry recalled today beats one recalled 90 days ago', () => {
  const now = Date.now()
  const fresh = { importance: 0.5, createdAt: now - 1e9, lastRecalledAt: now, recalls: 3 }
  const stale = { importance: 0.5, createdAt: now - 1e9, lastRecalledAt: now - 90 * 86400000, recalls: 3 }
  assert.ok(score(fresh, now) > score(stale, now))
})

test('recall frequency saturates so no entry becomes permanently unbeatable', () => {
  const now = Date.now()
  const a = { importance: 0.5, createdAt: now, lastRecalledAt: now, recalls: 100 }
  const b = { importance: 0.5, createdAt: now, lastRecalledAt: now, recalls: 100000 }
  // Both are at the frequency ceiling; the difference must vanish.
  assert.equal(score(a, now).toFixed(6), score(b, now).toFixed(6))
})

test('exposure plays no part in the score', () => {
  const now = Date.now()
  const base = { importance: 0.5, createdAt: now, lastRecalledAt: now, recalls: 1 }
  const shown = { ...base, exposures: 99999 }
  assert.equal(score(base, now), score(shown, now))
})

test('rank puts pinned entries first, then orders by score, and is stable on ties', () => {
  const now = Date.now()
  const pinnedButOld = { id: 1, pinned: true, importance: 0.1, createdAt: now - 1e10, lastRecalledAt: 0, recalls: 0 }
  const fresh = { id: 2, pinned: false, importance: 0.9, createdAt: now, lastRecalledAt: now, recalls: 5 }
  const tieA = { id: 3, pinned: false, importance: 0.5, createdAt: now, lastRecalledAt: 0, recalls: 0 }
  const tieB = { id: 4, pinned: false, importance: 0.5, createdAt: now, lastRecalledAt: 0, recalls: 0 }
  const out = rank([fresh, tieB, pinnedButOld, tieA], now)
  assert.equal(out[0].id, 1, 'pinned wins even when its score is worst')
  assert.equal(out[1].id, 2, 'then the highest score')
  assert.deepEqual(out.slice(2).map(e => e.id), [3, 4], 'ties keep id order')
})

test('rank does not mutate the input array', () => {
  const now = Date.now()
  const input = [
    { id: 2, pinned: false, importance: 0.1, createdAt: now, lastRecalledAt: 0, recalls: 0 },
    { id: 1, pinned: false, importance: 0.9, createdAt: now, lastRecalledAt: 0, recalls: 0 },
  ]
  const before = input.map(e => e.id)
  rank(input, now)
  assert.deepEqual(input.map(e => e.id), before)
})

test('a rendered block states usage, cap and the true entry count', () => {
  const store = tmpStore()
  store.add({ content: '偏好简短回复', dim: '偏好' })
  store.add({ content: '在用 Ubuntu', dim: '环境' })
  const block = renderBlock(TITLES[STORE_USER], store.byStore(STORE_USER), 1000)
  assert.match(block.text, /\[.*\/1000 tokens used, 2 entries\]/)
  assert.match(block.text, /\[偏好\] 偏好简短回复/)
  assert.match(block.text, /\[环境\] 在用 Ubuntu/)
  assert.equal(block.included, 2)
  assert.equal(block.total, 2)
})

test('an empty store renders an explicit "none yet" rather than a blank', () => {
  const block = renderBlock(TITLES[STORE_USER], [], 1000)
  assert.match(block.text, /\(none yet\)/)
  assert.equal(block.included, 0)
})

test('a correction carries its date in the rendered line', () => {
  const store = tmpStore()
  const e = store.add({ content: '别在开头复述', dim: CORRECTION_DIM })
  const block = renderBlock(TITLES[STORE_USER], [e], 1000)
  const d = new Date(e.createdAt)
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  assert.match(block.text, new RegExp(`\\[${CORRECTION_DIM} ${stamp}\\]`))
})

test('the budget cuts the tail but always keeps the first entry', () => {
  const store = tmpStore()
  for (let i = 0; i < 50; i++) store.add({ content: `条目 ${i} ${'长'.repeat(40)}`, dim: '笔记' })
  const block = renderBlock(TITLES[STORE_USER], store.byStore(STORE_USER), 60)
  assert.equal(block.included, 1, 'one entry is taken even though it alone exceeds the cap')
  assert.ok(block.used > 60)
  assert.equal(block.total, 50, 'the header still reports the real count')
})

test('included ids match the lines actually rendered', () => {
  const store = tmpStore()
  for (let i = 0; i < 5; i++) store.add({ content: `条目 ${i}`, dim: '笔记' })
  const block = renderBlock(TITLES[STORE_USER], store.byStore(STORE_USER), 100000)
  assert.equal(block.ids.length, block.included)
  for (const id of block.ids) assert.ok(store.get(id))
})

test('the combined block contains both stores under their own titles', () => {
  const store = tmpStore()
  store.add({ content: '关于用户', dim: '偏好' })
  store.add({ content: 'I wrote this', dim: '好奇', store: STORE_SELF })
  const block = buildMemoryBlock(store, CFG)
  assert.match(block.text, new RegExp(TITLES[STORE_USER].slice(0, 6)))
  assert.match(block.text, new RegExp(TITLES[STORE_SELF].slice(0, 6)))
  assert.match(block.text, /关于用户/)
  assert.match(block.text, /I wrote this/)
  // Both vocabulary lists ship with the block so the model knows the labels.
  assert.match(block.text, /维度：称呼/)
  assert.match(block.text, /自述：身份/)
})

test('the combined block reports per-store usage against each store budget', () => {
  const store = tmpStore()
  store.add({ content: 'a', store: STORE_USER })
  store.add({ content: 'I am b', store: STORE_SELF })
  const block = buildMemoryBlock(store, CFG)
  assert.equal(block.stats.memory.budget, 350000)
  assert.equal(block.stats.self.budget, 100000)
  assert.equal(block.stats.memory.total, 1)
  assert.equal(block.stats.self.total, 1)
  assert.equal(block.ids.length, 2)
})

test('multiple lines inside one memory collapse to a single rendered line', () => {
  const store = tmpStore()
  const e = store.add({ content: '第一行\n第二行\n第三行', dim: '笔记' })
  const block = renderBlock('t', [e], 1000)
  const bodyLines = block.text.split('\n').filter(l => l.startsWith('- '))
  assert.equal(bodyLines.length, 1)
  assert.match(bodyLines[0], /第一行 第二行 第三行/)
})
