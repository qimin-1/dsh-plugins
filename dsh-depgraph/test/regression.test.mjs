/**
 * Regression tests for the 1.8.0 audit fixes. Each test pins a real defect that
 * was found by reading the code against the design docs and the official plugin
 * tutorial, so a future change cannot silently reintroduce it.
 *
 *   bug 1  a cycle put the start node in its own impact / rehearsal result
 *   bug 2  a delete-class choice recorded without an explicit flag could become
 *          a convention (the default wrote irreversible:false)
 *   bug 3  the gate looked conventions up under a generic key, so an established
 *          habit was never recognised at the gate
 *   bug 4  the port rule inspected a string shape that never occurs, so real
 *          double-claimed ports were never detected
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { impact } from '../lib/impact.js'
import { affectedIds, simulate } from '../lib/simulate.js'
import { auditGraph, gateChange } from '../lib/gate.js'
import { buildGraph } from '../lib/graph.js'
import { DecisionStore, rowIrreversible } from '../lib/decisions.js'
import { situationFor } from '../lib/questions.js'

/** Compact graph builder: nodes [id, type], edges [from, to, hard]. */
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

function tmpStore(runNeeded = 3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-regression-'))
  return { dir, store: new DecisionStore({ dataDir: dir, runNeeded }) }
}

function baseState(over = {}) {
  return {
    scannedAt: 1770000000000,
    host: { hostname: 'laptop', alias: 'laptopA', os: '', kernel: '', cpu: '', cores: 0, memGB: 0, diskPct: 0, uptime: '' },
    ports: [
      { port: 51829, proc: 'new-api', pid: 20, unit: 'new-api.service', container: '', addr: '*', uid: 1000 },
      { port: 3081, proc: 'node', pid: 21, unit: 'dsh-web.service', container: '', addr: '*', uid: 1000 },
    ],
    containers: [],
    services: [
      { id: 'svc:laptop/new-api.service', name: 'new-api.service', kind: 'systemd', state: 'running' },
      { id: 'svc:laptop/dsh-web.service', name: 'dsh-web.service', kind: 'systemd', state: 'running' },
    ],
    tunnels: [
      { id: 'tunnel:laptop/frpc#newapi', name: 'newapi', type: 'tcp', localIP: '127.0.0.1', localPort: 51829, remotePort: 18646, domains: ['api.example.com'], source: 'x' },
    ],
    agents: [{
      id: 'agent:laptop/zcode', name: 'zcode', kind: 'cli', host: 'host:laptop',
      configPath: '~/.zcode/cli/config.json', baseUrls: ['https://api.example.com/v1'], models: ['m'], keyRef: '',
    }],
    domains: [], certs: [], keyRefs: [], proxies: [], sshHosts: [], reachability: [], warnings: [],
    ...over,
  }
}

/* ------------------------- bug 1: cycle self-inclusion ------------------------- */

test('impact: a cycle never lists the start node in its own impact set', () => {
  const g = mk([['a', 'service'], ['b', 'service']], [['a', 'b', true], ['b', 'a', true]])
  const r = impact(g, 'a')
  assert.ok(!r.down.hard.some(n => n.id === 'a'), 'A does not depend on itself')
  assert.ok(!r.up.hard.some(n => n.id === 'a'), 'A is not its own upstream either')
  assert.deepEqual(r.down.hard.map(n => n.id).sort(), ['b'])
})

test('affectedIds: a cycle never makes the start node its own casualty', () => {
  const g = mk([['a', 'service'], ['b', 'service']], [['a', 'b', true], ['b', 'a', true]])
  const ids = affectedIds(g, 'a')
  assert.ok(!ids.has('a'))
  assert.ok(ids.has('b'))
})

test('simulate: removing a node in a cycle does not report it as newly affected', () => {
  const g = mk(
    [['a', 'service'], ['b', 'service'], ['c', 'agent']],
    [['a', 'b', true], ['b', 'a', true], ['c', 'a', true]],
  )
  const r = simulate(g, [{ op: 'remove', id: 'a' }])
  assert.ok(r.ok)
  assert.ok(!r.newlyAffected.some(n => n.id === 'a'), 'the removed node is not its own casualty')
  assert.ok(r.newlyAffected.some(n => n.id === 'b'), 'the real dependent is still reported')
})

/* ------------------------- bug 2: irreversible safety ------------------------- */

