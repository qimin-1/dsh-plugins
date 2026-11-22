import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  applyHint, buildOrderItems, orderHint, buildCustomItem, customHint,
  hintKey, rankableOptions, isPinned, HintsStore,
} from '../lib/hints.js'
import { buildQuestions } from '../lib/questions.js'

/* Options exactly as questions.js builds them for an agent. */
function agentOptions() {
  return [
    { code: 'rebind:endpoint:http://127.0.0.1:3999/v1', label: '改绑到 3999', description: '换到 3999', irreversible: false },
    { code: 'rebind:endpoint:http://127.0.0.1:3131/mcp', label: '改绑到 3131', description: '换到 3131', irreversible: false },
    { code: 'disable', label: '停用该智能体', description: '停掉', irreversible: false },
    { code: 'delete', label: '连带删除该智能体', description: '删掉', irreversible: true },
    { code: 'keep', label: '先不动，记录风险', description: '不动', irreversible: false },
  ]
}

const CODES = agentOptions().map(o => o.code)

test('isPinned: delete and keep are design decisions, not preferences', () => {
  assert.equal(isPinned('delete'), true)
  assert.equal(isPinned('keep'), true)
  assert.equal(isPinned('disable'), false)
  assert.equal(rankableOptions(agentOptions()).map(o => o.code).includes('delete'), false)
})

test('applyHint: a hint may reorder candidates but can never move keep or delete', () => {
  const opts = agentOptions()
  // A hint that names delete first is honoured only for the rankable middle.
  const out = applyHint(opts, { order: ['delete', 'disable', ...CODES], confidence: 0.9 })
  const codes = out.options.map(o => o.code)
  assert.equal(codes[codes.length - 1], 'keep', 'keep must stay last')
  assert.equal(codes[codes.length - 2], 'delete', 'delete must stay second-to-last')
  assert.equal(codes[0], 'rebind:endpoint:http://127.0.0.1:3999/v1', 'a "give up" option is never promoted')
  assert.equal(codes[2], 'disable', 'disable keeps its place after the targets')
})

test('applyHint: give-up codes are not rankable even when a hint names them', () => {
  // Measured on the real machine: a wider candidate set made the model pick
  // "disable" as the closest replacement for a dead upstream.
  const out = applyHint(agentOptions(), { order: ['disable'], confidence: 0.95 })
  assert.equal(out.options[0].code, 'rebind:endpoint:http://127.0.0.1:3999/v1')
  assert.equal(out.applied.length, 0, 'an unusable order is not reported as applied')
  assert.equal(rankableOptions(agentOptions()).length, 2, 'only the two targets are rankable')
})

test('applyHint: an unknown code in the order is ignored, not appended', () => {
  const out = applyHint(agentOptions(), { order: ['invented'], confidence: 0.9 })
  assert.deepEqual(out.options.map(o => o.code), CODES, 'an invented code must change nothing')
  assert.equal(out.options.length, CODES.length)
})

test('applyHint: reversibility can only be raised, never lowered, and never on a pinned code', () => {
  const raised = applyHint(agentOptions(), { irreversible: ['disable'], confidence: 0.9 })
  assert.equal(raised.options.find(o => o.code === 'disable').irreversible, true)

  const lowered = applyHint(agentOptions(), { reversible: ['delete'] })
  assert.equal(lowered.options.find(o => o.code === 'delete').irreversible, true, 'delete stays irreversible')

  const pinned = applyHint(agentOptions(), { irreversible: ['keep', 'delete'] })
  assert.equal(pinned.options.find(o => o.code === 'keep').irreversible, false, 'keep is never irreversible')
})

test('applyHint: an empty or missing hint leaves the graph order alone', () => {
  assert.deepEqual(applyHint(agentOptions(), null).options.map(o => o.code), CODES)
  assert.deepEqual(applyHint(agentOptions(), {}).options.map(o => o.code), CODES)
  assert.equal(applyHint(agentOptions(), null).note, '')
})

test('hintKey: a changed option set yields a different key, so old hints go stale', () => {
  const a = hintKey('agent:x', '删除实体时', ['disable', 'keep'])
  const b = hintKey('agent:x', '删除实体时', ['disable', 'keep', 'rebind:y'])
  assert.notEqual(a, b, 'gaining an endpoint must invalidate the cached order')
  assert.equal(hintKey('agent:x', '删除实体时', ['keep', 'disable']), a, 'code order must not matter')
})

