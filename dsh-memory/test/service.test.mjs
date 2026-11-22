/**
 * The consolidator, tested against real session logs on disk.
 *
 * These tests exist because of a specific, expensive mistake: the first build
 * read transcripts through a live agent, and every real run recorded
 * `"skipped": "session is no longer live"`. The unit tests passed anyway,
 * because they handed the service a fake agent that was, by construction, more
 * available than any real one.
 *
 * So nothing here mocks the transcript. Each test writes an actual
 * multi-frame `session.v4.jsonl.zstd` and lets the shipped reader decompress it.
 * If the reader regresses to "first frame only", these fail.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../lib/store.js'
import { MemoryService } from '../lib/service.js'
import { LogBuilder, sessionsRoot } from './fixtures.mjs'

function setup(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-svc-'))
  const root = sessionsRoot()
  const store = new MemoryStore({ dataDir: dir })
  const config = {
    enabled: true,
    sessionsDir: root,
    memoryBudget: 350000,
    workBudget: 200000,
    selfBudget: 100000,
    standingBudget: 20000,
    idleMs: 30000,
    sweepMs: 120000,
    maxSpanChars: 120000,
    ...overrides,
  }
  const service = new MemoryService(store, config)
  return { dir, root, store, service, config }
}

/** A log with two real turns, written in two frames. */
function twoTurnLog(overrides = {}) {
  const b = new LogBuilder(overrides)
  b.user('我在用 Ubuntu 26.04 的笔记本')
  b.assistant('记下了。')
  b.user('以后回复短一点')
  b.assistant('好。')
  return b
}

/* ------------------------------ the reader ------------------------------- */

test('the consolidator reads a session straight from disk, with no agent at all', async () => {
  const { service, store } = setup()
  const log = twoTurnLog()
  log.toDisk(service.config.sessionsDir)
  let prompt = ''
  service.ask = async ({ prompt: p }) => { prompt = p; return '{"ops":[]}' }
  const r = await service.consolidateSession(log.sessionId)
  assert.equal(r.ok, true, 'a run succeeds with no live agent in the picture')
  assert.equal(r.skipped, undefined)
  assert.match(prompt, /Ubuntu 26\.04/)
  assert.match(prompt, /回复短一点/, 'the second frame was read too')
})

test('every frame of a multi-frame log is read, not just the first', async () => {
  // The trap this guards: zstdDecompressSync on a concatenated buffer returns
  // the first frame's text and does not throw. A log written in two writes
  // would look like a session that said one thing.
  const { service } = setup()
  const log = new LogBuilder({ sessionId: 'session-multi' })
  log.user('第一帧说的话')
  log.toDisk(service.config.sessionsDir, { version: 'v4' })
  // Append two more frames the way a running session would.
  const dir = path.join(service.config.sessionsDir, 'ws', 'session-multi')
  log.user('第二帧说的话')
  log.user('第三帧说的话')
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.concat(log.frames))

  let prompt = ''
  service.ask = async ({ prompt: p }) => { prompt = p; return '{"ops":[]}' }
  const r = await service.consolidateSession('session-multi')
  assert.equal(r.ok, true)
  assert.match(prompt, /第一帧/)
  assert.match(prompt, /第二帧/)
  assert.match(prompt, /第三帧/)
})

test('harness plumbing is not part of the conversation', async () => {
  const { service } = setup()
  const log = new LogBuilder({ sessionId: 'session-plumb' })
  log.injection('WORKSPACE INSTRUCTIONS: you are a coding agent, '.repeat(40))
  log.user('真正说的话')
  log.assistant('好的。')
  log.toDisk(service.config.sessionsDir)
  let prompt = ''
  service.ask = async ({ prompt: p }) => { prompt = p; return '{"ops":[]}' }
  await service.consolidateSession('session-plumb')
  assert.match(prompt, /真正说的话/)
  assert.doesNotMatch(prompt, /WORKSPACE INSTRUCTIONS/, 'the scaffolding stays out of the prompt')
})

