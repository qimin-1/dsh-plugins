import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../lib/store.js'
import { STORE_USER, STORE_SELF, CORRECTION_DIM } from '../lib/dims.js'

/** Temp dir per test; never touches the live archive. */
function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-test-'))
  const store = new MemoryStore({ dataDir: dir })
  return { dir, store }
}

test('a new store starts empty and reports zero counts', () => {
  const { store } = tmpStore()
  assert.deepEqual(store.all(), [])
  assert.deepEqual(store.stats(), { memory: 0, work: 0, self: 0, total: 0, archived: 0, updatedAt: 0 })
})

test('add stores a trimmed entry with an incrementing id', () => {
  const { store } = tmpStore()
  const a = store.add({ content: '  用户偏好简短回复  ' })
  const b = store.add({ content: '第二条' })
  assert.equal(a.id, 1)
  assert.equal(b.id, 2)
  assert.equal(a.content, '用户偏好简短回复')
  assert.equal(a.source, 'unknown')
})

test('add refuses empty content instead of storing a blank line', () => {
  const { store } = tmpStore()
  assert.equal(store.add({ content: '   ' }), null)
  assert.equal(store.add({ content: '' }), null)
  assert.equal(store.add({}), null)
  assert.equal(store.all().length, 0)
})

test('add infers the store from the sentence subject when omitted', () => {
  const { store } = tmpStore()
  const user = store.add({ content: '他偏好简短回复' })
  const self = store.add({ content: 'I should check the log first.' })
  assert.equal(user.store, STORE_USER)
  assert.equal(self.store, STORE_SELF)
})

test('an explicit store wins over inference', () => {
  const { store } = tmpStore()
  // The sentence opens in the first person, but the caller said user store.
  const e = store.add({ content: 'I am quoted here.', store: STORE_USER })
  assert.equal(e.store, STORE_USER)
})

test('dimensions normalise into the store ladder on the way in', () => {
  const { store } = tmpStore()
  const a = store.add({ content: '偏好被记住', dim: '偏好' })
  const b = store.add({ content: 'self note', dim: '好奇', store: STORE_SELF })
  const c = store.add({ content: 'something', dim: '不存在' })
  assert.equal(a.dim, '偏好')
  assert.equal(b.dim, '好奇')
  assert.equal(c.dim, '笔记')
})

test('corrections, safety and reminders start with a higher importance', () => {
  const { store } = tmpStore()
  const corr = store.add({ content: '别再自动加 memory', dim: CORRECTION_DIM })
  const safe = store.add({ content: '不碰生产库', dim: '安全' })
  const imp = store.add({ content: '11 月 30 号要续费 ali245', dim: '重要' })
  const note = store.add({ content: '查过一遍', dim: '笔记' })
  assert.equal(corr.importance, 0.8)
  assert.equal(safe.importance, 0.8)
  // Android weights 重要 at 0.8 too. At 0.5 a renewal date ranked below a
  // passing remark about the same machine, which is the wrong way round.
  assert.equal(imp.importance, 0.8)
  assert.equal(note.importance, 0.5)
})

test('update rewrites text and keeps id and history', () => {
  const { store } = tmpStore()
  const e = store.add({ content: 'old text' })
  store.noteRecall(e.id)
  const r = store.update(e.id, 'new text')
  assert.equal(r.ok, true)
  assert.equal(r.before, 'old text')
  const after = store.get(e.id)
  assert.equal(after.content, 'new text')
  assert.equal(after.id, e.id)
  assert.equal(after.recalls, 1, 'recall history survives a rewrite')
})

test('update on a correction is refused with a reason', () => {
  const { store } = tmpStore()
  const e = store.add({ content: '别在回答里加表情', dim: CORRECTION_DIM })
  const r = store.update(e.id, '改成：可以加表情')
  assert.equal(r.ok, false)
  assert.match(r.error, /append-only/)
  // The original really is untouched.
  assert.equal(store.get(e.id).content, '别在回答里加表情')
})

test('update rejects an unknown id and empty content', () => {
  const { store } = tmpStore()
  const e = store.add({ content: 'x' })
  assert.equal(store.update(999, 'y').ok, false)
  assert.equal(store.update(e.id, '   ').ok, false)
})

test('merge joins text and is idempotent for text already present', () => {
  const { store } = tmpStore()
  const e = store.add({ content: '用户在用 Ubuntu 26.04' })
  const first = store.merge(e.id, '机器是 Dell G3')
  assert.equal(first.ok, true)
  assert.equal(store.get(e.id).content, '用户在用 Ubuntu 26.04 机器是 Dell G3')
  const again = store.merge(e.id, '机器是 Dell G3')
  assert.equal(again.unchanged, true)
  assert.equal(store.get(e.id).content, '用户在用 Ubuntu 26.04 机器是 Dell G3')
})

