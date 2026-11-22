/**
 * Tests for the 1.9.0 design-doc optimizations. Each group pins a feature
 * extracted from the two design docs (v1 §scan/§impact/§9.4, v2 result-based
 * promotion, §3D overview) so the behaviour cannot silently regress.
 *
 *   S1  pre-publish validation: a secret-looking value never reaches disk
 *   M1  choice-memory outcome feedback + result-based demotion of conventions
 *   I2  graph freshness guard: a verdict on an old snapshot says so
 *   I1  rehearsal per-step verify/rollback guidance + deterministic handling order
 *   M2  the §9.4 report marks whether the rollback was actually verified
 *   F3  overview projection: collapse the full graph to one node per host
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { validateGraph, redactGraph, looksLikeCredential } from '../lib/validate.js'
import { buildOverview } from '../lib/overview.js'
import { freshness, gateChange, renderReport } from '../lib/gate.js'
import { simulate, guidanceFor, handlingOrder, formatPlan } from '../lib/simulate.js'
import {
  DecisionStore, conventions, suspendedConventions, conventionHealth,
} from '../lib/decisions.js'
import { buildStatusBlock } from '../lib/prompt.js'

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

/** Graph builder with a host attribute: nodes [id, type, host]. */
function mkHost(nodes, edges) {
  const g = mk(nodes.map(([id, type]) => [id, type]), edges)
  nodes.forEach(([id, , host], i) => { g.nodes[i].host = host || ''; g.nodes[i].attrs = { ...(host ? { status: 'remote' } : {}) } })
  return g
}

function tmpStore(runNeeded = 3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-v190-'))
  return { dir, store: new DecisionStore({ dataDir: dir, runNeeded }) }
}

// A clearly-fake test fixture, not a usable credential: it only needs to trip
// looksSecret's key-shaped-prefix rule so the validator's path is exercised.
const FAKE_KEY = 'sk-TESTKEY-not-a-real-credential-0000000000000000'

/* ----------------------------- S1: validation ----------------------------- */

test('validateGraph: a clean graph passes with no issues', () => {
  const g = mk([['a', 'service'], ['b', 'service']], [['a', 'b', true]])
  const v = validateGraph(g)
  assert.equal(v.ok, true)
  assert.equal(v.issues.length, 0)
  assert.equal(v.secretHits.length, 0)
})

test('validateGraph: a secret-looking attribute value is a block, never published', () => {
  const g = mk([['a', 'service']], [])
  g.nodes[0].attrs.apiKey = FAKE_KEY
  const v = validateGraph(g)
  assert.equal(v.ok, false)
  assert.ok(v.secretHits.length >= 1)
  assert.equal(v.secretHits[0].level, 'block')
  assert.equal(v.secretHits[0].nodeId, 'a')
})

test('redactGraph masks the secret so a re-validate passes (defence in depth)', () => {
  const g = mk([['a', 'service']], [])
  g.nodes[0].attrs.apiKey = FAKE_KEY
  assert.equal(validateGraph(g).ok, false)
  const safe = redactGraph(g)
  assert.equal(validateGraph(safe).ok, true)
  assert.ok(!String(safe.nodes[0].attrs.apiKey).includes('TESTKEY'))
  // the original is untouched (redact is a clone)
  assert.equal(g.nodes[0].attrs.apiKey, FAKE_KEY)
})

test('validateGraph: a secret in edge evidence is also caught', () => {
  const g = mk([['a', 'service'], ['b', 'service']], [['a', 'b', true]])
  g.edges[0].evidence = FAKE_KEY
  const v = validateGraph(g)
  assert.equal(v.ok, false)
  assert.ok(v.secretHits.some(h => h.message.includes('evidence')))
})

test('validateGraph: dangling edge and duplicate id are warn, not block', () => {
  const g = mk([['a', 'service'], ['a', 'service']], [['a', 'ghost', true]])
  const v = validateGraph(g)
  assert.equal(v.ok, true, 'structural problems do not stop a publish')
  assert.ok(v.issues.some(i => i.rule === 'dangling-edge' && i.level === 'warn'))
  assert.ok(v.issues.some(i => i.rule === 'duplicate-id' && i.level === 'warn'))
})

