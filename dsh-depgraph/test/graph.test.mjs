import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGraph } from '../lib/graph.js'

/** A small but realistic machine: one systemd service behind frp, an agent bound to it. */
function fixture(overrides = {}) {
  return {
    scannedAt: 1770000000000,
    host: {
      hostname: 'laptop', alias: 'laptopA', os: 'Ubuntu 26.04', kernel: '6.8.0',
      cpu: 'i7', cores: 8, memGB: 32, diskPct: 41, uptime: 999999,
    },
    ports: [
      { port: 3081, proc: 'node', pid: 1001, unit: 'dsh-web.service', container: '', listen: '127.0.0.1', inode: '11' },
      { port: 51829, proc: 'new-api', pid: 1002, unit: 'new-api.service', container: '', listen: '0.0.0.0', inode: '12' },
    ],
    services: [
      { id: 'svc:laptop/dsh-web.service', name: 'dsh-web.service', kind: 'systemd', state: 'running' },
      { id: 'svc:laptop/new-api.service', name: 'new-api.service', kind: 'systemd', state: 'running' },
    ],
    tunnels: [
      {
        id: 'tunnel:laptop/frpc#dsh', name: 'dsh', type: 'tcp', localIP: '127.0.0.1',
        localPort: 3081, remotePort: 18646, domains: ['ds.example.com'], source: '/home/user/frpc.toml',
      },
    ],
    agents: [
      {
        id: 'agent:laptop/dsh', name: 'DSH', kind: 'dsh', host: 'host:laptop',
        configPath: '/home/user/.dsh/config.yml',
        baseUrls: ['https://laptop:3081/v1', 'https://api.upstream.example/v1'],
        models: ['deepseek-v4-flash'], keyRef: '',
      },
    ],
    domains: [],
    certs: [{ id: 'cert:ds.example.com', name: 'ds.example.com', host: 'host:laptop', path: '/etc/ssl/ds.pem', expiresInDays: 60 }],
    keyRefs: [{ id: 'keyref:laptop/secret.key', name: 'secret.key', host: 'host:laptop', path: '/root/secret.key', size: 32, mtime: 1 }],
    reachability: [{ alias: 'relayB', host: '198.51.100.14', port: 22, reachable: false }],
    ...overrides,
  }
}

const ids = graph => graph.nodes.map(n => n.id).sort()
const edge = (graph, from, to, type) => graph.edges.find(e => e.from === from && e.to === to && (!type || e.type === type))

test('buildGraph produces stable, host-qualified ids', () => {
  const graph = buildGraph(fixture())
  const list = ids(graph)
  assert.ok(list.includes('host:laptop'))
  assert.ok(list.includes('svc:laptop/dsh-web.service'))
  assert.ok(list.includes('tunnel:laptop/frpc#dsh'))
  assert.ok(list.includes('agent:laptop/dsh'))
  assert.ok(list.includes('domain:ds.example.com'))
  assert.ok(list.includes('endpoint:https://laptop:3081/v1'))
  assert.ok(list.includes('cert:ds.example.com'))
  assert.ok(list.includes('keyref:laptop/secret.key'))
  assert.ok(!list.some(id => id.includes('127.0.0.1')), 'ids must never embed an ip')
  assert.ok(!list.some(id => id.includes('1001')), 'ids must never embed a pid')
})

test('a rebuild with only volatile changes yields the same ids', () => {
  const before = buildGraph(fixture())
  const after = buildGraph(fixture({
    ports: [
      { port: 3081, proc: 'node', pid: 909090, unit: 'dsh-web.service', container: '', listen: '127.0.0.1', inode: '999' },
      { port: 51829, proc: 'new-api', pid: 424242, unit: 'new-api.service', container: '', listen: '0.0.0.0', inode: '998' },
    ],
    host: { ...fixture().host, uptime: 1, diskPct: 77 },
  }))
  assert.deepEqual(ids(after), ids(before))
  const keys = g => g.edges.map(e => e.key).sort()
  assert.deepEqual(keys(after), keys(before))
})