test('the older event generation is read as well as the current one', async () => {
  const { service } = setup()
  const log = new LogBuilder({ sessionId: 'session-old' })
  // Pre-splice format: a finished user/message, and streamed assistant prose.
  log.write({ type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '旧格式的用户话' }] } })
  log.assistantStream('旧格式的回答')
  log.toDisk(service.config.sessionsDir, { version: 'v3' })
  let prompt = ''
  service.ask = async ({ prompt: p }) => { prompt = p; return '{"ops":[]}' }
  const r = await service.consolidateSession('session-old')
  assert.equal(r.ok, true)
  assert.match(prompt, /旧格式的用户话/)
  assert.match(prompt, /旧格式的回答/)
})

/* -------------------------------- applying -------------------------------- */

test('a model answer is applied as memory, work and entity writes', async () => {
  const { service, store } = setup()
  const log = twoTurnLog({ sessionId: 'session-apply' })
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => JSON.stringify({
    ops: [
      { op: 'add', store: 'memory', dim: '环境', content: 'Notebook runs Ubuntu 26.04.' },
      { op: 'add', store: 'work', dim: '事', content: 'Read the session log from disk instead of the agent.' },
      { op: 'add', store: 'self', dim: '成长', content: 'I stopped trusting a decompressor that does not throw.' },
    ],
    entities: [{ name: 'dsh-memory', type: '项目', attributes: { 关系: '正在开发的插件' } }],
  })
  const r = await service.consolidateSession('session-apply')
  assert.equal(r.applied.added, 3)
  assert.equal(r.applied.entities, 1)
  assert.equal(store.all().length, 3)
  assert.deepEqual(store.stats().memory, 1)
  assert.deepEqual(store.stats().work, 1)
  assert.deepEqual(store.stats().self, 1)
  const card = store.entities()[0]
  assert.equal(card.name, 'dsh-memory')
  assert.equal(card.type, '项目')
  assert.equal(card.attributes['关系'], '正在开发的插件')
})

test('a consolidator merge replaces the entry with the full merged text, not appends', async () => {
  // The regression this guards: the prompt tells the model a merge op carries
  // "the merged full text" / "complete replacement content". Routing that through
  // store.merge() (which folds a fragment onto the end) appended the full text to
  // an entry that already contained it, doubling every merged memory. On the live
  // archive entry 53 grew to 2287 chars with six verbatim-repeated sentences.
  // Android's merge is updateMemoryContent — a replace — and so is this.
  const { service, store } = setup()
  const seed = store.add({ content: 'The laptop runs Ubuntu 26.04.', store: 'memory', dim: '环境' })
  const log = twoTurnLog({ sessionId: 'session-merge' })
  log.toDisk(service.config.sessionsDir)
  const merged = 'The laptop runs Ubuntu 26.04 on a Dell G3 3579, wired at 192.168.0.105.'
  service.ask = async () => JSON.stringify({
    ops: [{ op: 'merge', id: seed.id, store: 'memory', dim: '环境', content: merged }],
  })
  const r = await service.consolidateSession('session-merge')
  assert.equal(r.applied.merged, 1)
  assert.equal(r.applied.failed, 0)
  const e = store.get(seed.id)
  assert.equal(e.content, merged, 'the full merged text replaces, it is not appended')
  assert.equal(e.id, seed.id, 'id is kept')
  assert.equal(e.dim, '环境', 'dimension is kept')
  assert.ok(!e.content.includes('Ubuntu 26.04. The laptop'), 'no doubled sentence')
})