// Regression: the first 1.9.0 cut reused collect.js's broad looksSecret, whose
// key-charset includes '.' and '/'. On the real fleet that masked 52 legitimate
// names (long domains, service names, config paths) and flooded the audit with
// false blocks. The credential predicate must tell a token from an identifier.
const HEX_TOKEN = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0'

test('looksLikeCredential: domains, service names and paths are NOT credentials', () => {
  assert.equal(looksLikeCredential('hermes-agent.nousresearch.com'), false, 'long domain has dots')
  assert.equal(looksLikeCredential('snap.mesa-2404.component-monitor'), false, 'service name has dots')
  assert.equal(looksLikeCredential('/etc/nginx/sites-available/api.conf'), false, 'path has slashes')
  assert.equal(looksLikeCredential('api.example.com'), false)
  assert.equal(looksLikeCredential('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef'), false, 'no digits → a word, not a token')
})

test('looksLikeCredential: real token shapes ARE caught', () => {
  assert.equal(looksLikeCredential(FAKE_KEY), true, 'key prefix')
  assert.equal(looksLikeCredential(HEX_TOKEN), true, '40-char hex token')
  assert.equal(looksLikeCredential('ck-' + 'x'.repeat(40)), true, 'ck- prefix')
  assert.equal(looksLikeCredential('Bearer ' + HEX_TOKEN), true, 'bearer prefix')
})

test('validateGraph: a real fleet of domains/services/paths passes clean (no false blocks)', () => {
  const g = mk([
    ['domain:hermes-agent.nousresearch.com', 'domain'],
    ['svc:snap.mesa-2404.component-monitor', 'service'],
  ], [])
  g.nodes[0].name = 'hermes-agent.nousresearch.com'
  g.nodes[0].attrs = { source: '/etc/nginx/sites-available/hermes.conf', listens: ['443'] }
  g.nodes[1].name = 'snap.mesa-2404.component-monitor'
  const v = validateGraph(g)
  assert.equal(v.ok, true, 'legitimate identifiers must not be masked')
  assert.equal(v.secretHits.length, 0)
  const safe = redactGraph(g)
  assert.equal(safe.nodes[0].name, 'hermes-agent.nousresearch.com', 'domain name intact')
  assert.equal(safe.nodes[0].attrs.source, '/etc/nginx/sites-available/hermes.conf', 'source path intact')
})

test('validateGraph: an opaque token in an attribute is still blocked and masked', () => {
  const g = mk([['svc:x', 'service']], [])
  g.nodes[0].attrs.apiKey = HEX_TOKEN
  const v = validateGraph(g)
  assert.equal(v.ok, false)
  assert.ok(v.secretHits.some(h => h.nodeId === 'svc:x'))
  assert.ok(!String(redactGraph(g).nodes[0].attrs.apiKey).includes('a1b2c3'))
})

/* --------------------- M1: outcome feedback + demotion --------------------- */

test('conventionHealth: last outcome wins, choice must match', () => {
  const base = { node: 'n', situation: 's', choice: 'c' }
  assert.equal(conventionHealth([], 'n', 's', 'c').suspended, false)
  assert.equal(conventionHealth([{ ...base, outcome: 'bad' }], 'n', 's', 'c').suspended, true)
  assert.equal(conventionHealth([{ ...base, outcome: 'bad' }, { ...base, outcome: 'ok' }], 'n', 's', 'c').suspended, false)
  // feedback about a different choice must not demote this one
  assert.equal(conventionHealth([{ ...base, choice: 'other', outcome: 'bad' }], 'n', 's', 'c').suspended, false)
})