test('tunnel resolves to the listening service; domain hangs off the tunnel', () => {
  const graph = buildGraph(fixture())
  const route = edge(graph, 'tunnel:laptop/frpc#dsh', 'svc:laptop/dsh-web.service', 'routes_to')
  assert.ok(route, 'tunnel must point at the service on its localPort')
  assert.equal(route.hard, true)

  const dom = edge(graph, 'domain:ds.example.com', 'tunnel:laptop/frpc#dsh', 'routes_to')
  assert.ok(dom)
  assert.equal(dom.hard, true)
})

test('agent bindings are hard; an unverifiable external host is a guess', () => {
  const graph = buildGraph(fixture())
  const local = edge(graph, 'agent:laptop/dsh', 'endpoint:https://laptop:3081/v1', 'binds')
  assert.equal(local.hard, true, 'the binding was read from the config')

  const resolved = edge(graph, 'endpoint:https://laptop:3081/v1', 'svc:laptop/dsh-web.service', 'routes_to')
  assert.equal(resolved.hard, true)

  const outside = edge(graph, 'endpoint:https://api.upstream.example/v1', 'domain:api.upstream.example', 'resolves_to')
  assert.ok(outside)
  assert.equal(outside.hard, false, 'a remote hostname we cannot resolve locally is only a guess')
})

test('cert and key material attach to their domain and host', () => {
  const graph = buildGraph(fixture())
  assert.equal(edge(graph, 'cert:ds.example.com', 'domain:ds.example.com', 'secures').hard, true)
  assert.equal(edge(graph, 'keyref:laptop/secret.key', 'host:laptop', 'lives_on').hard, true)
  const keyNode = graph.nodes.find(n => n.id === 'keyref:laptop/secret.key')
  assert.ok(!JSON.stringify(keyNode).match(/PRIVATE KEY/), 'key content must never be stored')
  assert.ok(keyNode.attrs.note.includes('不存内容'))
})

test('a tunnel with nothing listening is reported as a broken link, not silently dropped', () => {
  const state = fixture({
    tunnels: [{
      id: 'tunnel:laptop/frpc#ghost', name: 'ghost', type: 'tcp', localIP: '127.0.0.1',
      localPort: 19999, remotePort: 18647, domains: ['ghost.example.com'], source: 'x',
    }],
  })
  const graph = buildGraph(state)
  assert.equal(edge(graph, 'tunnel:laptop/frpc#ghost', 'svc:laptop/dsh-web.service'), undefined)
  assert.ok(graph.stats.warnings.some(w => w.includes('断链') && w.includes('ghost')))
})

test('a listening port whose process is invisible still resolves the tunnel', () => {
  // root-owned listener: the socket is in /proc/net/tcp but /proc/<pid>/fd is closed
  const state = fixture({
    ports: [{ port: 8800, proc: '', pid: 0, unit: '', container: '', addr: '*', uid: 0, inode: '77' }],
    services: [],
    tunnels: [{
      id: 'tunnel:laptop/frpc#wb', name: 'wb', type: 'tcp', localIP: '127.0.0.1',
      localPort: 8800, remotePort: 18648, domains: ['wb.example.com'], source: 'x',
    }],
  })
  const graph = buildGraph(state)
  const listener = graph.nodes.find(n => n.id === 'port:laptop/8800')
  assert.ok(listener, 'the port itself must become a node')
  assert.equal(listener.type, 'port', 'a bare listener is not a service, and its id says so')
  assert.equal(listener.attrs.kind, 'listener')
  assert.equal(listener.attrs.owner, 'root')
  assert.deepEqual(listener.attrs.ports, [8800])

  const route = edge(graph, 'tunnel:laptop/frpc#wb', 'port:laptop/8800', 'routes_to')
  assert.ok(route)
  assert.equal(route.hard, true, 'the kernel says the port is listening')
  assert.ok(!graph.stats.warnings.some(w => w.includes('wb')), 'the tunnel itself is not a broken link')
})