test('a consolidator merge on a correction is refused, like an update', async () => {
  const { service, store } = setup()
  const seed = store.add({ content: 'User corrected: never batch-test upstream keys.', store: 'memory', dim: '纠正' })
  const log = twoTurnLog({ sessionId: 'session-merge-corr' })
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => JSON.stringify({
    ops: [{ op: 'merge', id: seed.id, content: 'rewritten correction' }],
  })
  const r = await service.consolidateSession('session-merge-corr')
  assert.equal(r.applied.merged, 0)
  assert.equal(r.applied.failed, 1, '纠正 is append-only; a merge cannot rewrite it')
  assert.equal(store.get(seed.id).content, 'User corrected: never batch-test upstream keys.')
})

test('the same entity named twice completes one card instead of making two', async () => {
  const { service, store } = setup()
  const log = twoTurnLog({ sessionId: 'session-ent' })
  log.toDisk(service.config.sessionsDir)
  let round = 0
  service.ask = async () => {
    round += 1
    return JSON.stringify({
      ops: [],
      entities: [{
        name: 'lan105',
        type: round === 1 ? '地点' : '技术',
        attributes: round === 1 ? { 关系: '笔记本' } : { 系统: 'Ubuntu 26.04' },
      }],
    })
  }
  await service.consolidateSession('session-ent')
  // Force a second run over fresh text.
  const log2 = new LogBuilder({ sessionId: 'session-ent' })
  log2.user('再说一句')
  log2.toDisk(service.config.sessionsDir)
  // The rewrite above replaced the file; clear the mark so the span is re-read.
  store.setCursor('session-ent', 0)
  await service.consolidateSession('session-ent')
  const cards = store.entities()
  assert.equal(cards.length, 1, 'one card, not two')
  assert.equal(cards[0].attributes['关系'], '笔记本')
  assert.equal(cards[0].attributes['系统'], 'Ubuntu 26.04', 'the second mention added a key')
})

/* ------------------------------- bookkeeping ------------------------------ */

test('a second run over an unchanged log reads nothing new', async () => {
  const { service } = setup()
  const log = twoTurnLog({ sessionId: 'session-again' })
  log.toDisk(service.config.sessionsDir)
  let calls = 0
  service.ask = async () => { calls += 1; return '{"ops":[]}' }
  await service.consolidateSession('session-again')
  const second = await service.consolidateSession('session-again')
  assert.equal(second.skipped, 'nothing new')
  assert.equal(calls, 1, 'the second pass cost no request')
})

test('the mark advances only after a usable answer', async () => {
  const { service, store } = setup()
  const log = twoTurnLog({ sessionId: 'session-mark' })
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => 'I could not find anything worth keeping, sorry.'
  const r = await service.consolidateSession('session-mark')
  assert.equal(r.ok, true)
  assert.equal(r.hadAnswer, false)
  assert.equal(store.all().length, 0)
  assert.deepEqual(store.cursors(), {}, 'the span stays unread so it is retried')
  assert.equal(store.failCount('session-mark'), 1, 'and the failure is counted')
})

test('a successful run clears the failure count', async () => {
  const { service, store } = setup()
  const log = twoTurnLog({ sessionId: 'session-clear' })
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => { throw new Error('upstream 503') }
  await service.consolidateSession('session-clear')
  assert.equal(store.failCount('session-clear'), 1)
  service.ask = async () => '{"ops":[]}'
  await service.consolidateSession('session-clear')
  assert.equal(store.failCount('session-clear'), 0)
})

test('a model failure is counted, stored with its reason, and changes nothing', async () => {
  const { service, store } = setup()
  const log = twoTurnLog({ sessionId: 'session-fail' })
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => { throw new Error('upstream 503') }
  const r = await service.consolidateSession('session-fail')
  assert.equal(r.ok, false)
  assert.match(r.error, /503/)
  assert.equal(store.all().length, 0)
  assert.deepEqual(store.cursors(), {})
  const fail = store.fails()['session-fail']
  assert.equal(fail.count, 1)
  assert.match(fail.reason, /503/, 'the reason outlives the log line')
})

