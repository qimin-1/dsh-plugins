import test from 'node:test'
import assert from 'node:assert/strict'
import { auditGraph, gateChange, renderReport, gateOptions } from '../lib/gate.js'
import { buildGraph } from '../lib/graph.js'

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

test('gateOptions fills defaults and honours enabled:false', () => {
  assert.equal(gateOptions({}).certWarnDays, 21)
  assert.equal(gateOptions({ certWarnDays: 30 }).certWarnDays, 30)
  assert.equal(gateOptions({ enabled: false }).enabled, false)
})

test('auditGraph: a cert inside the block window is a block finding', () => {
  const graph = buildGraph(baseState({
    certs: [{ id: 'cert:laptop/x', name: 'x.example.com', path: '/etc/ssl/x.crt', expiresInDays: 5, subject: 'x.example.com', domain: 'x.example.com' }],
  }))
  const audit = auditGraph(graph)
  assert.equal(audit.verdict, 'block')
  const hit = audit.findings.find(f => f.rule === 'cert-expiring')
  assert.ok(hit, 'cert finding present')
  assert.equal(hit.level, 'block')
  assert.ok(hit.message.includes('5 天'))
})

test('auditGraph: a cert inside the warn window warns but does not block', () => {
  const graph = buildGraph(baseState({
    certs: [{ id: 'cert:laptop/y', name: 'y.example.com', path: '/etc/ssl/y.crt', expiresInDays: 20, subject: 'y', domain: 'y.example.com' }],
  }))
  const audit = auditGraph(graph)
  assert.equal(audit.verdict, 'warn')
  assert.equal(audit.counts.block, 0)
  assert.equal(audit.counts.warn, 1)
})

test('auditGraph: a healthy cert produces pass', () => {
  const graph = buildGraph(baseState({
    certs: [{ id: 'cert:laptop/z', name: 'z.example.com', path: '/etc/ssl/z.crt', expiresInDays: 88, subject: 'z', domain: 'z.example.com' }],
  }))
  assert.equal(auditGraph(graph).verdict, 'pass')
})

test('auditGraph: a declared edge pointing at a missing entity is a dangling reference', () => {
  const graph = buildGraph(baseState())
  graph.edges.push({ from: 'svc:laptop/new-api.service', to: 'ghost:nowhere', type: 'depends_on', hard: true, key: 'svc:laptop/new-api.service|depends_on|ghost:nowhere' })
  const audit = auditGraph(graph)
  assert.equal(audit.verdict, 'warn')
  assert.ok(audit.findings.some(f => f.rule === 'dangling-ref'))
})

test('auditGraph: scanner break warnings are carried through as warn findings', () => {
  const graph = buildGraph(baseState())
  graph.stats.warnings = ['断链：隧道 newapi 指向 127.0.0.1:51829，本机没有进程在监听']
  const audit = auditGraph(graph)
  assert.equal(audit.verdict, 'warn')
  assert.ok(audit.findings.some(f => f.rule === 'broken-link' && f.level === 'warn'))
})

test('auditGraph: hard relations that vanished since the last scan are drift', () => {
  const graph = buildGraph(baseState())
  const delta = {
    first: false, added: [], removed: [], changed: [], total: 1,
    edgesAdded: [],
    edgesRemoved: [{ key: 'a|b|c', type: 'binds', hard: true }],
  }
  const audit = auditGraph(graph, delta)
  assert.ok(audit.findings.some(f => f.rule === 'drift' && f.level === 'warn'))
})

test('auditGraph: enabled:false yields an empty pass', () => {
  const graph = buildGraph(baseState({
    certs: [{ id: 'cert:laptop/x', name: 'x', path: '/x', expiresInDays: 1, subject: 'x', domain: 'x' }],
  }))
  const audit = auditGraph(graph, null, { enabled: false })
  assert.equal(audit.verdict, 'pass')
  assert.equal(audit.findings.length, 0)
})

test('gateChange: removing a service an agent binds through is a block', () => {
  const graph = buildGraph(baseState())
  const result = gateChange(graph, [{ op: 'remove', id: 'svc:laptop/new-api.service' }])
  assert.equal(result.ok, true)
  assert.equal(result.verdict, 'block')
  assert.ok(result.findings.length >= 1)
  assert.ok(result.newlyAffected.some(n => n.name === 'newapi' || n.type === 'tunnel'))
})

test('gateChange: removing an isolated node passes', () => {
  const graph = buildGraph(baseState())
  graph.nodes.push({ id: 'note:solo', type: 'note', name: 'solo', attrs: {}, degree: 0, stableKey: 'note:solo' })
  const result = gateChange(graph, [{ op: 'remove', id: 'note:solo' }])
  assert.equal(result.ok, true)
  assert.equal(result.verdict, 'pass')
})

test('gateChange: an unknown op is refused, never silently passed', () => {
  const graph = buildGraph(baseState())
  const result = gateChange(graph, [{ op: 'nonsense', id: 'svc:laptop/new-api.service' }])
  assert.equal(result.ok, false)
  assert.equal(result.verdict, 'block')
})

test('renderReport keeps the four fixed items in order', () => {
  const text = renderReport({ what: '换证书', basis: '惯例第 3 次', rollback: '恢复备份', verify: '严格 TLS 200' })
  assert.ok(text.includes('1. 做了什么：换证书'))
  assert.ok(text.includes('2. 依据什么：惯例第 3 次'))
  assert.ok(text.includes('3. 怎么回滚：恢复备份'))
  assert.ok(text.includes('4. 验证结果：严格 TLS 200'))
  assert.ok(renderReport({}).includes('（未填写）'), 'missing items are visibly missing, not invented')
})
