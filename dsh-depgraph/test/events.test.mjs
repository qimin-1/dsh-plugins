/**
 * Tests for the 1.10.0 event-source contract layer (butler design §9.1/§9.2/§9.5).
 * Each group pins a piece of the bridge an orchestrator depends on, so the
 * structured contract cannot silently regress:
 *
 *   graph_revision   stable content hash binding a plan to a snapshot
 *   deriveEvents     audit findings + diff + freshness → structured events
 *   idempotency      same condition → same event_id, deduped across scans
 *   redaction        evidence never carries a secret value
 *   touches          plan/gate expose the logical-node read/write lock set
 *   recordEvents     the derive→persist→emit chain, testable without a scan
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { graphRevision, buildGraph } from '../lib/graph.js'
import {
  deriveEvents, filterEvents, eventCounts, eventId, recommendedAction, EVENT_TYPES,
} from '../lib/events.js'
import { simulate } from '../lib/simulate.js'
import { gateChange, auditGraph } from '../lib/gate.js'
import { diff } from '../lib/impact.js'
import { DepgraphStore } from '../lib/store.js'
import { DepgraphService } from '../lib/service.js'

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

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-events-'))
  return new DepgraphStore({ dataDir: dir })
}

// A clearly-fake fixture, not a usable credential: trips looksSecret's prefix rule.
const FAKE_KEY = 'sk-test-not-a-real-credential'

/* --------------------------- graph_revision --------------------------- */

test('graphRevision: identical structure hashes the same regardless of input order', () => {
  const a = mk([['a', 'service'], ['b', 'service']], [['a', 'b', true]])
  const b = mk([['b', 'service'], ['a', 'service']], [['a', 'b', true]])
  assert.equal(graphRevision(a), graphRevision(b))
  assert.match(graphRevision(a), /^[0-9a-f]{16}$/)
})

test('graphRevision: volatile attrs do not change the revision', () => {
  const a = mk([['a', 'service']], [])
  const b = mk([['a', 'service']], [])
  b.nodes[0].attrs = { uptime: 999, pid: 42, expiresInDays: 3 }
  assert.equal(graphRevision(a), graphRevision(b))
})

test('graphRevision: adding a node or rewiring an edge changes the revision', () => {
  const base = mk([['a', 'service'], ['b', 'service']], [['a', 'b', true]])
  const added = mk([['a', 'service'], ['b', 'service'], ['c', 'service']], [['a', 'b', true]])
  const rewired = mk([['a', 'service'], ['b', 'service']], [['b', 'a', true]])
  assert.notEqual(graphRevision(base), graphRevision(added))
  assert.notEqual(graphRevision(base), graphRevision(rewired))
})

test('graphRevision: an empty graph still hashes deterministically', () => {
  assert.equal(graphRevision({ nodes: [], edges: [] }), graphRevision(null))
})

/* ----------------------------- deriveEvents ----------------------------- */

test('deriveEvents: a block cert finding becomes a critical cert_expiring event', () => {
  const g = mk([['cert:x', 'cert']], [])
  const audit = { findings: [{ level: 'block', rule: 'cert-expiring', message: '证书 x 只剩 3 天', nodeId: 'cert:x' }] }
  const ev = deriveEvents({ graph: g, audit, now: 1000 })
  assert.equal(ev.length, 1)
  assert.equal(ev[0].event_type, 'cert_expiring')
  assert.equal(ev[0].severity, 'critical')
  assert.equal(ev[0].logical_node_id, 'cert:x')
  assert.equal(ev[0].recommended_action, 'renew_certificate')
  assert.equal(ev[0].observed_at, 1000)
  assert.equal(ev[0].graph_revision, graphRevision(g))
  assert.equal(ev[0].source, 'depgraph')
})

test('deriveEvents: warn vs record map to warning vs info severity', () => {
  const g = mk([['cert:x', 'cert'], ['svc:a', 'service']], [])
  const audit = { findings: [
    { level: 'warn', rule: 'cert-expiring', message: '证书 x 剩 15 天', nodeId: 'cert:x' },
    { level: 'record', rule: 'port-conflict', message: '端口 8080 被两个服务声称', nodeId: '' },
  ] }
  const ev = deriveEvents({ graph: g, audit, now: 1 })
  const cert = ev.find(e => e.event_type === 'cert_expiring')
  const port = ev.find(e => e.event_type === 'port_conflict')
  assert.equal(cert.severity, 'warning')
  assert.equal(port.severity, 'info')
  assert.equal(port.recommended_action, 'resolve_port_conflict')
})