test('an empty answer is a complete answer and does advance the mark', async () => {
  const { service, store } = setup()
  const log = twoTurnLog({ sessionId: 'session-empty' })
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => '{"ops":[],"entities":[]}'
  const r = await service.consolidateSession('session-empty')
  assert.equal(r.hadAnswer, true)
  assert.ok(store.cursors()['session-empty'] > 0)
})

test('a span with nothing human in it spends no request, and is not re-read forever', async () => {
  // The bug this caught: with no turns at all, the mark stayed at 0, and
  // `#alreadyAhead` requires a non-zero mark — so every sweep re-decompressed
  // the session. On a machine with 68 logs that is 68 pointless decompressions
  // every two minutes, and a panel that reads "0 done" while nothing is wrong.
  const { service, store } = setup()
  const log = new LogBuilder({ sessionId: 'session-noise' })
  log.injection('skill catalog: '.repeat(50))
  log.toDisk(service.config.sessionsDir)
  let calls = 0
  service.ask = async () => { calls += 1; return '{"ops":[]}' }
  const r = await service.consolidateSession('session-noise')
  assert.equal(r.skipped, 'nothing new', 'there is nothing to read, and it says so')
  assert.equal(calls, 0, 'no request for a span with nothing to read')
  assert.ok(store.cursors()['session-noise'] > 0, 'the mark moved past the noise')
  const again = await service.sweep()
  assert.equal(again.queued, 0, 'and the sweep leaves it alone from then on')
})

test('no model configured is a skip, not a per-session failure', async () => {
  // On a real boot with no route resolved yet, 64 sessions each recorded
  // "no answer from the model" — one missing configuration fact turned into 64
  // failure entries, burying the per-session reasons the file exists to show.
  const { service, store } = setup()
  const log = twoTurnLog({ sessionId: 'session-nomodel' })
  log.toDisk(service.config.sessionsDir)
  service.ask = null
  const r = await service.consolidateSession('session-nomodel')
  assert.equal(r.skipped, 'no model available')
  assert.equal(store.fails()['session-nomodel'], undefined, 'nothing is counted against the session')
})

test('a missing log is a reported skip, not a throw', async () => {
  const { service } = setup()
  service.ask = async () => '{"ops":[]}'
  const r = await service.consolidateSession('session-does-not-exist')
  assert.equal(r.ok, false)
  assert.match(r.skipped, /no log on disk/)
})

test('disabled config short-circuits everything', async () => {
  const { service } = setup({ enabled: false })
  service.ask = async () => '{"ops":[]}'
  const r = await service.consolidateSession('session-x')
  assert.equal(r.skipped, 'disabled')
})

/* --------------------------------- reporting ------------------------------ */

test('every run outcome is written to disk, including the ones that wrote no memory', async () => {
  const { service, dir } = setup()
  const log = twoTurnLog({ sessionId: 'session-report' })
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => '{"ops":[],"entities":[]}'
  await service.consolidateSession('session-report')
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'last-run.json'), 'utf8'))
  assert.equal(report.ok, true)
  assert.equal(report.hadAnswer, true)
  assert.deepEqual(report.applied, { added: 0, updated: 0, merged: 0, failed: 0, entities: 0 })
  assert.equal(report.sessionId, 'session-report')
  assert.ok(report.promptChars > 0)
  assert.match(report.answerHead, /ops/, 'the raw answer head is kept for inspection')
})

test('a run report survives a restart', async () => {
  const { service, dir, config } = setup()
  const log = twoTurnLog({ sessionId: 'session-restart' })
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => '{"ops":[]}'
  await service.consolidateSession('session-restart')
  const revived = new MemoryService(new MemoryStore({ dataDir: dir }), config)
  assert.equal(revived.lastRun().sessionId, 'session-restart')
  assert.equal(revived.lastRun().ok, true)
})

/* ----------------------------------- sweep -------------------------------- */