test('DecisionStore: a bad outcome suspends a convention, a later ok rehabilitates it', () => {
  const { store } = tmpStore(3)
  for (let i = 0; i < 3; i++) store.record({ node: 'svc:x', situation: '改指向时', choice: 'rebind', source: 'gate-ask', irreversible: false })
  assert.equal(store.conventionMap()['svc:x|改指向时'], 'rebind', 'three identical reversible answers form a convention')

  const bad = store.recordOutcome({ node: 'svc:x', situation: '改指向时', choice: 'rebind', outcome: 'bad' })
  assert.equal(bad.suspended, true)
  assert.equal(store.conventionMap()['svc:x|改指向时'], undefined, 'demoted: no longer claimable at the gate')
  assert.equal(store.summary().suspended.length, 1)
  assert.equal(store.summary().conventions.length, 0)

  store.recordOutcome({ node: 'svc:x', situation: '改指向时', choice: 'rebind', outcome: 'ok' })
  assert.equal(store.conventionMap()['svc:x|改指向时'], 'rebind', 'rehabilitated by a good result')
  assert.equal(store.summary().suspended.length, 0)
})

test('conventions/suspendedConventions split eligible pairs by outcome', () => {
  const rows = []
  for (let i = 0; i < 3; i++) rows.push({ node: 'n', situation: '改指向时', choice: 'rebind', at: i, source: 'gate-ask', irreversible: false })
  assert.equal(conventions(rows, 3, []).length, 1)
  assert.equal(suspendedConventions(rows, 3, []).length, 0)
  const outcomes = [{ node: 'n', situation: '改指向时', choice: 'rebind', outcome: 'bad' }]
  assert.equal(conventions(rows, 3, outcomes).length, 0)
  assert.equal(suspendedConventions(rows, 3, outcomes).length, 1)
})

test('a delete-class situation never becomes a convention even with ok outcomes', () => {
  const { store } = tmpStore(3)
  for (let i = 0; i < 4; i++) store.record({ node: 'svc:x', situation: '删除实体时', choice: 'delete', source: 'agent' })
  store.recordOutcome({ node: 'svc:x', situation: '删除实体时', choice: 'delete', outcome: 'ok' })
  assert.equal(store.conventionMap()['svc:x|删除实体时'], undefined, 'safety floor: irreversible stays ask-every-time')
})

test('recordOutcome rejects an outcome that is not ok/bad', () => {
  const { store } = tmpStore()
  assert.throws(() => store.recordOutcome({ node: 'n', situation: 's', choice: 'c', outcome: 'meh' }), /ok.*bad/)
})

/* --------------------------- I2: freshness guard --------------------------- */

test('freshness: old scan is stale, recent is not, no scan is unknown', () => {
  const now = 1770000000000 + 48 * 3600_000
  assert.equal(freshness(1770000000000, now, 24).stale, true)
  assert.equal(freshness(now - 3600_000, now, 24).stale, false)
  const none = freshness(0, now, 24)
  assert.equal(none.known, false)
  assert.equal(none.stale, false)
  assert.equal(none.ageMs, null)
})

test('gateChange: a stale graph adds an advisory finding but does not flip a safe verdict', () => {
  const g = mk([['a', 'service']], [])
  g.scanAt = 1770000000000 // old
  g.nodes.push({ id: 'note:solo', type: 'note', name: 'solo', attrs: {}, degree: 0, stableKey: 'note:solo' })
  const r = gateChange(g, [{ op: 'remove', id: 'note:solo' }], { now: 1770000000000 + 48 * 3600_000 })
  assert.equal(r.stale, true)
  assert.ok(r.findings.some(f => f.rule === 'stale-graph'))
  assert.equal(r.verdict, 'pass', 'record-level staleness is advisory, not a block/warn')
})

test('gateChange: a fresh graph is not stale', () => {
  const now = Date.now()
  const g = mk([['a', 'service']], [])
  g.nodes.push({ id: 'note:solo', type: 'note', name: 'solo', attrs: {}, degree: 0, stableKey: 'note:solo' })
  const r = gateChange(g, [{ op: 'remove', id: 'note:solo' }], { scannedAt: now - 1000, now })
  assert.equal(r.stale, false)
  assert.ok(!r.findings.some(f => f.rule === 'stale-graph'))
})