test('deriveEvents: broken-link / drift / dangling-ref map to their event types', () => {
  const g = mk([['a', 'service']], [])
  const audit = { findings: [
    { level: 'warn', rule: 'broken-link', message: '断链：a → b', nodeId: '' },
    { level: 'warn', rule: 'drift', message: '断了 2 条硬关系', nodeId: '' },
    { level: 'warn', rule: 'dangling-ref', message: '声明关系指向不存在实体', nodeId: 'a' },
  ] }
  const types = deriveEvents({ graph: g, audit, now: 1 }).map(e => e.event_type).sort()
  assert.deepEqual(types, ['config_drift', 'dangling_ref', 'hard_link_broken'])
})

test('deriveEvents: structural diff produces entity and relation events', () => {
  const g = mk([['a', 'service'], ['b', 'service']], [])
  const delta = {
    first: false,
    added: [{ id: 'b', name: 'b', type: 'service' }],
    removed: [{ id: 'c', name: 'c', type: 'service' }],
    changed: [{ id: 'a', name: 'a', type: 'service', changes: [{ key: 'ports' }] }],
    edgesAdded: [{ key: 'a|depends_on|b', type: 'depends_on', hard: true }],
    edgesRemoved: [{ key: 'a|depends_on|c', type: 'depends_on', hard: true }],
  }
  const ev = deriveEvents({ graph: g, delta, now: 1 })
  const byType = Object.fromEntries(ev.map(e => [e.event_type, e]))
  assert.equal(byType.entity_added.severity, 'info')
  assert.equal(byType.entity_removed.severity, 'warning')
  assert.equal(byType.entity_changed.logical_node_id, 'a')
  assert.equal(byType.relation_added.severity, 'info')
  assert.equal(byType.relation_removed.severity, 'warning')
})

test('deriveEvents: a first scan (no history) produces no diff events', () => {
  const g = mk([['a', 'service']], [])
  const ev = deriveEvents({ graph: g, delta: { first: true, added: [], removed: [], changed: [], edgesAdded: [], edgesRemoved: [] }, now: 1 })
  assert.equal(ev.length, 0)
})

test('deriveEvents: stale freshness raises one graph_stale event, not duplicated by an audit finding', () => {
  const g = mk([['a', 'service']], [])
  const fresh = { stale: true, ageHours: 30, staleHours: 24 }
  const audit = { findings: [{ level: 'record', rule: 'stale-graph', message: '图谱已 30 小时未扫描', nodeId: '' }] }
  const ev = deriveEvents({ graph: g, audit, fresh, now: 1 })
  assert.equal(ev.filter(e => e.event_type === 'graph_stale').length, 1)
})

test('deriveEvents: stale freshness alone (no audit finding) still raises graph_stale', () => {
  const g = mk([['a', 'service']], [])
  const ev = deriveEvents({ graph: g, fresh: { stale: true, ageHours: 30, staleHours: 24 }, now: 1 })
  assert.equal(ev.length, 1)
  assert.equal(ev[0].event_type, 'graph_stale')
})

test('deriveEvents: a scan error becomes a critical scan_failed event', () => {
  const g = mk([['a', 'service']], [])
  const ev = deriveEvents({ graph: g, meta: { lastError: 'ssh timed out' }, now: 1 })
  assert.equal(ev[0].event_type, 'scan_failed')
  assert.equal(ev[0].severity, 'critical')
  assert.equal(ev[0].recommended_action, 'fix_scan')
})

test('deriveEvents: no graph yields no events', () => {
  assert.deepEqual(deriveEvents({ graph: null, now: 1 }), [])
})

test('deriveEvents: evidence carrying a secret-looking value is masked', () => {
  const g = mk([['a', 'service']], [])
  const audit = { findings: [{ level: 'warn', rule: 'drift', message: `配置里出现了 ${FAKE_KEY}`, nodeId: '' }] }
  const ev = deriveEvents({ graph: g, audit, now: 1 })
  assert.ok(ev[0].evidence.every(s => !s.includes(FAKE_KEY)))
  assert.ok(ev[0].evidence.some(s => s.includes('已屏蔽')))
})

/* ----------------------------- idempotency ----------------------------- */

test('eventId: same source/node/type/digest is stable; a different digest differs', () => {
  const a = eventId('depgraph', 'cert:x', 'cert_expiring', '剩 3 天')
  const b = eventId('depgraph', 'cert:x', 'cert_expiring', '剩 3 天')
  const c = eventId('depgraph', 'cert:x', 'cert_expiring', '剩 2 天')
  assert.equal(a, b)
  assert.notEqual(a, c)
  assert.equal(a.length, 24)
})

