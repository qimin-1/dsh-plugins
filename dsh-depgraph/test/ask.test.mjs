import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DepgraphStore } from '../lib/store.js'
import { DepgraphService } from '../lib/service.js'

function fixtureGraph() {
  return {
    version: 1,
    nodes: [
      { id: 'endpoint:http://127.0.0.1:3131/mcp', type: 'endpoint', name: 'http://127.0.0.1:3131/mcp' },
      { id: 'endpoint:http://127.0.0.1:3999/v1', type: 'endpoint', name: 'http://127.0.0.1:3999/v1' },
      { id: 'agent:host/a', type: 'agent', name: 'codex' },
    ],
    edges: [
      { key: 'a1', from: 'agent:host/a', to: 'endpoint:http://127.0.0.1:3131/mcp', type: 'binds', hard: true },
      { key: 'a2', from: 'agent:host/a', to: 'endpoint:http://127.0.0.1:3999/v1', type: 'binds', hard: true },
    ],
    stats: {},
  }
}

function withService(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-ask-'))
  return (async () => {
    try {
      const store = new DepgraphStore({ dataDir: dir })
      store.saveGraph(fixtureGraph())
      const service = new DepgraphService(store, { gate: { enabled: true } })
      // `await` is the point: without it the temp directory is removed before
      // the async body ever runs, and every later write silently goes nowhere.
      return await fn(service, store, dir)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })()
}

const REMOVE = [{ op: 'remove', id: 'endpoint:http://127.0.0.1:3131/mcp' }]

test('ask: no answerer means the questions come back unasked, and nothing is recorded', async () => {
  await withService(async (service, store) => {
    const out = await service.ask(REMOVE)
    assert.equal(out.ok, true)
    assert.equal(out.asked, false)
    assert.match(out.reason, /no user-questions answerer|render/)
    assert.equal(out.questions.length, 1)
    assert.equal(out.decisions.length, 0)
    assert.equal(store.decisions().length, 0, 'an unasked question must not invent an answer')
  })
})

test('ask: a working answerer records every answer and forms a precedent', async () => {
  await withService(async (service, store) => {
    let seen = null
    service.hasAnswerer = () => true
    service.askUser = async (questions) => {
      seen = questions
      return { answers: [{ id: questions[0].id, selected: [questions[0].options[0].label] }] }
    }
    const out = await service.ask(REMOVE)
    assert.equal(out.asked, true)
    assert.equal(seen.length, 1)
    assert.equal(out.decisions.length, 1)
    assert.equal(out.decisions[0].promoted, false)
    const rows = store.decisions()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].source, 'gate-ask')
    assert.equal(rows[0].situation, '删除实体时')
  })
})

test('ask: three identical answers promote to a convention, and the next ask puts it first', async () => {
  await withService(async (service, store) => {
    service.hasAnswerer = () => true
    // Always answer with the same CODE, whichever position it currently sits
    // in: the options reorder as a precedent forms, so an index would drift.
    let wanted = null
    service.askUser = async (questions) => {
      const built = service.buildQuestionsOnly(REMOVE)
      if (!wanted) wanted = built.meta[0].options.find(o => o.code === 'disable').code
      const idx = built.meta[0].options.findIndex(o => o.code === wanted)
      return { answers: [{ id: questions[0].id, selected: [questions[0].options[idx].label] }] }
    }
    for (let i = 0; i < 3; i++) await service.ask(REMOVE)
    const rows = store.decisions()
    assert.equal(rows.length, 3)
    assert.equal(store.conventions().length, 1, 'three identical answers must form a convention')
    const built = service.buildQuestionsOnly(REMOVE)
    assert.equal(built.meta[0].options[0].code, wanted, 'the convention must be offered first')
  })
})

test('ask: a delete answer never becomes a convention, however often chosen', async () => {
  await withService(async (service, store) => {
    service.hasAnswerer = () => true
    service.askUser = async (questions) => {
      const built = service.buildQuestionsOnly(REMOVE)
      const idx = built.meta[0].options.findIndex(o => o.code === 'delete')
      return { answers: [{ id: questions[0].id, selected: [questions[0].options[idx].label] }] }
    }
    for (let i = 0; i < 4; i++) await service.ask(REMOVE)
    assert.equal(store.decisions().length, 4)
    assert.equal(store.conventions().length, 0, 'delete must stay ask-every-time')
  })
})

test('ask: a failing answerer degrades to a reason, not a throw', async () => {
  await withService(async (service) => {
    service.hasAnswerer = () => true
    service.askUser = async () => { throw new Error('answerer exploded') }
    const out = await service.ask(REMOVE)
    assert.equal(out.ok, false)
    assert.equal(out.asked, false)
    assert.match(out.reason, /answerer exploded/)
    assert.equal(out.questions.length, 1)
  })
})

test('ask: NO_PROVIDER (seam present, nobody listening) degrades like no answerer at all', async () => {
  await withService(async (service, store) => {
    service.hasAnswerer = () => true
    service.askUser = async () => {
      const err = new Error('no provider answered the question')
      err.code = 'NO_PROVIDER'
      throw err
    }
    const out = await service.ask(REMOVE)
    // A headless run is not a failure: the questions are still the right ones
    // and the caller can render them itself.
    assert.equal(out.ok, true)
    assert.equal(out.asked, false)
    assert.match(out.reason, /no answerer attached/)
    assert.equal(out.questions.length, 1)
    assert.equal(store.decisions().length, 0, 'an unanswered question still records nothing')
  })
})

test('ask: a delegated child agent cannot ask a human, so the questions come back instead', async () => {
  await withService(async (service) => {
    service.hasAnswerer = () => true
    service.askUser = async () => {
      const err = new Error('human interaction is unavailable while the calling agent is owned by another live agent')
      err.code = 'DELEGATED_CALLER'
      throw err
    }
    const out = await service.ask(REMOVE)
    assert.equal(out.ok, true)
    assert.equal(out.asked, false)
    assert.match(out.reason, /delegated child/)
    assert.equal(out.questions.length, 1, 'the child still gets questions to carry up in its result')
  })
})

test('ask: the agent given by the caller reaches the answerer', async () => {
  await withService(async (service) => {
    const agent = { id: 'agent-1' }
    let seen = null
    service.hasAnswerer = () => true
    service.askUser = async (questions, options) => {
      seen = options
      return { answers: [{ id: questions[0].id, selected: [questions[0].options[0].label] }] }
    }
    const out = await service.ask(REMOVE, { agent })
    assert.equal(out.asked, true)
    // Without this the question falls through to the unscoped waterfall and
    // never shows up in the conversation that asked it.
    assert.equal(seen.agent, agent)
  })
})

test('ask: nothing affected means nothing to ask', async () => {
  await withService(async (service) => {
    const out = await service.ask([{ op: 'remove', id: 'agent:host/a' }])
    assert.equal(out.ok, true)
    assert.equal(out.questions.length, 0)
    assert.match(out.reason || '', /没有产生需要选的项目|预演/)
  })
})

test('ask: an empty change list is refused instead of guessing', async () => {
  await withService(async (service) => {
    const out = await service.ask([])
    assert.equal(out.ok, false)
    assert.match(out.reason, /ask needs changes/)
  })
})