/* ------------------- I1: per-step guidance + handling order ------------------- */

test('guidanceFor: every op yields a verify and a rollback suggestion', () => {
  for (const op of ['remove', 'add_node', 'repoint', 'link', 'unlink']) {
    const g = guidanceFor({ op, id: 'x', from: 'x', to: 'y', rewired: ['k'] })
    assert.ok(g.verify && g.verify.length > 0, `${op} has verify`)
    assert.ok(g.rollback && g.rollback.length > 0, `${op} has rollback`)
  }
})

// Doc §9.4.4 / v2 §12.2: verification has three layers; reporting only the
// state layer as "success" is the self-deception the doc warns about.
test('guidanceFor: verify is structured in the three doc layers (状态/链路/目标)', () => {
  for (const op of ['remove', 'add_node', 'repoint', 'link', 'unlink']) {
    const g = guidanceFor({ op, id: 'x', from: 'x', to: 'y', rewired: ['k'] })
    assert.ok(g.verify.includes('状态'), `${op} verify has state layer`)
    assert.ok(g.verify.includes('链路'), `${op} verify has link layer`)
    assert.ok(g.verify.includes('目标'), `${op} verify has goal layer`)
  }
})

test('simulate: a removal carries per-step guidance and a handling order', () => {
  const g = mk([['svc:a', 'service'], ['agent:b', 'agent'], ['svc:c', 'service']],
    [['agent:b', 'svc:a', true], ['svc:c', 'svc:a', true]])
  const r = simulate(g, [{ op: 'remove', id: 'svc:a' }])
  assert.equal(r.ok, true)
  assert.ok(r.steps.length >= 1)
  assert.ok(r.steps[0].verify.includes('scan'))
  assert.ok(r.steps[0].rollback.length > 0)
  assert.ok(r.handlingOrder.length >= 1)
  assert.ok(r.handlingOrder[0].order === 1)
  const text = formatPlan(r)
  assert.ok(text.includes('处理顺序'))
  assert.ok(text.includes('每步验证'))
})

test('handlingOrder: hard facts before guesses, user-facing before infra', () => {
  const list = [
    { id: 's', name: 's', type: 'service', hard: true, depth: 1, action: 'x' },
    { id: 'g', name: 'g', type: 'service', hard: false, depth: 1, action: 'x' },
    { id: 'a', name: 'a', type: 'agent', hard: true, depth: 2, action: 'x' },
  ]
  const order = handlingOrder(list)
  assert.equal(order[0].id, 'a', 'hard agent first')
  assert.equal(order[1].id, 's', 'then hard service')
  assert.equal(order[2].id, 'g', 'guess last')
})

/* --------------------------- M2: report rollback flag --------------------------- */

test('renderReport marks whether the rollback was verified', () => {
  assert.ok(renderReport({ rollback: '恢复备份', rollbackVerified: true }).includes('（已预验证可回滚）'))
  assert.ok(renderReport({ rollback: '恢复备份' }).includes('（回滚未验证）'))
  assert.ok(!renderReport({}).includes('（回滚未验证）'), 'no rollback stated → no tag')
  // the four fixed items survive
  const t = renderReport({ what: 'w', basis: 'b', rollback: 'r', verify: 'v', rollbackVerified: true })
  assert.ok(t.includes('1. 做了什么：w') && t.includes('4. 验证结果：v'))
})

/* --------------------------- F3: overview projection --------------------------- */