test('decide: a delete-class situation never becomes a convention without an explicit flag', () => {
  const { dir, store } = tmpStore()
  try {
    for (let i = 0; i < 4; i++) {
      store.record({ node: 'svc:x', situation: '删除实体时', choice: 'delete', source: 'agent' })
    }
    assert.equal(store.conventionMap()['svc:x|删除实体时'], undefined)
    assert.equal(store.summary().conventions.length, 0)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('decide: the recorded row leaves the flag off when the caller omits it', () => {
  const { dir, store } = tmpStore()
  try {
    const { row } = store.record({ node: 'svc:x', situation: '改指向时', choice: 'rebind', source: 'agent' })
    assert.ok(!('irreversible' in row), 'omitted flag is not written as false')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('rowIrreversible: a stale decide/page row with irreversible:false on a delete situation is still irreversible', () => {
  assert.equal(rowIrreversible({ node: 'x', situation: '删除上游', choice: 'd', source: 'agent', irreversible: false }), true)
  assert.equal(rowIrreversible({ node: 'x', situation: '删除上游', choice: 'd', source: 'page', irreversible: false }), true)
})

test('rowIrreversible: a gate-ask reversible option during a remove batch stays reversible', () => {
  assert.equal(rowIrreversible({ node: 'tunnel:t', situation: '删除实体时', choice: 'rebuild', source: 'gate-ask', irreversible: false }), false)
  assert.equal(rowIrreversible({ node: 'agent:a', situation: '删除实体时', choice: 'delete', source: 'gate-ask', irreversible: true }), true)
})

test('decide: a reversible situation still promotes after three identical answers', () => {
  const { dir, store } = tmpStore()
  try {
    for (let i = 0; i < 3; i++) {
      store.record({ node: 'svc:x', situation: '改指向时', choice: 'rebind', source: 'agent' })
    }
    assert.equal(store.conventionMap()['svc:x|改指向时'], 'rebind')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('decide: an explicit irreversible:true blocks promotion even on a reversible-named situation', () => {
  const { dir, store } = tmpStore()
  try {
    for (let i = 0; i < 3; i++) {
      store.record({ node: 'svc:x', situation: '改指向时', choice: 'wipe', source: 'agent', irreversible: true })
    }
    assert.equal(store.summary().conventions.length, 0)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

/* ------------------------- bug 3: gate convention key ------------------------- */

test('gateChange: an established convention on an affected node is recognised', () => {
  const g = mk(
    [['svc:a', 'service'], ['tunnel:t', 'tunnel'], ['agent:c', 'agent']],
    [['tunnel:t', 'svc:a', true], ['agent:c', 'tunnel:t', true]],
  )
  const { dir, store } = tmpStore()
  try {
    const situation = situationFor([{ op: 'remove', id: 'svc:a' }])
    assert.equal(situation, '删除实体时')
    for (let i = 0; i < 3; i++) {
      store.record({ node: 'tunnel:t', situation, choice: 'rebuild', source: 'gate-ask', irreversible: false })
    }
    const conv = store.conventionMap()
    assert.ok(conv[`tunnel:t|${situation}`], 'convention formed in the ledger')
    const result = gateChange(g, [{ op: 'remove', id: 'svc:a' }], { conventions: conv })
    assert.ok(result.newlyAffected.some(n => n.id === 'tunnel:t'))
    assert.ok(result.coveredByConvention.some(c => c.node === 'tunnel:t' && c.choice === 'rebuild'),
      'the gate recognises the habit instead of always reporting empty')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('gateChange: a convention under a different situation does not leak (§9.2 exact match)', () => {
  const g = mk(
    [['svc:a', 'service'], ['tunnel:t', 'tunnel']],
    [['tunnel:t', 'svc:a', true]],
  )
  const { dir, store } = tmpStore()
  try {
    for (let i = 0; i < 3; i++) {
      store.record({ node: 'tunnel:t', situation: '改指向时', choice: 'rebuild', source: 'gate-ask', irreversible: false })
    }
    const result = gateChange(g, [{ op: 'remove', id: 'svc:a' }], { conventions: store.conventionMap() })
    assert.ok(!result.coveredByConvention.some(c => c.node === 'tunnel:t'),
      'a repoint habit must not cover a remove change')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

/* ------------------------- bug 4: port conflict ------------------------- */

test('auditGraph: two services claiming the same host+port is a port-conflict', () => {
  const graph = buildGraph(baseState())
  graph.nodes.push({ id: 'svc:laptop/alpha', type: 'service', name: 'alpha', host: 'host:laptop', attrs: { ports: [8080] }, degree: 0, stableKey: 'svc:laptop/alpha' })
  graph.nodes.push({ id: 'svc:laptop/beta', type: 'service', name: 'beta', host: 'host:laptop', attrs: { ports: [8080] }, degree: 0, stableKey: 'svc:laptop/beta' })
  const audit = auditGraph(graph)
  const hit = audit.findings.find(f => f.rule === 'port-conflict')
  assert.ok(hit, 'numeric ports are now actually inspected')
  assert.ok(hit.message.includes('8080'))
  assert.ok(hit.message.includes('alpha') && hit.message.includes('beta'))
})

test('auditGraph: different ports on one host do not conflict', () => {
  const graph = buildGraph(baseState())
  graph.nodes.push({ id: 'svc:laptop/alpha', type: 'service', name: 'alpha', host: 'host:laptop', attrs: { ports: [8080] }, degree: 0, stableKey: 'svc:laptop/alpha' })
  graph.nodes.push({ id: 'svc:laptop/beta', type: 'service', name: 'beta', host: 'host:laptop', attrs: { ports: [9090] }, degree: 0, stableKey: 'svc:laptop/beta' })
  assert.ok(!auditGraph(graph).findings.some(f => f.rule === 'port-conflict'))
})

test('auditGraph: the same port on different hosts does not conflict', () => {
  const graph = buildGraph(baseState())
  graph.nodes.push({ id: 'svc:laptop/alpha', type: 'service', name: 'alpha', host: 'host:laptop', attrs: { ports: [8080] }, degree: 0, stableKey: 'svc:laptop/alpha' })
  graph.nodes.push({ id: 'svc:other/beta', type: 'service', name: 'beta', host: 'host:other', attrs: { ports: [8080] }, degree: 0, stableKey: 'svc:other/beta' })
  assert.ok(!auditGraph(graph).findings.some(f => f.rule === 'port-conflict'))
})

test('auditGraph: a normal fleet with distinct ports produces no port finding', () => {
  const graph = buildGraph(baseState())
  assert.ok(!auditGraph(graph).findings.some(f => f.rule === 'port-conflict' || f.rule === 'port-unbacked'))
})