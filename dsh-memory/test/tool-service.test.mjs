import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../lib/store.js'
import { ENTITY_TYPES } from '../lib/store.js'
import { MemoryService } from '../lib/service.js'
import { ACTIONS, createMemoryTool } from '../lib/tools.js'
import { STORE_USER, STORE_WORK, STORE_SELF, CORRECTION_DIM } from '../lib/dims.js'

function setup(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-tool-'))
  const store = new MemoryStore({ dataDir: dir })
  const config = { enabled: true, memoryBudget: 350000, selfBudget: 100000, idleMs: 30000, ...overrides }
  const service = new MemoryService(store, config)
  const tool = createMemoryTool(service)
  return { dir, store, service, tool, config }
}

const call = (tool, args) => tool.execute(args, {})

test('the action list matches the tool schema', () => {
  assert.deepEqual(ACTIONS.sort(), ['add', 'entities', 'list', 'merge', 'pin', 'remove', 'search', 'stats', 'update'].sort())
  const { tool } = setup()
  assert.deepEqual([...tool.parameters.properties.action.enum].sort(), ACTIONS.sort())
})

test('the store enum offers all three stores, so work records are reachable from the tool', () => {
  const { tool } = setup()
  assert.deepEqual([...tool.parameters.properties.store.enum].sort(), [STORE_SELF, STORE_USER, STORE_WORK].sort())
})

test('add lands on a dimension that exists in that store, not on 笔记 for every store', async () => {
  const { tool } = setup()
  const work = await call(tool, { action: 'add', store: STORE_WORK, content: '切到磁盘日志读法，多帧解码一次过' })
  assert.equal(work.success, true)
  assert.equal(work.added.store, STORE_WORK)
  assert.equal(work.added.dim, '事')

  const self = await call(tool, { action: 'add', store: STORE_SELF, content: 'I was wrong to trust the live agent.' })
  assert.equal(self.success, true)
  assert.equal(self.added.dim, '身份')
})

test('entities can be looked up, which is the only way to read a card', async () => {
  const { tool, store } = setup()
  store.upsertEntity({ name: 'ali245', type: '地点', attributes: { 用途: 'frp 中转', 注意: 'nft default ACCEPT' } })
  store.upsertEntity({ name: 'dsh-memory', type: '项目', attributes: { 关系: '长期记忆插件' } })

  const all = await call(tool, { action: 'entities' })
  assert.equal(all.success, true)
  assert.equal(all.count, 2)
  assert.equal(all.total.total, 2)

  // Attribute values are searchable, not just names: the reason to have a card
  // is that you remember something about it, not its exact name.
  const byAttr = await call(tool, { action: 'entities', q: 'default ACCEPT' })
  assert.deepEqual(byAttr.entities.map(e => e.name), ['ali245'])

  const byType = await call(tool, { action: 'entities', type: '项目' })
  assert.deepEqual(byType.entities.map(e => e.name), ['dsh-memory'])

  assert.deepEqual([...tool.parameters.properties.type.enum].sort(), [...ENTITY_TYPES].sort())
})

test('list marks a recall, which is what actually moves the ranking', async () => {
  const { tool, store } = setup()
  const a = await call(tool, { action: 'add', content: '用户喜欢简短回复' })
  assert.equal(a.added.recalls, 0)
  const before = a.added.recalls

  const listed = await call(tool, { action: 'list' })
  assert.equal(listed.success, true)
  const after = store.all().find(e => e.id === a.added.id).recalls
  assert.equal(after, before + 1, 'a tool lookup is a recall, not an exposure')
})

test('add stores an entry and reports it', async () => {
  const { tool, store } = setup()
  const r = await call(tool, { action: 'add', content: '用户偏好简短回复', dim: '偏好' })
  assert.equal(r.success, true)
  assert.equal(r.added.content, '用户偏好简短回复')
  assert.equal(store.all().length, 1)
})

test('add without content fails with a reason instead of storing a blank', async () => {
  const { tool } = setup()
  const r = await call(tool, { action: 'add' })
  assert.equal(r.success, false)
  assert.match(r.error, /content is required/)
})

test('add accepts an explicit self store with its own dimension', async () => {
  const { tool, store } = setup()
  await call(tool, { action: 'add', content: 'I should read the log first.', store: STORE_SELF, dim: '成长' })
  const e = store.all()[0]
  assert.equal(e.store, STORE_SELF)
  assert.equal(e.dim, '成长')
})

