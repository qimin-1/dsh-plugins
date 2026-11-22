import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PerceptionStore, estimateTokens, typeOf } from '../lib/store.js'

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-perception-'))
  return { store: new PerceptionStore({ dataDir: dir }), dir }
}

test('seeds the framework node and keeps it read-only', () => {
  const { store } = tempStore()
  const fid = store.frameworkId()
  assert.ok(fid > 0)
  assert.match(store.get(fid).content, /Perception Archive Universal Framework/)
  assert.throws(() => store.update(fid, { title: 'x' }), /read-only/)
  assert.throws(() => store.removeSubtree(fid), /cannot be deleted/)
  assert.throws(() => store.add(fid, 'child'), /takes no children/)
})

test('add / read / update / path', () => {
  const { store } = tempStore()
  const root = store.add(0, 'apps', '')
  const wx = store.add(root.id, '微信', '')
  const contact = store.add(wx.id, '张三', '- type: object\n- summary: college friend')
  assert.equal(store.pathOf(contact.id), 'apps / 微信 / 张三')
  assert.equal(typeOf(contact.content), 'object')
  store.update(contact.id, { content: '- type: object\n- summary: updated' })
  assert.match(store.get(contact.id).content, /updated/)
  assert.equal(store.countSubtree(root.id), 3)
})

test('move rejects cycles and works normally', () => {
  const { store } = tempStore()
  const a = store.add(0, 'a', '')
  const b = store.add(a.id, 'b', '')
  assert.throws(() => store.move(a.id, b.id), /descendant/)
  const c = store.add(0, 'c', '')
  store.move(b.id, c.id)
  assert.equal(store.pathOf(b.id), 'c / b')
})

test('delete archives the whole subtree and restore brings it back', () => {
  const { store } = tempStore()
  const a = store.add(0, 'a', '')
  store.add(a.id, 'a1', '')
  store.add(a.id, 'a2', '')
  const r = store.removeSubtree(a.id)
  assert.equal(r.count, 3)
  assert.equal(store.list().length, 1) // only framework
  const arch = store.listArchive()
  assert.equal(arch.total, 1)
  assert.equal(arch.rows[0].nodeCount, 3)
  const restored = store.restore(r.archiveId)
  assert.equal(restored.restored, 3)
  assert.equal(store.listArchive().total, 0)
  assert.ok(store.list().some(n => n.title === 'a1'))
})

test('purge removes archive data permanently', () => {
  const { store } = tempStore()
  const a = store.add(0, 'a', '')
  const r = store.removeSubtree(a.id)
  store.purge(r.archiveId)
  assert.equal(store.listArchive().total, 0)
})

test('skeleton injects titles and shows truncation visibly', () => {
  const { store } = tempStore()
  const root = store.add(0, 'apps', '')
  for (let i = 0; i < 40; i++) store.add(root.id, `node-${i}-${'x'.repeat(20)}`, '')
  const full = store.skeleton({ maxNodes: 5000, budgetTokens: 200000 })
  assert.ok(full.shown >= 41)
  assert.equal(full.truncated, false)
  const cut = store.skeleton({ maxNodes: 10, budgetTokens: 200000 })
  assert.equal(cut.shown, 10)
  assert.match(cut.text, /more nodes not shown here/)
  const noSpace = store.skeleton({ maxNodes: 5000, budgetTokens: 300 })
  assert.ok(noSpace.tokens <= 400)
  assert.match(noSpace.text, /more nodes not shown here/)
})

test('search matches title and content', () => {
  const { store } = tempStore()
  store.add(0, 'persons', '')
  const n = store.add(0, '张三', '- type: object\n- summary: college friend')
  const byTitle = store.search('张三')
  assert.equal(byTitle[0].id, n.id)
  const byContent = store.search('college friend')
  assert.ok(byContent.some(r => r.id === n.id))
})

test('token estimator is monotonic', () => {
  assert.ok(estimateTokens('abcdefgh') >= 2)
  assert.ok(estimateTokens('中文中文') > estimateTokens('abcdefgh'))
})