test('buildOverview collapses to one node per host with weighted backbone edges', () => {
  const g = mkHost([
    ['host:a', 'host', 'a'],
    ['host:b', 'host', 'b'],
    ['svc:a1', 'service', 'a'],
    ['svc:a2', 'service', 'a'],
    ['svc:b1', 'service', 'b'],
  ], [
    ['svc:a1', 'host:a', true],   // intra-host → collapses
    ['svc:a2', 'svc:b1', true],   // cross-host a→b
    ['svc:a1', 'svc:b1', false],  // cross-host a→b again (weight 2)
  ])
  const ov = buildOverview(g)
  assert.equal(ov.nodes.length, 2, 'two hosts')
  const a = ov.nodes.find(n => n.name === 'a')
  assert.equal(a.attrs.overviewCount, 3, 'host a buckets itself + 2 services')
  assert.equal(a.id, 'host:a', 'keeps the real host id so impact/detail still resolve')
  assert.equal(ov.edges.length, 1, 'one aggregated a→b backbone edge')
  assert.equal(ov.edges[0].weight, 2)
  assert.equal(ov.edges[0].hard, true, 'any underlying hard edge makes the backbone hard')
  assert.equal(ov.stats.grouped, 5)
})

test('buildOverview: a node with no host lands in the unassigned bucket, never lost', () => {
  const g = mkHost([['host:a', 'host', 'a'], ['svc:orphan', 'service', '']], [['svc:orphan', 'host:a', true]])
  const ov = buildOverview(g)
  assert.ok(ov.nodes.some(n => n.name === '(未归属)'))
  assert.equal(ov.stats.grouped, 2)
  assert.equal(ov.edges.length, 1, 'orphan→host a is a cross-bucket edge')
})

test('buildOverview: an unreachable host keeps its status so it still draws dim', () => {
  const g = mkHost([['host:a', 'host', 'a']], [])
  g.nodes[0].attrs = { status: 'unreachable', intermittent: true }
  const ov = buildOverview(g)
  assert.equal(ov.nodes[0].attrs.status, 'unreachable')
  assert.equal(ov.nodes[0].attrs.intermittent, true)
})

// Regression: on the real fleet leaf nodes carry the host's ID in `host`
// ("host:ali245") while the host node's name is "ali245"; keying buckets on name
// alone split each host into a big leaf bucket and a tiny host-node bucket.
test('buildOverview: a leaf referencing the host by ID merges with the host node', () => {
  const g = mkHost([
    ['host:a', 'host', 'a'],
    ['svc:a1', 'service', 'host:a'],
    ['svc:a2', 'service', 'host:a'],
  ], [['svc:a1', 'host:a', true]])
  const ov = buildOverview(g)
  const aNodes = ov.nodes.filter(n => n.name === 'a' || n.name === 'host:a')
  assert.equal(aNodes.length, 1, 'one bucket for host a, not two')
  assert.equal(aNodes[0].attrs.overviewCount, 3, 'host node + 2 services merged')
  assert.equal(aNodes[0].id, 'host:a', 'keeps the real host id')
})

/* --------------------------- prompt block integration --------------------------- */

function stubStore(meta, over = {}) {
  return {
    graph: () => ({ nodes: [], edges: [], stats: { nodes: 1, edges: 0, hard: 0, guessed: 0, byType: { host: 1 }, hosts: 1, isolated: [], warnings: [] } }),
    meta: () => meta,
    conventions: () => over.conventions || [],
    suspended: () => over.suspended || [],
  }
}

test('prompt block warns when the graph is stale, stays quiet when fresh', () => {
  const old = Date.now() - 48 * 3600_000
  assert.match(buildStatusBlock(stubStore({ lastScanAt: old }), {}), /未扫描/)
  assert.doesNotMatch(buildStatusBlock(stubStore({ lastScanAt: Date.now() }), {}), /未扫描/)
})

test('prompt block lists demoted conventions and teaches the feedback action', () => {
  const store = stubStore({ lastScanAt: Date.now() }, {
    suspended: [{ node: 'svc:x', situation: '改指向时', choice: 'rebind' }],
  })
  const block = buildStatusBlock(store, {})
  assert.match(block, /已降级惯例 1/)
  assert.match(block, /svc:x · 改指向时 → rebind/)
  assert.match(block, /action="feedback"/, 'the hard rule tells the agent to record outcomes')
})