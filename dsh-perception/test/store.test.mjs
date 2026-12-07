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
  const wx = store.add(root.id, 'WX', '')
  const contact = store.add(wx.id, 'Morgan', '- type: object\n- summary: college friend')
  assert.equal(store.pathOf(contact.id), 'apps / WX / Morgan')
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
  const n = store.add(0, 'Morgan', '- type: object\n- summary: college friend')
  const byTitle = store.search('Morgan')
  assert.equal(byTitle[0].id, n.id)
  const byContent = store.search('college friend')
  assert.ok(byContent.some(r => r.id === n.id))
})

test('token estimator is monotonic', () => {
  assert.ok(estimateTokens('abcdefgh') >= 2)
  assert.ok(estimateTokens('中文中文') > estimateTokens('abcdefgh'))
})

test('a v1 framework node is revised once to the neutral edition, old text kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-perception-mig-'))
  const first = new PerceptionStore({ dataDir: dir })
  const fid = first.frameworkId()
  // Simulate a tree that shipped with the phone edition of the standard.
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'tree.json'), 'utf8'))
  const fw = raw.nodes.find(n => n.id === fid)
  fw.content = '# Perception Archive Universal Framework v1.0\n\nphone edition'
  fs.writeFileSync(path.join(dir, 'tree.json'), JSON.stringify(raw), 'utf8')

  const second = new PerceptionStore({ dataDir: dir })
  assert.match(second.get(fid).content, /Universal Framework v3\.0/)
  assert.match(second.get(fid).content, /hosts \/ services \/ projects/)
  const backup = fs.readFileSync(path.join(dir, 'framework.v1.bak.txt'), 'utf8')
  assert.match(backup, /v1\.0/)

  // A later boot must neither rewrite the backup nor touch the tree again.
  const before = fs.readFileSync(path.join(dir, 'tree.json'), 'utf8')
  const third = new PerceptionStore({ dataDir: dir })
  assert.equal(third.get(fid).content, second.get(fid).content)
  assert.equal(fs.readFileSync(path.join(dir, 'tree.json'), 'utf8'), before)
  assert.equal(fs.readFileSync(path.join(dir, 'framework.v1.bak.txt'), 'utf8'), backup)

  // A v2 tree migrating to v3 keeps its own backup, and never overwrites v1's.
  const raw2 = JSON.parse(fs.readFileSync(path.join(dir, 'tree.json'), 'utf8'))
  raw2.nodes.find(n => n.id === fid).content = '# Perception Archive Universal Framework v2.0\n\nserver edition'
  fs.writeFileSync(path.join(dir, 'tree.json'), JSON.stringify(raw2), 'utf8')
  const fourth = new PerceptionStore({ dataDir: dir })
  assert.match(fourth.get(fid).content, /v3\.0/)
  assert.match(fs.readFileSync(path.join(dir, 'framework.v2.bak.txt'), 'utf8'), /server edition/)
  assert.equal(fs.readFileSync(path.join(dir, 'framework.v1.bak.txt'), 'utf8'), backup)
})

test('the neutral edition forbids credential values, names all sources, and demotes examples', () => {
  const { store } = tempStore()
  const c = store.get(store.frameworkId()).content
  assert.match(c, /Never write a password, token or private key/)
  assert.match(c, /source: manual\|agent\|ssh\|scan\|log\|screenshot/)
  assert.match(c, /older hints \(system \/ device \/ media/)
  assert.match(c, /Never create a node just because an example shows one/)
  assert.match(c, /environment-neutral/)
})

test('an external edit is picked up, not overwritten by the cached copy', () => {
  const { store, dir } = tempStore()
  const file = path.join(dir, 'tree.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  raw.nodes.push({ id: 999, parentId: 0, title: 'external', content: '- type: object', createdAt: 1, updatedAt: 1 })
  fs.writeFileSync(file, JSON.stringify(raw), 'utf8')

  // The read sees it immediately (no restart)...
  assert.ok(store.list().some(n => n.id === 999))
  // ...and the next write persists it instead of dropping it.
  store.add(0, 'after', '')
  const again = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.ok(again.nodes.some(n => n.id === 999))
  assert.ok(again.nodes.some(n => n.title === 'after'))
})