test('deriveEvents: duplicate findings within one batch collapse to one event', () => {
  const g = mk([['cert:x', 'cert']], [])
  const f = { level: 'block', rule: 'cert-expiring', message: '证书 x 剩 3 天', nodeId: 'cert:x' }
  const ev = deriveEvents({ graph: g, audit: { findings: [f, f] }, now: 1 })
  assert.equal(ev.length, 1)
})

test('store.appendEvents: the same condition across two scans is stored once', () => {
  const store = tmpStore()
  const g = mk([['cert:x', 'cert']], [])
  const audit = { findings: [{ level: 'block', rule: 'cert-expiring', message: '证书 x 剩 3 天', nodeId: 'cert:x' }] }
  const ev = deriveEvents({ graph: g, audit, now: 1 })
  const first = store.appendEvents(ev)
  const second = store.appendEvents(ev)
  assert.equal(first.added, 1)
  assert.equal(second.added, 0)
  assert.equal(store.events().length, 1)
})

test('store.appendEvents: a new digest is a new event; cap keeps the newest', () => {
  const store = tmpStore()
  const mkEv = (n) => ({ event_id: `id-${n}`, event_type: 'entity_changed', logical_node_id: `n${n}`, observed_at: n, severity: 'info', evidence: [], graph_revision: 'r', recommended_action: 'review', source: 'depgraph', title: `t${n}` })
  store.appendEvents([mkEv(1), mkEv(2), mkEv(3)], 2)
  const kept = store.events()
  assert.equal(kept.length, 2)
  assert.deepEqual(kept.map(e => e.event_id), ['id-2', 'id-3'])
})

test('store.events: a torn jsonl line is skipped, never fatal', () => {
  const store = tmpStore()
  store.appendEvents([{ event_id: 'ok-1', event_type: 'graph_stale', observed_at: 1, severity: 'info', evidence: [], logical_node_id: '', graph_revision: 'r', recommended_action: 'rescan', source: 'depgraph', title: 'x' }])
  fs.appendFileSync(store.eventsFile, '{ this is not json\n')
  const rows = store.events()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].event_id, 'ok-1')
})

/* ----------------------------- filter / counts ----------------------------- */

test('filterEvents: filters by type, severity, node, since; newest first; bounded', () => {
  const rows = [
    { event_id: '1', event_type: 'cert_expiring', severity: 'critical', logical_node_id: 'cert:x', observed_at: 100 },
    { event_id: '2', event_type: 'entity_added', severity: 'info', logical_node_id: 'svc:a', observed_at: 300 },
    { event_id: '3', event_type: 'cert_expiring', severity: 'warning', logical_node_id: 'cert:y', observed_at: 200 },
  ]
  assert.deepEqual(filterEvents(rows, { type: 'cert_expiring' }).map(e => e.event_id), ['3', '1'])
  assert.deepEqual(filterEvents(rows, { severity: 'critical' }).map(e => e.event_id), ['1'])
  assert.deepEqual(filterEvents(rows, { node: 'cert' }).map(e => e.event_id), ['3', '1'])
  assert.deepEqual(filterEvents(rows, { since: 200 }).map(e => e.event_id), ['2', '3'])
  assert.equal(filterEvents(rows, { limit: 1 }).length, 1)
  assert.equal(filterEvents(rows, {})[0].event_id, '2')
})

test('eventCounts: tallies each severity and the total', () => {
  const rows = [{ severity: 'critical' }, { severity: 'warning' }, { severity: 'warning' }, { severity: 'info' }]
  assert.deepEqual(eventCounts(rows), { critical: 1, warning: 2, info: 1, total: 4 })
})

test('recommendedAction: falls back to the node-type action when no mapping exists', () => {
  assert.equal(recommendedAction('cert_expiring'), 'renew_certificate')
  assert.equal(recommendedAction('unknown_type', 'service'), '服务要重启 / 重新部署')
  assert.equal(recommendedAction('unknown_type'), 'review')
})