test('list returns everything newest-score-first and reports totals', async () => {
  const { tool } = setup()
  await call(tool, { action: 'add', content: 'a', dim: '笔记' })
  await call(tool, { action: 'add', content: 'b', dim: '笔记' })
  const r = await call(tool, { action: 'list' })
  assert.equal(r.success, true)
  assert.equal(r.count, 2)
  assert.equal(r.total.total, 2)
  assert.equal(r.rendered.length, 2)
})

test('list filters by store', async () => {
  const { tool } = setup()
  await call(tool, { action: 'add', content: 'u', store: STORE_USER })
  await call(tool, { action: 'add', content: 'I am s', store: STORE_SELF })
  const r = await call(tool, { action: 'list', store: STORE_SELF })
  assert.equal(r.count, 1)
  assert.equal(r.entries[0].store, STORE_SELF)
})

test('list honours the row limit', async () => {
  const { tool } = setup()
  for (let i = 0; i < 10; i++) await call(tool, { action: 'add', content: `条目 ${i}` })
  const r = await call(tool, { action: 'list', limit: 3 })
  assert.equal(r.count, 3)
})

test('search matches content case-insensitively', async () => {
  const { tool } = setup()
  await call(tool, { action: 'add', content: 'The user runs Ubuntu.' })
  await call(tool, { action: 'add', content: 'I like ripgrep.' })
  const r = await call(tool, { action: 'search', q: 'ubuntu' })
  assert.equal(r.count, 1)
  assert.match(r.entries[0].content, /Ubuntu/)
})

test('search with no query behaves like list', async () => {
  const { tool } = setup()
  await call(tool, { action: 'add', content: 'a' })
  const r = await call(tool, { action: 'search' })
  assert.equal(r.count, 1)
})

test('update rewrites and returns the previous text', async () => {
  const { tool, store } = setup()
  const add = await call(tool, { action: 'add', content: 'old' })
  const r = await call(tool, { action: 'update', id: add.added.id, content: 'new' })
  assert.equal(r.success, true)
  assert.equal(r.before, 'old')
  assert.equal(store.get(add.added.id).content, 'new')
})

test('update refuses a correction and says why', async () => {
  const { tool, store } = setup()
  const add = await call(tool, { action: 'add', content: '别自动加记忆', dim: CORRECTION_DIM })
  const r = await call(tool, { action: 'update', id: add.added.id, content: '改成可以加' })
  assert.equal(r.success, false)
  assert.match(r.error, /append-only/)
  assert.equal(store.get(add.added.id).content, '别自动加记忆')
})

test('merge appends and is idempotent', async () => {
  const { tool, store } = setup()
  const add = await call(tool, { action: 'add', content: '机器是 Dell' })
  const first = await call(tool, { action: 'merge', id: add.added.id, content: '系统 Ubuntu' })
  assert.equal(first.success, true)
  const again = await call(tool, { action: 'merge', id: add.added.id, content: '系统 Ubuntu' })
  assert.equal(again.unchanged, true)
  assert.equal(store.get(add.added.id).content, '机器是 Dell 系统 Ubuntu')
})

test('remove deletes and warns that it is final', async () => {
  const { tool, store } = setup()
  const add = await call(tool, { action: 'add', content: 'forget me' })
  const r = await call(tool, { action: 'remove', id: add.added.id })
  assert.equal(r.success, true)
  assert.match(r.note, /cannot be undone/)
  assert.equal(store.all().length, 0)
})

test('pin toggles and unpinning uses pinned:false', async () => {
  const { tool, store } = setup()
  const add = await call(tool, { action: 'add', content: 'a' })
  await call(tool, { action: 'pin', id: add.added.id })
  assert.equal(store.get(add.added.id).pinned, true)
  await call(tool, { action: 'pin', id: add.added.id, pinned: false })
  assert.equal(store.get(add.added.id).pinned, false)
})

test('stats reports counts, budgets and the last run', async () => {
  const { tool } = setup()
  await call(tool, { action: 'add', content: 'a' })
  const r = await call(tool, { action: 'stats' })
  assert.equal(r.success, true)
  assert.equal(r.stats.total, 1)
  assert.equal(r.budgets.memory, 350000)
  assert.equal(r.lastConsolidation, null)
})

test('an unknown action is refused with the expected list', async () => {
  const { tool } = setup()
  const r = await call(tool, { action: 'delete_everything' })
  assert.equal(r.success, false)
  assert.match(r.error, /unknown action/)
  assert.match(r.error, /add/)
})

test('execute tolerates a missing args object', async () => {
  const { tool } = setup()
  const r = await tool.execute(undefined, {})
  assert.equal(r.success, false)
  assert.match(r.error, /unknown action/)
})