test('buildOrderItems: needs at least two candidates to rank', () => {
  const meta = { nodeId: 'agent:x', name: 'codex', type: 'agent', situation: '删除实体时', options: agentOptions() }
  const item = buildOrderItems(meta, ['http://127.0.0.1:3131/mcp'])
  assert.ok(item)
  assert.equal(item._candidates.length, 2, 'only the two substitute targets are rankable')
  assert.match(item.text, /3999/)
  assert.match(item.text, /131/)

  const single = buildOrderItems({ ...meta, options: agentOptions().slice(0, 1).concat(agentOptions().slice(2)) })
  assert.equal(single, null, 'one candidate is not a ranking problem')
})

test('orderHint: below the accept threshold there is no hint at all', () => {
  const meta = { nodeId: 'agent:x', name: 'codex', type: 'agent', situation: '删除实体时', options: agentOptions() }
  const item = buildOrderItems(meta)
  const weak = orderHint(item, { choice: 'c0', confidence: 0.3 }, 0.5)
  assert.equal(weak, null)
  const strong = orderHint(item, { choice: 'c1', confidence: 0.8 }, 0.5)
  assert.ok(strong)
  assert.equal(strong.order[0], 'rebind:endpoint:http://127.0.0.1:3131/mcp')
})

test('orderHint: an out-of-range choice is refused rather than guessed', () => {
  const meta = { nodeId: 'agent:x', name: 'codex', type: 'agent', situation: '删除实体时', options: agentOptions() }
  const item = buildOrderItems(meta)
  assert.equal(orderHint(item, { choice: 'c9', confidence: 0.9 }, 0.5), null)
  assert.equal(orderHint(item, { choice: '', confidence: 0.9 }, 0.5), null)
})

test('customHint: free text is mapped to a code but stays an interpretation', () => {
  const meta = { nodeId: 'agent:x', name: 'codex', type: 'agent', situation: '删除实体时', options: agentOptions() }
  const item = buildCustomItem({ text: '先观察三天' }, meta)
  assert.ok(item)
  const hint = customHint(item, { choice: 'k4', confidence: 0.8 }, 0.5)
  assert.equal(hint.code, 'keep')
  assert.equal(hint.label, '先不动，记录风险')
  // and it is stored under the question key, not the option-set key
  assert.equal(item._text, '先观察三天')
})

