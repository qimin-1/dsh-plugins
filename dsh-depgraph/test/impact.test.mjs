import test from 'node:test'
import assert from 'node:assert/strict'
import { impact, diff, formatImpact, actionFor } from '../lib/impact.js'

/** Compact graph builder: nodes are [id, type], edges are [from, to, hard]. */
function mk(nodes, edges) {
  return {
    nodes: nodes.map(([id, type]) => ({
      id, type, name: id.split('/').pop().split(':').pop(), attrs: {}, degree: 0,
      stableKey: id, source: 'scan',
    })),
    edges: edges.map(([from, to, hard]) => ({
      key: `${from}|depends_on|${to}`, from, to, type: 'depends_on', hard: !!hard, evidence: '',
    })),
  }
}

const names = list => list.map(n => n.id).sort()

test('down = what depends on it; up = what it depends on', () => {
  // agent -> svc -> host
  const g = mk(
    [['agent:a', 'agent'], ['svc:x', 'service'], ['host:h', 'host']],
    [['agent:a', 'svc:x', true], ['svc:x', 'host:h', true]],
  )
  const r = impact(g, 'svc:x')
  assert.deepEqual(names(r.down.hard), ['agent:a'], 'the agent points at the service, so it breaks')
  assert.deepEqual(names(r.up.hard), ['host:h'])
})

test('a path is hard only if every hop is hard', () => {
  // note:n -> tunnel:t (guessed) -> svc:x (hard)
  const g = mk(
    [['note:n', 'note'], ['tunnel:t', 'tunnel'], ['svc:x', 'service']],
    [['tunnel:t', 'svc:x', true], ['note:n', 'tunnel:t', false]],
  )
  const r = impact(g, 'svc:x')
  assert.deepEqual(names(r.down.hard), ['tunnel:t'])
  assert.deepEqual(names(r.down.guessed), ['note:n'])
})

test('a hard path replaces a guessed one for the same node', () => {
  // x reached from svc by: guessed direct (endpoint:e) and hard through tunnel:t
  const g = mk(
    [['svc:x', 'service'], ['tunnel:t', 'tunnel'], ['endpoint:e', 'endpoint']],
    [['tunnel:t', 'svc:x', true], ['endpoint:e', 'tunnel:t', true], ['endpoint:e', 'svc:x', false]],
  )
  const r = impact(g, 'svc:x')
  assert.deepEqual(names(r.down.hard), ['endpoint:e', 'tunnel:t'])
  assert.deepEqual(names(r.down.guessed), [])
})

test('risk is red when an agent or endpoint is downstream, yellow for a tunnel alone', () => {
  const red = impact(mk(
    [['svc:x', 'service'], ['agent:a', 'agent']],
    [['agent:a', 'svc:x', true]],
  ), 'svc:x')
  assert.equal(red.risk, 'red')
  assert.ok(red.summary.includes('确定影响 1 项'))

  const yellow = impact(mk(
    [['svc:x', 'service'], ['tunnel:t', 'tunnel']],
    [['tunnel:t', 'svc:x', true]],
  ), 'svc:x')
  assert.equal(yellow.risk, 'yellow')

  const green = impact(mk(
    [['svc:x', 'service'], ['endpoint:e', 'endpoint']],
    [['endpoint:e', 'svc:x', false]],
  ), 'svc:x')
  assert.equal(green.risk, 'green', 'only a guessed relation is a hint, not a break')
})

test('an isolated node has no impact and risk none', () => {
  const r = impact(mk([['note:n', 'note']], []), 'note:n')
  assert.equal(r.risk, 'none')
  assert.deepEqual(r.down.hard, [])
  assert.deepEqual(r.up.hard, [])
})

test('unknown ids fail loudly instead of inventing a result', () => {
  const r = impact(mk([['note:n', 'note']], []), 'nope')
  assert.equal(r.ok, false)
  assert.ok(r.error.includes('nope'))
})

test('depth limits the walk', () => {
  // a -> b -> c -> d, so d is the deepest leaf; walking "down" from d climbs the chain
  const g = mk(
    [['a', 'note'], ['b', 'note'], ['c', 'note'], ['d', 'note']],
    [['a', 'b', true], ['b', 'c', true], ['c', 'd', true]],
  )
  const deep = impact(g, 'd', { depth: 3 })
  assert.deepEqual(names(deep.down.hard), ['a', 'b', 'c'])
  const shallow = impact(g, 'd', { depth: 1 })
  assert.deepEqual(names(shallow.down.hard), ['c'])
})

test('every node type carries an actionable instruction', () => {
  for (const t of ['agent', 'endpoint', 'domain', 'tunnel', 'service', 'host', 'cert', 'keyref']) {
    assert.ok(actionFor(t).length > 4, `${t} needs an action`)
  }
  assert.ok(actionFor('whatever').includes('自行判断'))
})

test('formatImpact separates facts from guesses in the text', () => {
  const g = mk(
    [['svc:x', 'service'], ['agent:a', 'agent'], ['note:n', 'note']],
    [['agent:a', 'svc:x', true], ['note:n', 'svc:x', false]],
  )
  const text = formatImpact(impact(g, 'svc:x'))
  assert.ok(text.includes('确定会受影响'))
  assert.ok(text.includes('可能受影响'))
  assert.ok(text.includes('改这个 agent 的配置'))
})

/* ---------------------------------- diff ---------------------------------- */

function node(id, attrs) {
  return { id, type: 'service', name: id, stableKey: id, attrs }
}

test('diff ignores volatile attributes so a rescan does not cry wolf', () => {
  const before = { nodes: [node('svc:x', { pid: 1, uptime: 10, port: 3081, state: 'running' })], edges: [] }
  const after = { nodes: [node('svc:x', { pid: 999, uptime: 5000, port: 3081, state: 'running' })], edges: [] }
  const d = diff(before, after)
  assert.equal(d.total, 0)
  assert.deepEqual(d.changed, [])
})

test('diff reports real changes with the attribute names', () => {
  const before = { nodes: [node('svc:x', { port: 3081 })], edges: [] }
  const after = { nodes: [node('svc:x', { port: 9000 })], edges: [] }
  const d = diff(before, after)
  assert.equal(d.total, 1)
  assert.equal(d.changed[0].changes[0].key, 'port')
  assert.equal(d.changed[0].changes[0].before, 3081)
  assert.equal(d.changed[0].changes[0].after, 9000)
})

test('diff reports added, removed and edge changes', () => {
  const before = {
    nodes: [node('svc:a', {}), node('svc:b', {})],
    edges: [{ key: 'svc:a|depends_on|svc:b' }],
  }
  const after = {
    nodes: [node('svc:a', {}), node('svc:c', {})],
    edges: [{ key: 'svc:a|depends_on|svc:c' }],
  }
  const d = diff(before, after)
  assert.deepEqual(d.added.map(n => n.id), ['svc:c'])
  assert.deepEqual(d.removed.map(n => n.id), ['svc:b'])
  assert.equal(d.edgesAdded.length, 1)
  assert.equal(d.edgesRemoved.length, 1)
})

test('diff of the very first scan is flagged as first', () => {
  const d = diff(null, { nodes: [], edges: [] })
  assert.equal(d.first, true)
  assert.equal(d.total, undefined)
})
