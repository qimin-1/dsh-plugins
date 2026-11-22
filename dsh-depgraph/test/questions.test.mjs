import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildQuestions, answersToDecisions, situationFor, DEFAULT_QUESTION_LIMIT,
} from '../lib/questions.js'
import { rowIrreversible } from '../lib/decisions.js'

/* A miniature graph: one relay endpoint that two agents bind to, a second
 * endpoint one of them also binds to, and an unrelated service. */
function fixture() {
  return {
    nodes: [
      { id: 'endpoint:http://127.0.0.1:3131/mcp', type: 'endpoint', name: 'http://127.0.0.1:3131/mcp' },
      { id: 'endpoint:http://127.0.0.1:3999/v1', type: 'endpoint', name: 'http://127.0.0.1:3999/v1' },
      { id: 'agent:host/a', type: 'agent', name: 'codex' },
      { id: 'agent:host/b', type: 'agent', name: 'opencode' },
      { id: 'svc:host/nginx', type: 'service', name: 'nginx' },
    ],
    edges: [
      { key: 'a1', from: 'agent:host/a', to: 'endpoint:http://127.0.0.1:3131/mcp', type: 'binds', hard: true },
      { key: 'a2', from: 'agent:host/a', to: 'endpoint:http://127.0.0.1:3999/v1', type: 'binds', hard: true },
      { key: 'b1', from: 'agent:host/b', to: 'endpoint:http://127.0.0.1:3131/mcp', type: 'binds', hard: true },
    ],
    stats: {},
  }
}

/** A gate result shaped like gateChange's, with the given nodes affected. */
function gateWith(affected) {
  return { ok: true, verdict: 'block', risk: 'red', summary: '预演 1 项改动', newlyAffected: affected }
}

const AGENT_A = { id: 'agent:host/a', name: 'codex', type: 'agent', hard: true, action: '改这个 agent 的配置（base_url / 绑定）' }
const AGENT_B = { id: 'agent:host/b', name: 'opencode', type: 'agent', hard: true, action: '改这个 agent 的配置（base_url / 绑定）' }

test('situationFor: the change type, not the node, decides the situation', () => {
  assert.equal(situationFor([{ op: 'remove', id: 'x' }]), '删除实体时')
  assert.equal(situationFor([{ op: 'repoint', id: 'x', to: 'y' }]), '改指向时')
  assert.equal(situationFor([]), '变更时')
  assert.equal(situationFor([{ op: 'remove', id: 'x' }, { op: 'remove', id: 'y' }]), '删除实体时')
})

test('buildQuestions: one question per affected node, with real alternatives', () => {
  const graph = fixture()
  const built = buildQuestions(graph, [{ op: 'remove', id: 'endpoint:http://127.0.0.1:3131/mcp' }], gateWith([AGENT_A]))
  assert.equal(built.questions.length, 1)
  const q = built.questions[0]
  assert.equal(q.id, 'depgraph:agent:host/a:删除实体时')
  assert.match(q.question, /codex/)
  const labels = q.options.map(o => o.label)
  // the surviving endpoint the agent already binds is offered as a rebind target
  assert.ok(labels.some(l => l.includes('3999')), `expected a rebind option, got ${labels.join(' | ')}`)
  // the removed endpoint must not be offered as its own replacement
  assert.ok(!labels.some(l => l.includes('3131')), 'the removed endpoint must not be offered')
  assert.equal(labels[labels.length - 1], '先不动，记录风险', 'do-nothing is always last')
})

test('buildQuestions: a delete option is the only irreversible one', () => {
  const graph = fixture()
  const built = buildQuestions(graph, [{ op: 'remove', id: 'endpoint:http://127.0.0.1:3131/mcp' }], gateWith([AGENT_A]))
  const opts = built.meta[0].options
  const del = opts.find(o => o.code === 'delete')
  assert.ok(del, 'an agent always gets a delete option')
  assert.equal(del.irreversible, true)
  for (const o of opts.filter(o => o.code !== 'delete')) {
    assert.equal(o.irreversible, false, `${o.code} must be reversible`)
  }
})