test('the sweep finds sessions the idle timer never saw', async () => {
  const { service } = setup()
  const a = twoTurnLog({ sessionId: 'session-a' })
  a.toDisk(service.config.sessionsDir)
  const b = new LogBuilder({ sessionId: 'session-b' })
  b.user('另一段对话')
  b.assistant('好的')
  b.toDisk(service.config.sessionsDir)
  let calls = 0
  service.ask = async () => { calls += 1; return '{"ops":[]}' }
  const r = await service.sweep()
  assert.equal(r.queued, 2)
  await service.drain()
  assert.equal(calls, 2, 'both sessions were read')
})

test('the sweep skips a log already read at the same size and mtime', async () => {
  const { service } = setup()
  const log = twoTurnLog({ sessionId: 'session-done' })
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => '{"ops":[]}'
  await service.consolidateSession('session-done')
  const r = await service.sweep()
  assert.equal(r.queued, 0)
  assert.equal(r.scanned, 1)
})

test('a log that grows is picked up again by the sweep', async () => {
  const { service } = setup()
  const log = twoTurnLog({ sessionId: 'session-grow' })
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => '{"ops":[]}'
  await service.consolidateSession('session-grow')
  // One more write, as a running session appends.
  log.user('又说了一句')
  log.toDisk(service.config.sessionsDir)
  const r = await service.sweep()
  assert.equal(r.queued, 1, 'the new frame makes the log eligible again')
})

test('concurrent calls for one session share a single run', async () => {
  const { service } = setup()
  const log = twoTurnLog({ sessionId: 'session-dup' })
  log.toDisk(service.config.sessionsDir)
  let calls = 0
  service.ask = async () => {
    calls += 1
    await new Promise(r => setTimeout(r, 20))
    return JSON.stringify({ ops: [{ op: 'add', content: 'once' }] })
  }
  const [a, b] = await Promise.all([
    service.consolidateSession('session-dup'),
    service.consolidateSession('session-dup'),
  ])
  assert.equal(calls, 1, 'the second caller joined the in-flight run')
  assert.deepEqual(a, b)
})

test('noteActivity coalesces a burst into one queued session', async () => {
  const { service } = setup({ idleMs: 10 })
  const log = twoTurnLog({ sessionId: 'session-burst' })
  log.toDisk(service.config.sessionsDir)
  let calls = 0
  service.ask = async () => { calls += 1; return '{"ops":[]}' }
  service.noteActivity('session-burst')
  service.noteActivity('session-burst')
  service.noteActivity('session-burst')
  assert.equal(service.queue.size, 1)
  await service.drain()
  assert.equal(calls, 1)
  service.dispose()
})

test('ops pointing at missing ids count as failures without aborting the batch', async () => {
  const { service, store } = setup()
  const log = twoTurnLog({ sessionId: 'session-ids' })
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => JSON.stringify({
    ops: [
      { op: 'update', id: 999, content: 'x' },
      { op: 'add', content: 'the one that worked' },
    ],
  })
  const r = await service.consolidateSession('session-ids')
  assert.equal(r.applied.failed, 1)
  assert.equal(r.applied.added, 1)
  assert.equal(store.all().length, 1)
})

test('a huge span is truncated for the request but the mark only moves past what was read', async () => {
  const { service, store } = setup({ maxSpanChars: 2000 })
  const log = new LogBuilder({ sessionId: 'session-big' })
  for (let i = 0; i < 120; i++) log.user(`第 ${i} 条：${'长'.repeat(60)}`)
  log.toDisk(service.config.sessionsDir)
  let sawChars = 0
  let sentSeq = 0
  service.ask = async ({ prompt }) => { sawChars = prompt.length; return '{"ops":[]}' }
  const r = await service.consolidateSession('session-big')
  assert.ok(sawChars > 0)
  assert.ok(r.messages < 120, 'only part of the span was sent')
  sentSeq = store.cursors()['session-big']
  assert.ok(sentSeq > 0 && sentSeq < 120, 'the mark sits inside the log, not past it')
})

