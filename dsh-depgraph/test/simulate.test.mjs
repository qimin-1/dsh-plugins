import test from 'node:test'
import assert from 'node:assert/strict'
import { simulate, formatPlan, affectedIds } from '../lib/simulate.js'
import { buildGraph } from '../lib/graph.js'

function fixture() {
  // tunnel(newapi) → svc:new-api → host; domain → tunnel; agent → endpoint → svc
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
      { id: 'tunnel:laptop/frpc#dsh', name: 'dsh', type: 'tcp', localIP: '127.0.0.1', localPort: 3081, remotePort: 18647, domains: ['ds.example.com'], source: 'x' },
    ],
    agents: [{
      id: 'agent:laptop/zcode', name: 'zcode', kind: 'cli', host: 'host:laptop',
      configPath: '~/.zcode/cli/config.json', baseUrls: ['https://api.example.com/v1'], models: ['m'], keyRef: '',
    }],
    domains: [], certs: [], keyRefs: [], proxies: [], sshHosts: [], reachability: [], warnings: [],
  }
}

const idsOf = list => list.map(n => n.name).sort()

test('removing a service shows exactly who depended on it', () => {
  const graph = buildGraph(fixture())
  const before = graph.nodes.length
  const result = simulate(graph, [{ op: 'remove', id: 'svc:laptop/new-api.service' }])
  assert.equal(result.ok, true)
  const names = idsOf(result.newlyAffected)
  assert.ok(names.includes('newapi'), 'the tunnel that routes to it is hit')
  assert.ok(names.includes('api.example.com'), 'and the domain above the tunnel')
  assert.ok(!names.includes('ds.example.com'), 'the unrelated tunnel is untouched')
  assert.equal(result.breaks.length, 0, 'a removal takes its own edges with it; the casualties are the dependents')
  assert.equal(graph.nodes.length, before, 'the stored graph is not mutated')
  assert.ok(['red', 'yellow', 'green', 'none'].includes(result.risk))
})

test('repointing a tunnel moves the impact to the new service', () => {
  const graph = buildGraph(fixture())
  const result = simulate(graph, [{
    op: 'repoint',
    id: 'tunnel:laptop/frpc#newapi',
    to: 'svc:laptop/dsh-web.service',
  }])
  assert.equal(result.ok, true)
  assert.ok(result.applied[0].note.includes('改指向'))
  // dsh-web is not something the other tunnel's domain depends on, so nothing
  // new should become hard-affected through that path, but the rewiring is shown.
  assert.ok(result.applied[0].rewired.length >= 1)
})

test('unlinking a relation removes that dependency from the impact set', () => {
  const graph = buildGraph(fixture())
  const result = simulate(graph, [{
    op: 'unlink',
    from: 'tunnel:laptop/frpc#newapi',
    to: 'svc:laptop/new-api.service',
    type: 'routes_to',
  }])
  assert.equal(result.ok, true)
  // cutting tunnel→service means the service's blast radius shrinks: the tunnel
  // and the domain above it no longer care about that service
  const freed = idsOf(result.noLongerAffected)
  assert.ok(freed.includes('newapi'), 'the tunnel is no longer exposed to that service')
  assert.ok(freed.includes('api.example.com'), 'and neither is the domain above it')
})

test('adding a relation is rehearsed before anyone writes it', () => {
  const graph = buildGraph(fixture())
  const result = simulate(graph, [{
    op: 'link',
    from: 'svc:laptop/dsh-web.service',
    to: 'svc:laptop/new-api.service',
    type: 'depends_on',
  }])
  assert.equal(result.ok, true)
  assert.ok(result.breaks.length === 0)
  assert.equal(result.edgesAfter, result.edgesBefore + 1)
})

test('an unknown op is rejected, and a usable op still applies', () => {
  const graph = buildGraph(fixture())
  const result = simulate(graph, [
    { op: 'explode', id: 'host:laptop' },
    { op: 'remove', id: 'nope:nothing' },
    { op: 'remove', id: 'tunnel:laptop/frpc#dsh' },
  ])
  assert.equal(result.ok, true)
  assert.equal(result.applied.length, 1)
  assert.equal(result.rejected.length, 2)
  assert.ok(result.rejected[0].reason.includes('不认识的操作'))
  assert.ok(result.rejected[1].reason.includes('图里没有'))
})

test('nothing usable means no plan, not a silent empty answer', () => {
  const graph = buildGraph(fixture())
  const result = simulate(graph, [{ op: 'remove', id: 'ghost' }])
  assert.equal(result.ok, false)
  assert.ok(result.error.includes('没有一条改动能应用'))
})

test('an empty graph refuses instead of inventing', () => {
  assert.equal(simulate({}, [{ op: 'remove', id: 'x' }]).ok, false)
  assert.equal(simulate(buildGraph(fixture()), []).ok, false)
})

test('the rendered plan says what it is: scope, not a promise', () => {
  const graph = buildGraph(fixture())
  const text = formatPlan(simulate(graph, [{ op: 'remove', id: 'svc:laptop/new-api.service' }]))
  assert.ok(text.includes('预演'))
  assert.ok(text.includes('范围预测'))
  assert.ok(!text.includes('undefined'))
})

test('affectedIds walks hard edges only', () => {
  const graph = buildGraph(fixture())
  const hard = affectedIds(graph, 'svc:laptop/dsh-web.service')
  assert.ok(!hard.has('svc:laptop/new-api.service'), 'sibling services are not dependents')
})