test('a machine in the fleet is never listed as an orphan', () => {
  const graph = buildGraph(fixture({ reachability: [
    { alias: 'dev', host: '10.0.0.9', port: 22, reachable: false },
    { alias: 'relayB', host: '198.51.100.14', port: 22, reachable: true },
  ] }))
  assert.ok(graph.nodes.some(n => n.id === 'host:relayB'), 'a machine that answered is in the fleet')
  assert.ok(!graph.stats.isolated.includes('host:relayB'))
  // dev answers nothing and nothing depends on it: it is a record, not a machine
  assert.ok(!graph.stats.isolated.includes('host:dev'))
  assert.ok(!graph.nodes.some(n => n.id === 'host:dev'), 'a record with no relations gets no node')
})

test('reachability is an attribute, not a dependency edge', () => {
  const graph = buildGraph(fixture({ reachability: [
    { alias: 'relayB', host: '198.51.100.14', port: 22, reachable: true },
    { alias: 'dev', host: '10.0.0.9', port: 22, reachable: false },
  ] }))
  assert.equal(graph.edges.filter(e => e.type === 'can_reach').length, 0)
  const local = graph.nodes.find(n => n.id === 'host:laptop')
  assert.deepEqual(local.attrs.reachableHosts, ['relayB'])
  // the record that never answered is named here and nowhere else
  assert.deepEqual(local.attrs.ignoredHosts, ['dev'])
  assert.equal(local.attrs.unreachableHosts, undefined, 'a leftover is not an outage')
})

test('a host list full of old records produces a fleet, not a graveyard', () => {
  // The real ~/.ssh/config keeps every machine ever written down. Materialising
  // all of them made a fleet of six look like twenty, and every record that had
  // stopped answering became a grey dot reported as a fault.
  const dead = ['oldA', 'oldB', 'buildHost', 'oldC', 'oldD', 'notesKb', 'oldE', 'oldF', 'relayOld', 'oldG']
  const reachability = [
    { alias: 'relayB', host: '198.51.100.14', port: 22, reachable: true },
    { alias: 'relayA', host: '198.51.100.13', port: 22, reachable: true },
    { alias: 'vmB', host: '203.0.113.12', port: 22, reachable: true },
    { alias: 'phone', host: '192.0.2.13', port: 8022, reachable: true },
    { alias: 'laptopA', host: '192.0.2.12', port: 22, reachable: true },
    { alias: 'desktop', host: '192.0.2.11', port: 22, reachable: false, intermittent: true, fromProfile: true },
    ...dead.map((alias, i) => ({ alias, host: `10.0.0.${i + 1}`, port: 22, reachable: false })),
  ]
  const state = fixture({ reachability })
  state.host.ips = ['192.0.2.12', '172.17.0.1']

  const graph = buildGraph(state)
  const hosts = graph.nodes.filter(n => n.type === 'host').map(n => n.name).sort()
  assert.deepEqual(hosts, ['desktop', 'laptop', 'phone', 'relayA', 'relayB', 'vmB'])
  assert.equal(graph.stats.hosts, 6, 'five servers plus the machine running the scan')
  assert.deepEqual(graph.stats.offline, [], 'no leftover is counted as an outage')
  assert.deepEqual(graph.stats.intermittentOffline, ['desktop'])

  const local = graph.nodes.find(n => n.id === 'host:laptop')
  assert.deepEqual(local.attrs.ignoredHosts.slice().sort(), dead.slice().sort())
  // this machine's own ssh alias is this machine, not a sixth server
  assert.ok(local.attrs.sshAliases.includes('laptopA'))
  assert.ok(!graph.nodes.some(n => n.id === 'host:laptopA'))
})