test('EVENT_TYPES covers every type deriveEvents can emit', () => {
  const g = mk([['cert:x', 'cert'], ['a', 'service']], [])
  const audit = { findings: EVENT_TYPES.filter(t => ['cert_expiring', 'dangling_ref', 'port_conflict', 'hard_link_broken', 'config_drift', 'graph_stale'].includes(t)).map((t, i) => ({ level: 'warn', rule: Object.keys({ 'cert_expiring': 'cert-expiring', 'dangling_ref': 'dangling-ref', 'port_conflict': 'port-conflict', 'hard_link_broken': 'broken-link', 'config_drift': 'drift', 'graph_stale': 'stale-graph' })[i], message: `m${i}`, nodeId: '' })) }
  const delta = { first: false, added: [{ id: 'a', name: 'a', type: 'service' }], removed: [{ id: 'z', name: 'z', type: 'service' }], changed: [{ id: 'a', name: 'a', type: 'service', changes: [{ key: 'k' }] }], edgesAdded: [{ key: 'k1', type: 'depends_on', hard: true }], edgesRemoved: [{ key: 'k2', type: 'depends_on', hard: true }] }
  const ev = deriveEvents({ graph: g, audit, delta, meta: { lastError: 'e' }, now: 1 })
  for (const e of ev) assert.ok(EVENT_TYPES.includes(e.event_type), `unexpected type ${e.event_type}`)
})

/* ----------------------------- touches (§9.5) ----------------------------- */

test('simulate: touches.writes is the changed node, reads is the downstream casualty', () => {
  const g = mk([['a', 'service'], ['b', 'service'], ['c', 'service']], [['b', 'a', true], ['c', 'a', true]])
  const r = simulate(g, [{ op: 'remove', id: 'a' }])
  assert.ok(r.ok)
  assert.deepEqual(r.touches.writes, ['a'])
  assert.deepEqual([...r.touches.reads].sort(), ['b', 'c'])
})

test('simulate: a link writes the target and reads the newly exposed nodes', () => {
  const g = mk([['a', 'service'], ['b', 'service']], [])
  const r = simulate(g, [{ op: 'link', from: 'a', to: 'b', type: 'depends_on' }])
  assert.ok(r.ok)
  assert.deepEqual(r.touches.writes, ['b'])
  assert.ok(Array.isArray(r.touches.reads))
})

test('gateChange: exposes the same touches as the rehearsal', () => {
  const g = mk([['a', 'service'], ['b', 'service']], [['b', 'a', true]])
  const r = gateChange(g, [{ op: 'remove', id: 'a' }], { config: { enabled: true } })
  assert.ok(r.touches)
  assert.deepEqual(r.touches.writes, ['a'])
  assert.deepEqual(r.touches.reads, ['b'])
})

/* ----------------------------- recordEvents chain ----------------------------- */

test('service.recordEvents: derives, persists deduped, and emits only new events', () => {
  const store = tmpStore()
  const service = new DepgraphService(store, { gate: { staleHours: 24 } })
  const emitted = []
  service.emitEvent = e => emitted.push(e)
  const g = mk([['cert:x', 'cert']], [])
  g.revision = graphRevision(g)
  const audit = { findings: [{ level: 'block', rule: 'cert-expiring', message: '证书 x 剩 3 天', nodeId: 'cert:x' }] }
  const first = service.recordEvents({ graph: g, audit, now: 1 })
  const second = service.recordEvents({ graph: g, audit, now: 2 })
  assert.equal(first.added, 1)
  assert.equal(second.added, 0)
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].event_type, 'cert_expiring')
  assert.equal(store.events().length, 1)
})

test('service.recordEvents: a throwing emitter never breaks persistence', () => {
  const store = tmpStore()
  const service = new DepgraphService(store, {})
  service.emitEvent = () => { throw new Error('seam detached') }
  const g = mk([['a', 'service']], [])
  const r = service.recordEvents({ graph: g, delta: { first: false, added: [{ id: 'a', name: 'a', type: 'service' }], removed: [], changed: [], edgesAdded: [], edgesRemoved: [] }, now: 1 })
  assert.equal(r.added, 1)
  assert.equal(store.events().length, 1)
})

test('service.events / eventSummary: read the filtered feed and counts back', () => {
  const store = tmpStore()
  const service = new DepgraphService(store, {})
  const g = mk([['cert:x', 'cert'], ['a', 'service']], [])
  g.revision = graphRevision(g)
  store.saveMeta({ lastScanAt: 1, revision: g.revision })
  service.recordEvents({ graph: g, audit: { findings: [
    { level: 'block', rule: 'cert-expiring', message: '证书 x 剩 3 天', nodeId: 'cert:x' },
    { level: 'record', rule: 'port-conflict', message: '端口冲突', nodeId: '' },
  ] }, now: 1 })
  assert.equal(service.events({ severity: 'critical' }).length, 1)
  assert.equal(service.events({ type: 'port_conflict' }).length, 1)
  const sum = service.eventSummary()
  assert.equal(sum.total, 2)
  assert.equal(sum.critical, 1)
  assert.equal(sum.revision, g.revision)
})