function withStore(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-hints-'))
  return (async () => {
    try {
      return await fn(new HintsStore({ dataDir: dir, maxAgeMs: 60_000 }), dir)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })()
}

const META = {
  nodeId: 'agent:x', name: 'codex', type: 'agent', situation: '删除实体时', options: agentOptions(),
}

test('refresh: a confident answer is cached and readable afterwards', async () => {
  await withStore(async store => {
    const out = await store.refresh({
      metas: [META],
      classify: async items => ({
        ok: true, model: 'stub',
        results: items.map(i => ({ id: i.id, choice: 'c1', confidence: 0.77 })),
      }),
      acceptConfidence: 0.5,
    })
    assert.equal(out.ok, true)
    assert.equal(out.added, 1)
    const key = hintKey(META.nodeId, META.situation, CODES)
    const hint = store.get(key)
    assert.ok(hint, 'the hint must be readable under its key')
    assert.equal(hint.confidence, 0.77)
    assert.equal(store.count(), 1)
  })
})

test('refresh: a model that answers nothing writes nothing', async () => {
  await withStore(async store => {
    const out = await store.refresh({
      metas: [META],
      classify: async items => ({ ok: true, model: 'stub', results: items.map(i => ({ id: i.id, choice: 'c0', confidence: 0.2 })) }),
      acceptConfidence: 0.5,
    })
    assert.equal(out.added, 0)
    assert.equal(store.count(), 0, 'a low-confidence answer must not become a cached ordering')
  })
})

test('refresh: a contradicting answer at ~0.5 does not flip a cached order', async () => {
  await withStore(async store => {
    const key = hintKey(META.nodeId, META.situation, CODES)
    // An incumbent that says "candidate 1 leads".
    store.write({ version: 1, hints: { [key]: { order: ['rebind:endpoint:http://127.0.0.1:3131/mcp'], confidence: 0.9, at: Date.now() } } })
    // Now the model contradicts itself at exactly the confidence where it really
    // does flip from call to call on this machine.
    const out = await store.refresh({
      metas: [META],
      classify: async items => ({ ok: true, results: items.map(i => ({ id: i.id, choice: 'c0', confidence: 0.5 })) }),
      acceptConfidence: 0.5,
      stableConfidence: 0.75,
    })
    assert.equal(out.added, 0, 'an unstable contradiction is not a judgement')
    assert.equal(out.unstable, 1)
    assert.equal(store.get(key).order[0], 'rebind:endpoint:http://127.0.0.1:3131/mcp', 'the incumbent survives')
  })
})

test('refresh: a confident contradiction does replace the cached order', async () => {
  await withStore(async store => {
    const key = hintKey(META.nodeId, META.situation, CODES)
    store.write({ version: 1, hints: { [key]: { order: ['rebind:endpoint:http://127.0.0.1:3131/mcp'], confidence: 0.6, at: Date.now() } } })
    const out = await store.refresh({
      metas: [META],
      classify: async items => ({ ok: true, results: items.map(i => ({ id: i.id, choice: 'c0', confidence: 0.92 })) }),
      acceptConfidence: 0.5,
      stableConfidence: 0.75,
    })
    assert.equal(out.added, 1)
    assert.equal(store.get(key).order[0], 'rebind:endpoint:http://127.0.0.1:3999/v1')
    assert.equal(store.get(key).replaced, true, 'a replacement is recorded as such')
  })
})

test('refresh: a failing classifier degrades instead of throwing', async () => {
  await withStore(async store => {
    const out = await store.refresh({ metas: [META], classify: async () => { throw new Error('model down') } })
    assert.equal(out.ok, false)
    assert.match(out.reason, /model down/)
    assert.equal(store.count(), 0)
  })
})

test('refresh: nothing ambiguous means no classifier call at all', async () => {
  await withStore(async store => {
    let called = false
    const out = await store.refresh({
      metas: [{ ...META, options: agentOptions().filter(o => isPinned(o.code)) }],
      classify: async () => { called = true; return { ok: true, results: [] } },
    })
    assert.equal(called, false, 'a question with nothing to rank must not spawn a model')
    assert.equal(out.added, 0)
  })
})

test('all(): a hint past its max age is ignored and pruned', async () => {
  await withStore(async store => {
    const key = hintKey(META.nodeId, META.situation, CODES)
    store.write({ version: 1, hints: { [key]: { order: ['disable'], confidence: 0.9, at: Date.now() - 120_000 } } })
    assert.deepEqual(store.all(), {}, 'a stale hint must not be used')
    store.merge({})
    assert.equal(store.get(key), null)
  })
})

function threeEndpointGraph() {
  return {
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
const GATE_AGENT = { ok: true, verdict: 'block', risk: 'red', newlyAffected: [{ id: 'agent:x', name: 'codex', type: 'agent', hard: true }] }
const REMOVE_A = [{ op: 'remove', id: 'endpoint:a' }]

test('buildQuestions: a cached hint reorders the options and says so', () => {
  const graph = threeEndpointGraph()
  const plain = buildQuestions(graph, REMOVE_A, GATE_AGENT)
  assert.equal(plain.meta[0].options[0].code, 'rebind:endpoint:b', 'without a hint the graph order stands')
  assert.equal(plain.hinted, 0)

  const codes = plain.meta[0].options.map(o => o.code)
  const hints = { [hintKey('agent:x', '删除实体时', codes)]: { order: ['rebind:endpoint:c', 'rebind:endpoint:b'], confidence: 0.81, at: Date.now() } }
  const withHint = buildQuestions(graph, REMOVE_A, GATE_AGENT, {}, hints)
  assert.equal(withHint.hinted, 1)
  assert.equal(withHint.meta[0].options[0].code, 'rebind:endpoint:c', 'the hinted candidate leads')
  assert.equal(withHint.meta[0].options[withHint.meta[0].options.length - 1].code, 'keep', 'keep still last')
  assert.match(withHint.questions[0].detail, /只是排序，不是建议/)
})

test('buildQuestions: a user precedent still outranks a model hint', () => {
  const graph = threeEndpointGraph()
  const base = buildQuestions(graph, REMOVE_A, GATE_AGENT)
  const codes = base.meta[0].options.map(o => o.code)
  // The model prefers c; the user has always chosen b.
  const hints = { [hintKey('agent:x', '删除实体时', codes)]: { order: ['rebind:endpoint:c'], confidence: 0.9, at: Date.now() } }
  const out = buildQuestions(graph, REMOVE_A, GATE_AGENT, { 'agent:x|删除实体时': 'rebind:endpoint:b' }, hints)
  assert.equal(out.meta[0].options[0].code, 'rebind:endpoint:b', 'a habit outranks a guess')
  assert.match(out.questions[0].options[0].label, /你上次的选择/)
})