/**
 * A partial read must stay queued.
 *
 * The file stamp in `progress.json` describes the WHOLE log, and `#alreadyAhead`
 * skips a session whose stamp matches and whose mark is non-zero. Writing that
 * stamp after a partial read therefore retired the untried turns: `sweep` saw
 * "same file, mark set" and skipped, so the remaining span only came back when
 * the log grew again — for an abandoned session, never. The comment said "the
 * rest is read next time"; this test is what makes that true.
 */
test('a partially read log is offered to the sweep again, not retired', async () => {
  const { service, store } = setup({ maxSpanChars: 2000 })
  const log = new LogBuilder({ sessionId: 'session-partial' })
  for (let i = 0; i < 60; i++) log.user(`第 ${i} 条：${'长'.repeat(60)}`)
  log.toDisk(service.config.sessionsDir)

  service.ask = async () => '{"ops":[]}'
  const first = await service.consolidateSession('session-partial')
  assert.ok(first.messages < 60, 'the first run could not send everything')
  assert.match(String(first.note || ''), /stays queued/, 'the report says the rest is queued')

  const queued = service.pending()
  const row = queued.sessions.find(s => s.sessionId === 'session-partial')
  assert.equal(row.done, false, 'the sweep must not treat a partial read as finished')

  const again = await service.sweep()
  assert.ok(again.queued >= 1, 'the remaining span is picked up by the next sweep')

  // Drain the rest and confirm the session eventually completes.
  let guard = 0
  while (store.cursors()['session-partial'] < 60 && guard++ < 20) {
    await service.consolidateSession('session-partial')
  }
  const finalRow = service.pending().sessions.find(s => s.sessionId === 'session-partial')
  assert.equal(finalRow.done, true, 'once every turn has been sent it is finally done')
})

test('maxTurnsPerRun bounds the run by count even when the characters would fit', async () => {
  const { service } = setup({ maxSpanChars: 10_000_000, maxTurnsPerRun: 10 })
  const log = new LogBuilder({ sessionId: 'session-many' })
  for (let i = 0; i < 40; i++) log.user(`t${i}`)
  log.toDisk(service.config.sessionsDir)
  service.ask = async () => '{"ops":[]}'
  const r = await service.consolidateSession('session-many')
  assert.equal(r.messages, 10, 'exactly the turn cap was sent')
})

test('dispose stops the timer and refuses later work', async () => {
  const { service } = setup({ idleMs: 5 })
  service.noteActivity('session-x')
  service.dispose()
  assert.equal(service.closed, true)
  const r = await service.consolidateSession('session-x')
  assert.equal(r.skipped, 'disabled')
})

test('applyOps is the same validated path the model output takes', () => {
  const { service, store } = setup()
  const out = service.applyOps([
    { op: 'add', content: 'one', dim: '笔记' },
    { op: 'add', content: 'two', dim: '笔记' },
    { op: 'update', id: 999, content: 'x' },
  ])
  assert.equal(out.added, 2)
  assert.equal(out.failed, 1)
  assert.equal(store.all().length, 2)
})

/* --------------------------------- pending -------------------------------- */

test('pending lists every log with its mark, so "nothing happened" is explainable', async () => {
  const { service } = setup()
  const done = twoTurnLog({ sessionId: 'session-done-2' })
  done.toDisk(service.config.sessionsDir)
  const fresh = new LogBuilder({ sessionId: 'session-fresh' })
  fresh.user('没读过的')
  fresh.toDisk(service.config.sessionsDir)
  service.ask = async () => '{"ops":[]}'
  await service.consolidateSession('session-done-2')
  const p = service.pending()
  assert.equal(p.scanned, 2)
  assert.equal(p.done, 1)
  const freshRow = p.sessions.find(s => s.sessionId === 'session-fresh')
  assert.equal(freshRow.done, false)
  assert.equal(freshRow.cursor, 0)
})