test('merge on a correction is refused too', () => {
  const { store } = tmpStore()
  const e = store.add({ content: '不要在开头复述问题', dim: CORRECTION_DIM })
  const r = store.merge(e.id, '也不要复述结论')
  assert.equal(r.ok, false)
  assert.match(r.error, /append-only/)
})

test('remove deletes for real, and is the only path that does', () => {
  const { store } = tmpStore()
  const e = store.add({ content: 'forget me' })
  const r = store.remove(e.id)
  assert.equal(r.ok, true)
  assert.equal(store.all().length, 0)
  assert.equal(store.remove(e.id).ok, false)
})

test('pinning is stored and reflected in stats-independent reads', () => {
  const { store } = tmpStore()
  const e = store.add({ content: 'a' })
  assert.equal(store.setPinned(e.id, true).ok, true)
  assert.equal(store.get(e.id).pinned, true)
  assert.equal(store.setPinned(e.id, false).entry.pinned, false)
  assert.equal(store.setPinned(999, true).ok, false)
})

test('exposure does not touch recall counts', () => {
  const { store } = tmpStore()
  const e = store.add({ content: 'a' })
  store.noteExposure([e.id, e.id, e.id])
  const after = store.get(e.id)
  assert.equal(after.exposures, 3)
  assert.equal(after.recalls, 0, 'being shown is not being used')
  assert.equal(after.lastRecalledAt, 0)
  // ...but it does record when it was last carried. Two timestamps, because
  // "still riding along" and "was looked up" are different facts, and the panel
  // shows both. One shared timestamp made an entry injected every turn look as
  // stale as one nobody had seen since it was written.
  assert.ok(after.lastExposedAt > 0, 'the carry time is recorded')
  assert.notEqual(after.lastExposedAt, after.lastRecalledAt)
})

/**
 * Exposure is deferred, and the deferral must not make it lossy.
 *
 * `noteExposure` runs once per request from inside the prompt section, so
 * saving there rewrote the whole archive every turn (133 KB at 192 entries) to
 * bump a counter that does not affect ordering. The write is now deferred; these
 * checks pin the two things that make the deferral safe — the count is exact in
 * memory immediately, and `flush()` is what puts it on disk.
 */
test('exposure counts are exact in memory and only reach the disk on flush', () => {
  const { store, dir } = tmpStore()
  const e = store.add({ content: 'a' })
  const onDisk = () => JSON.parse(fs.readFileSync(path.join(dir, 'memories.json'), 'utf8')).entries
    .find(x => x.id === e.id)

  store.noteExposure([e.id])
  store.noteExposure([e.id])
  assert.equal(store.get(e.id).exposures, 2, 'the live count is already right')
  assert.equal(onDisk().exposures, 0, 'but nothing was written yet')

  assert.equal(store.flush(), true, 'flush reports that it wrote')
  assert.equal(onDisk().exposures, 2, 'and the count lands')
  assert.equal(store.flush(), false, 'a second flush has nothing to do')
})

test('a real mutation flushes the pending exposure counts with it', () => {
  const { store, dir } = tmpStore()
  const a = store.add({ content: 'a' })
  const b = store.add({ content: 'b' })
  store.noteExposure([a.id, b.id])
  store.add({ content: 'c' })  // any ordinary write
  const entries = JSON.parse(fs.readFileSync(path.join(dir, 'memories.json'), 'utf8')).entries
  assert.equal(entries.find(x => x.id === a.id).exposures, 1,
    'the bump was not left behind by the next save')
})

test('recall bumps the counter and the timestamp', () => {
  const { store } = tmpStore()
  const e = store.add({ content: 'a' })
  assert.equal(store.noteRecall([e.id]), true)
  const after = store.get(e.id)
  assert.equal(after.recalls, 1)
  assert.ok(after.lastRecalledAt > 0)
  // A single id (not wrapped in an array) works too.
  store.noteRecall(e.id)
  assert.equal(store.get(e.id).recalls, 2)
  assert.equal(store.noteRecall([9999]), false)
})

test('archived entries stay on disk but leave the store reads', () => {
  const { store, dir } = tmpStore()
  const e = store.add({ content: 'archived one' })
  assert.equal(store.setArchived(e.id, true).ok, true)
  assert.equal(store.byStore(e.store).length, 0)
  assert.equal(store.all().length, 1)
  // Reloading keeps it: archiving is not deletion.
  const reloaded = new MemoryStore({ dataDir: dir })
  assert.equal(reloaded.all().length, 1)
  assert.equal(reloaded.stats().archived, 1)
  assert.equal(reloaded.get(e.id).content, 'archived one')
  // And it can come back.
  reloaded.setArchived(e.id, false)
  assert.equal(reloaded.byStore(e.store).length, 1)
})