test('a dead record that something depends on still gets a node', () => {
  // A dependency is what makes a machine real, not an entry in the list. A
  // tunnel that dials a relay has to be able to say so even while it is down.
  const state = fixture({
    reachability: [{ alias: 'relayB', host: '198.51.100.14', port: 22, reachable: false }],
    sshHosts: [{ alias: 'relayB', hostname: '198.51.100.14', port: 22 }],
    tunnels: [{
      id: 'tunnel:laptop/frpc#dsh', name: 'dsh', type: 'tcp', localIP: '127.0.0.1', localPort: 3081,
      remotePort: 18646, serverAddr: '198.51.100.14', serverPort: 48656, source: '/home/user/frpc.toml',
    }],
  })
  const graph = buildGraph(state)
  const relayB = graph.nodes.find(n => n.id === 'host:relayB')
  assert.ok(relayB, 'the relay the tunnel dials is a real dependency')
  assert.equal(relayB.attrs.status, 'unreachable', 'and its silence is stated, not hidden')
  assert.ok(edge(graph, 'tunnel:laptop/frpc#dsh', 'host:relayB', 'tunnels_via'))
  assert.deepEqual(graph.stats.offline, ['relayB'], 'a machine in the graph that is down is still an outage')
})

test('declared entities and edges are merged on top of the scan', () => {
  const declared = {
    entities: [{ id: 'relay:relayB', type: 'relay', name: 'relayB 中转站', attrs: { port: 51829 } }],
    edges: [{ from: 'agent:laptop/dsh', to: 'relay:relayB', type: 'depends_on', note: '手动确认过' }],
  }
  const graph = buildGraph(fixture(), declared)
  assert.ok(ids(graph).includes('relay:relayB'))
  const e = edge(graph, 'agent:laptop/dsh', 'relay:relayB', 'depends_on')
  assert.ok(e)
  assert.equal(e.hard, true, 'a human declaration is a fact, not a guess')
  assert.ok(e.evidence.includes('人工声明'))
})

test('an empty state still yields a valid, non-throwing graph', () => {
  const graph = buildGraph({})
  assert.equal(graph.nodes.length, 0)
  assert.equal(graph.edges.length, 0)
  assert.deepEqual(graph.stats.byType, {})
})

test('degree and isolation are computed', () => {
  const graph = buildGraph(fixture())
  const hub = graph.nodes.find(n => n.id === 'svc:laptop/dsh-web.service')
  assert.ok(hub.degree >= 2, 'service is reached by host, tunnel and endpoint')
  assert.ok(graph.stats.isolated.includes('keyref:laptop/secret.key') === false)
})

test('a proxy in front of a service becomes a hard edge to it', () => {
  // The gate listens on 3080 and forwards to the real app on 3081. Without this
  // edge the app looks like it has no downstream at all.
  const state = fixture({
    ports: [
      { port: 3080, proc: 'node', pid: 2001, unit: 'dsh-gate.service', container: '', listen: '127.0.0.1', inode: '21' },
      { port: 3081, proc: 'node', pid: 1001, unit: 'dsh-web.service', container: '', listen: '127.0.0.1', inode: '11' },
    ],
    services: [
      { id: 'svc:laptop/dsh-gate.service', name: 'dsh-gate.service', kind: 'systemd', state: 'running' },
      { id: 'svc:laptop/dsh-web.service', name: 'dsh-web.service', kind: 'systemd', state: 'running' },
    ],
    proxies: [{
      id: 'proxy:laptop/dsh-gate:3081', host: 'host:laptop',
      name: 'dsh-gate → 127.0.0.1:3081',
      targetHost: '127.0.0.1', targetPort: 3081, frontPort: 3080,
      via: 'config json', source: '/etc/dsh-gate/gate.config.json',
    }],
  })
  const graph = buildGraph(state)
  const e = edge(graph, 'svc:laptop/dsh-gate.service', 'svc:laptop/dsh-web.service', 'proxies_to')
  assert.ok(e, 'the gate must point at the service behind it')
  assert.equal(e.hard, true, 'a parsed proxy target is a fact')
})

test('a proxy pointing at a dead port is reported as a broken link', () => {
  const state = fixture({
    proxies: [{
      id: 'proxy:laptop/dsh-gate:4999', host: 'host:laptop',
      name: 'dsh-gate → 127.0.0.1:4999',
      targetHost: '127.0.0.1', targetPort: 4999, frontPort: 3080,
      via: 'config json', source: '/etc/dsh-gate/gate.config.json',
    }],
  })
  const graph = buildGraph(state)
  assert.ok(graph.stats.warnings.some(w => w.includes('断链') && w.includes('4999')))
})
