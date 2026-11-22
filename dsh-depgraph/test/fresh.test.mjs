import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DepgraphStore } from '../lib/store.js'
import { DepgraphService } from '../lib/service.js'

/* Three endpoints so that removing one leaves two candidates to rank. */
function graph() {
  return {
    version: 1,
    nodes: [
      { id: 'endpoint:a', type: 'endpoint', name: 'a' },
      { id: 'endpoint:b', type: 'endpoint', name: 'b' },
      { id: 'endpoint:c', type: 'endpoint', name: 'c' },
      { id: 'agent:x', type: 'agent', name: 'codex' },
    ],
    edges: [
      { key: 'e1', from: 'agent:x', to: 'endpoint:a', type: 'binds', hard: true },
      { key: 'e2', from: 'agent:x', to: 'endpoint:b', type: 'binds', hard: true },
      { key: 'e3', from: 'agent:x', to: 'endpoint:c', type: 'binds', hard: true },
    ],
    stats: {},
  }
}

const REMOVE_A = [{ op: 'remove', id: 'endpoint:a' }]
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

/** A service with a stub worker standing in for the resident classifier. */
function withService(fn, laya = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-fresh-'))
  return (async () => {
    try {
      const store = new DepgraphStore({ dataDir: dir })
      store.saveGraph(graph())
      const service = new DepgraphService(store, {
        gate: { enabled: true },
        laya: { enabled: true, warm: true, freshBudgetMs: 60, freshColdBudgetMs: 60, ...laya },
      })
      service.worker = { alive: true, warm: async () => ({ ok: true }), touch() {}, state: () => ({ alive: true }) }
      return await fn(service, store)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })()
}

/** Make the hint refresh answer instantly with a fixed preference. */
function stubFast(service, choice = 'c0') {
  const real = service.hints.refresh.bind(service.hints)
  service.hints.refresh = opts => real({
    ...opts,
    classify: async items => ({ ok: true, model: 'stub', results: items.map(i => ({ id: i.id, choice, confidence: 0.9 })) }),
  })
}

test('fresh: a fast judgement is applied to the question that is about to be asked', async () => {
  await withService(async service => {
    stubFast(service)
    const built = await service.buildQuestionsFresh(REMOVE_A)
    assert.equal(built.hinted, 1, 'this build used a fresh hint')
    assert.equal(built.fresh.added, 1)
    assert.equal(built.fresh.timedOut, false)
    // c0 is the first rankable candidate in graph order, so prove the order
    // came from the answer by asking for the other one.
    const codes = built.meta[0].options.map(o => o.code)
    assert.deepEqual(codes.slice(-2), ['delete', 'keep'], 'the pinned tail is untouched')
  })
})

test('fresh: the order really comes from the model, not from graph order', async () => {
  await withService(async service => {
    // Ask for the second candidate by name: answer 'c1'.
    const real = service.hints.refresh.bind(service.hints)
    service.hints.refresh = opts => real({
      ...opts,
      classify: async items => ({ ok: true, results: items.map(i => ({ id: i.id, choice: 'c1', confidence: 0.9 })) }),
    })
    const plain = service.buildQuestionsOnly(REMOVE_A)
    const second = plain.meta[0].options.filter(o => o.code.includes(':'))[1].code
    const built = await service.buildQuestionsFresh(REMOVE_A)
    assert.equal(built.meta[0].options[0].code, second, 'the model-chosen candidate leads this very question')
    assert.match(built.questions[0].detail, /只是排序，不是建议/)
  })
})

test('fresh: a judgement that arrives too late is abandoned, and the question is not held', async () => {
  await withService(async service => {
    const real = service.hints.refresh.bind(service.hints)
    service.hints.refresh = async opts => {
      await delay(200) // longer than the 60 ms budget
      return real({ ...opts, classify: async items => ({ ok: true, results: items.map(i => ({ id: i.id, choice: 'c1', confidence: 0.9 })) }) })
    }
    const started = Date.now()
    const built = await service.buildQuestionsFresh(REMOVE_A)
    const elapsed = Date.now() - started
    assert.ok(elapsed < 180, `must not wait for the slow answer (waited ${elapsed}ms)`)
    assert.equal(built.fresh.timedOut, true)
    assert.equal(built.hinted, 0, 'the late answer did not change this question')
    // …but it is not wasted: it lands in the cache for the next one.
    await delay(220)
    assert.equal(service.hints.count(), 1, 'the abandoned refresh still cached its result')
    const next = service.buildQuestionsOnly(REMOVE_A)
    assert.equal(next.hinted, 1, 'the next identical question gets it')
  })
})

test('fresh: with laya disabled the question is never held and nothing is spawned', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-fresh-off-'))
  try {
    const store = new DepgraphStore({ dataDir: dir })
    store.saveGraph(graph())
    const service = new DepgraphService(store, { gate: { enabled: true }, laya: { enabled: false } })
    let called = 0
    service.hints.refresh = async () => { called += 1; return { ok: true, added: 1 } }
    const built = await service.buildQuestionsFresh(REMOVE_A)
    assert.equal(called, 0)
    assert.equal(built.fresh.budgetMs, 0)
    assert.equal(built.hinted, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('fresh: freshWhen "never" means never hold a question, even with the model on', async () => {
  await withService(async service => {
    service.laya.freshWhen = 'never'
    let called = 0
    service.hints.refresh = async () => { called += 1; return { ok: true, added: 1 } }
    const built = await service.buildQuestionsFresh(REMOVE_A)
    assert.equal(called, 0)
    assert.equal(built.fresh.budgetMs, 0)
  }, { freshWhen: 'never' })
})

test('fresh: a cold worker gets the longer budget, because loading takes seconds', async () => {
  await withService(async service => {
    service.laya.freshBudgetMs = 25
    service.laya.freshColdBudgetMs = 400
    service.worker.alive = false
    assert.equal(service.freshBudget(), 400)
    service.worker.alive = true
    assert.equal(service.freshBudget(), 25)
  })
})

test('fresh: ask() hands the already-reordered options to the answerer', async () => {
  await withService(async service => {
    const real = service.hints.refresh.bind(service.hints)
    service.hints.refresh = opts => real({
      ...opts,
      classify: async items => ({ ok: true, results: items.map(i => ({ id: i.id, choice: 'c1', confidence: 0.9 })) }),
    })
    let seen = null
    service.hasAnswerer = () => true
    service.askUser = async questions => {
      seen = questions
      return { answers: [{ id: questions[0].id, selected: [questions[0].options[0].label] }] }
    }
    const plain = service.buildQuestionsOnly(REMOVE_A)
    const second = plain.meta[0].options.filter(o => o.code.includes(':'))[1].code
    const out = await service.ask(REMOVE_A)
    assert.equal(out.asked, true)
    assert.equal(out.fresh.added, 1, 'the question shown to the user carried a fresh hint')
    assert.equal(out.decisions[0].choice, second, 'and the user picked the freshly-ranked candidate')
    assert.match(seen[0].options[0].label, /改绑到 c/)
  })
})

test('fresh: ask() still works when the judgement never arrives', async () => {
  await withService(async service => {
    service.hints.refresh = async () => { await delay(300); return { ok: true, added: 1 } }
    service.hasAnswerer = () => true
    service.askUser = async questions => ({ answers: [{ id: questions[0].id, selected: [questions[0].options[0].label] }] })
    const out = await service.ask(REMOVE_A)
    assert.equal(out.ok, true)
    assert.equal(out.asked, true, 'a slow model must never stop the user from being asked')
    assert.equal(out.fresh.timedOut, true)
  })
})