test('entries survive a reload with every field intact', () => {
  const { store, dir } = tmpStore()
  const e = store.add({ content: '持久化', dim: '偏好', pinned: true, source: 'tool' })
  store.noteRecall(e.id)
  store.noteExposure([e.id])
  // Exposure is deferred by design (see `dirtyExposure`): the counter runs once
  // per request and rewriting the whole archive there was 133 KB of I/O per turn
  // for a number that does not affect ordering. A clean shutdown flushes it —
  // which is exactly what this call stands for.
  store.flush()
  const again = new MemoryStore({ dataDir: dir })
  const got = again.get(e.id)
  assert.equal(got.content, '持久化')
  assert.equal(got.dim, '偏好')
  assert.equal(got.pinned, true)
  assert.equal(got.source, 'tool')
  assert.equal(got.recalls, 1)
  assert.equal(got.exposures, 1)
  assert.equal(again.stats().total, 1)
})

test('a corrupt file degrades to empty instead of throwing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-corrupt-'))
  fs.writeFileSync(path.join(dir, 'memories.json'), '{not json', 'utf8')
  const store = new MemoryStore({ dataDir: dir })
  assert.deepEqual(store.all(), [])
  // And it can still be written to.
  assert.ok(store.add({ content: 'after corruption' }))
})

test('an external edit is picked up instead of being overwritten by the cache', () => {
  // The README promises a hand edit is repaired rather than punished. That is
  // a lie if the running process serves a stale cache and clobbers the edit on
  // its next write, so the store re-reads when the file's mtime moves.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-external-'))
  const store = new MemoryStore({ dataDir: dir })
  store.add({ content: 'first entry' })
  assert.equal(store.all().length, 1)

  // Stand in for a person editing the file while the process runs.
  const file = path.join(dir, 'memories.json')
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'))
  onDisk.entries.push({ id: 99, store: STORE_USER, dim: '笔记', content: 'added by hand', recalls: 0, exposures: 0, importance: 0.5, pinned: false, archived: false, createdAt: Date.now() })
  onDisk.nextId = 100
  // Move mtime forward so the change is unmistakable.
  fs.writeFileSync(file, JSON.stringify(onDisk, null, 2), 'utf8')
  const future = new Date(Date.now() + 5000)
  fs.utimesSync(file, future, future)

  assert.equal(store.all().length, 2, 'the hand edit is visible to the running store')
  assert.equal(store.get(99).content, 'added by hand')

  // A write now adds to the edited file rather than reverting it.
  store.add({ content: 'third entry' })
  assert.equal(store.all().length, 3)
  assert.ok(store.get(99), 'the hand-added entry survived the write')
  assert.equal(store.get(100).content, 'third entry', 'nextId came from the edited file')
})

test('a half-written file is repaired field by field', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-repair-'))
  fs.writeFileSync(path.join(dir, 'memories.json'), JSON.stringify({
    entries: [{ id: 7, content: 'no store, no counters' }],
  }), 'utf8')
  const store = new MemoryStore({ dataDir: dir })
  const e = store.get(7)
  assert.equal(e.store, STORE_USER)
  assert.equal(e.dim, '笔记')
  assert.equal(e.recalls, 0)
  assert.equal(e.archived, false)
  // nextId must not collide with the surviving id.
  assert.ok(store.add({ content: 'new' }).id > 7)
})

test('per-session cursors persist and do not collide across sessions', () => {
  const { store, dir } = tmpStore()
  store.setCursor('sess-a', 12)
  store.setCursor('sess-b', 3)
  const reloaded = new MemoryStore({ dataDir: dir })
  const c = reloaded.cursors()
  assert.equal(c['sess-a'], 12)
  assert.equal(c['sess-b'], 3)
  reloaded.setCursor('sess-a', 20)
  assert.equal(reloaded.cursors()['sess-a'], 20)
})

test('writes are atomic: no stray temp files are left behind', () => {
  const { store, dir } = tmpStore()
  store.add({ content: 'a' })
  store.add({ content: 'b' })
  store.update(1, 'a2')
  const leftovers = fs.readdirSync(dir).filter(f => f.includes('.tmp-'))
  assert.deepEqual(leftovers, [])
})

test('stats separate the two stores and count archived entries apart', () => {
  const { store } = tmpStore()
  store.add({ content: 'u1', store: STORE_USER })
  store.add({ content: 'u2', store: STORE_USER })
  store.add({ content: 's1', store: STORE_SELF })
  const s = store.stats()
  assert.equal(s.memory, 2)
  assert.equal(s.self, 1)
  assert.equal(s.total, 3)
})