test('buildQuestions: a prior choice is moved first and labelled as such', () => {
  const graph = fixture()
  const precedents = { 'agent:host/a|删除实体时': 'disable' }
  const built = buildQuestions(graph, [{ op: 'remove', id: 'endpoint:http://127.0.0.1:3131/mcp' }], gateWith([AGENT_A]), precedents)
  assert.equal(built.meta[0].options[0].code, 'disable')
  assert.match(built.questions[0].options[0].label, /你上次的选择/)
  assert.match(built.questions[0].detail, /同类选择/)
})

test('buildQuestions: nothing affected means no questions, and that is fine', () => {
  const built = buildQuestions(fixture(), [{ op: 'remove', id: 'nothing' }], gateWith([]))
  assert.equal(built.questions.length, 0)
  assert.equal(built.skipped, 0)
})

test('buildQuestions: the node cap is honoured and reported', () => {
  const many = Array.from({ length: DEFAULT_QUESTION_LIMIT + 3 }, (_, i) => ({
    id: `agent:host/x${i}`, name: `agent${i}`, type: 'agent', hard: true, action: '改配置',
  }))
  const built = buildQuestions(fixture(), [{ op: 'remove', id: 'e' }], gateWith(many))
  assert.equal(built.questions.length, DEFAULT_QUESTION_LIMIT)
  assert.equal(built.skipped, 3)
})

test('buildQuestions: a missing endpoint still yields the fallback options', () => {
  // no binds edges at all: no rebind target can be offered, but the question
  // must still exist with disable / delete / keep
  const graph = { nodes: fixture().nodes, edges: [], stats: {} }
  const built = buildQuestions(graph, [{ op: 'remove', id: 'x' }], gateWith([AGENT_A]))
  const codes = built.meta[0].options.map(o => o.code)
  assert.deepEqual(codes, ['disable', 'delete', 'keep'])
})

test('answersToDecisions: selects map back to codes, custom text is kept verbatim', () => {
  const graph = fixture()
  const built = buildQuestions(graph, [{ op: 'remove', id: 'endpoint:http://127.0.0.1:3131/mcp' }], gateWith([AGENT_A]))
  const qid = built.questions[0].id
  const label = built.questions[0].options[0].label
  const rows = answersToDecisions(built.meta, { answers: [{ id: qid, selected: [label] }] })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].node, 'agent:host/a')
  assert.equal(rows[0].situation, '删除实体时')
  assert.equal(rows[0].choice, built.meta[0].options[0].code)
})

test('answersToDecisions: a custom answer is stored as custom and never becomes a habit', () => {
  const graph = fixture()
  const built = buildQuestions(graph, [{ op: 'remove', id: 'e' }], gateWith([AGENT_A]))
  const qid = built.questions[0].id
  const rows = answersToDecisions(built.meta, { answers: [{ id: qid, selected: [], custom: '先观察三天' }] })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].choice, 'custom:先观察三天')
  assert.equal(rowIrreversible(rows[0]), true, 'a free-text answer is never trusted as a habit')
})

test('answersToDecisions: an unanswered question records nothing', () => {
  const graph = fixture()
  const built = buildQuestions(graph, [{ op: 'remove', id: 'e' }], gateWith([AGENT_A, AGENT_B]))
  const rows = answersToDecisions(built.meta, { answers: [] })
  assert.deepEqual(rows, [])
})

test('answersToDecisions: multi-select records one row per selected option', () => {
  const graph = fixture()
  const built = buildQuestions(graph, [{ op: 'remove', id: 'e' }], gateWith([AGENT_A]))
  const qid = built.questions[0].id
  const picked = built.questions[0].options.slice(0, 2).map(o => o.label)
  const rows = answersToDecisions(built.meta, { answers: [{ id: qid, selected: picked }] })
  assert.equal(rows.length, 2)
  assert.notEqual(rows[0].choice, rows[1].choice)
})