/* ----------------------------- regression: procs noise ----------------------------- */

// Real-machine find (1.10.0): `procs` is a live worker COUNT that fluctuates as
// services spawn/exit processes. It was not in VOLATILE_ATTRS, so every scan
// emitted an entity_changed event for whichever service's count shifted — the
// exact "cry wolf" noise the diff exists to suppress. procs is now volatile.

test('regression: a procs-count fluctuation is volatile — no diff, no event', () => {
  const before = mk([['svc:x', 'service']], [])
  const after = mk([['svc:x', 'service']], [])
  before.nodes[0].attrs = { procs: 3, port: 3081 }
  after.nodes[0].attrs = { procs: 5, port: 3081 }
  const d = diff(before, after)
  assert.equal(d.total, 0)
  const ev = deriveEvents({ graph: after, delta: d, now: 1 })
  assert.equal(ev.filter(e => e.event_type === 'entity_changed').length, 0)
})

test('regression: a real port change still produces an entity_changed event', () => {
  const before = mk([['svc:x', 'service']], [])
  const after = mk([['svc:x', 'service']], [])
  before.nodes[0].attrs = { procs: 3, port: 3081 }
  after.nodes[0].attrs = { procs: 3, port: 9000 }
  const d = diff(before, after)
  assert.equal(d.total, 1)
  const ev = deriveEvents({ graph: after, delta: d, now: 1 })
  const changed = ev.filter(e => e.event_type === 'entity_changed')
  assert.equal(changed.length, 1)
  assert.equal(changed[0].logical_node_id, 'svc:x')
})

/* ----------------------------- regression: dangling declared ref ----------------------------- */

// Real-machine find (1.10.0): buildGraph's addEdge drops a declared edge whose
// endpoint is not a node, so a hand-written reference to a missing entity never
// reached graph.edges and the dangling-ref audit rule was dead in the real
// pipeline (the old unit test only passed by pushing a dangling edge by hand).
// auditGraph now checks the declared layer directly, so the rule — and the
// dangling_ref event — is reachable through the actual scan path.

function minState() {
  return {
    scannedAt: 1770000000000,
    host: { hostname: 'laptop', alias: 'laptopA', os: '', kernel: '', cpu: '', cores: 0, memGB: 0, diskPct: 0, uptime: '' },
    ports: [], containers: [],
    services: [{ id: 'svc:laptop/a', name: 'a', kind: 'systemd', state: 'running' }],
    tunnels: [], agents: [], domains: [], certs: [], keyRefs: [], proxies: [], sshHosts: [], reachability: [], warnings: [],
  }
}

test('regression: a declared edge to a missing entity dangles through the real buildGraph path', () => {
  const declared = { entities: [], edges: [{ from: 'svc:laptop/a', to: 'svc:laptop/ghost', type: 'depends_on', note: 'self-test' }] }
  const graph = buildGraph(minState(), declared)
  // addEdge dropped it: the dangling edge is NOT in graph.edges …
  assert.ok(!graph.edges.some(e => e.to === 'svc:laptop/ghost'))
  // … but the audit checks the declared layer and raises the finding anyway.
  const audit = auditGraph(graph, null, {}, declared)
  const dangling = audit.findings.filter(f => f.rule === 'dangling-ref')
  assert.equal(dangling.length, 1)
  assert.equal(dangling[0].nodeId, 'svc:laptop/a')
  assert.equal(audit.verdict, 'warn')
})

test('regression: the dangling declared ref becomes a dangling_ref event', () => {
  const declared = { entities: [], edges: [{ from: 'svc:laptop/a', to: 'svc:laptop/ghost', type: 'depends_on' }] }
  const graph = buildGraph(minState(), declared)
  const audit = auditGraph(graph, null, {}, declared)
  const ev = deriveEvents({ graph, audit, now: 1 })
  const d = ev.filter(e => e.event_type === 'dangling_ref')
  assert.equal(d.length, 1)
  assert.equal(d[0].severity, 'warning')
  assert.equal(d[0].recommended_action, 'fix_declared_reference')
})

test('regression: a valid declared edge raises no dangling finding', () => {
  const declared = { entities: [{ id: 'svc:laptop/b', type: 'service', name: 'b' }], edges: [{ from: 'svc:laptop/a', to: 'svc:laptop/b', type: 'depends_on' }] }
  const graph = buildGraph(minState(), declared)
  const audit = auditGraph(graph, null, {}, declared)
  assert.ok(!audit.findings.some(f => f.rule === 'dangling-ref'))
})