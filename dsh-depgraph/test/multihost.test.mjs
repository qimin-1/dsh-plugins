import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGraph } from '../lib/graph.js'

const edge = (graph, from, to, type) => graph.edges.find(e => e.from === from && e.to === to && (!type || e.type === type))
const node = (graph, id) => graph.nodes.find(n => n.id === id)

function machine(overrides = {}) {
  return {
    scannedAt: 1770000000000,
    host: { hostname: 'laptop', alias: 'lan105', os: 'Ubuntu', kernel: '6.8', cpu: '', cores: 0, memGB: 0, diskPct: 0, uptime: '' },
    ports: [],
    containers: [],
    services: [],
    tunnels: [],
    agents: [],
    domains: [],
    certs: [],
    keyRefs: [],
    proxies: [],
    sshHosts: [],
    reachability: [],
    warnings: [],
    ...overrides,
  }
}

/* --------------------------- nginx as a hop --------------------------- */

test('nginx upstream resolution becomes a service-to-service edge', () => {
  // api.example.com → nginx :443 → new-api :51829. Two hops, both facts.
  const state = machine({
    ports: [
      { port: 443, proc: 'nginx', pid: 10, unit: 'nginx.service', container: '', addr: '*', uid: 0 },
      { port: 51829, proc: 'new-api', pid: 20, unit: 'new-api.service', container: '', addr: '*', uid: 1000 },
    ],
    services: [
      { id: 'svc:laptop/nginx.service', name: 'nginx.service', kind: 'systemd', state: 'running' },
      { id: 'svc:laptop/new-api.service', name: 'new-api.service', kind: 'systemd', state: 'running' },
    ],
    domains: [{
      id: 'domain:api.example.com', fqdn: 'api.example.com', host: 'host:laptop',
      source: '/etc/nginx/sites-enabled/api', targets: ['http://127.0.0.1:51829'], listens: ['443'],
    }],
    proxies: [{
      id: 'proxy:laptop/nginx-443-51829', host: 'host:laptop',
      name: 'nginx :443 → 127.0.0.1:51829',
      targetHost: '127.0.0.1', targetPort: 51829, frontPort: 443,
      via: 'nginx upstream newapi', source: '/etc/nginx/sites-enabled/api',
    }],
  })
  const g = buildGraph(state)
  const domainEdge = edge(g, 'domain:api.example.com', 'svc:laptop/new-api.service', 'routes_to')
  assert.ok(domainEdge, 'the vhost must reach past the port into the service')
  assert.equal(domainEdge.hard, true)

  const hop = edge(g, 'svc:laptop/nginx.service', 'svc:laptop/new-api.service', 'proxies_to')
  assert.ok(hop, 'nginx is a proxy hop, not an endpoint')
  assert.equal(hop.hard, true)
  assert.ok(hop.evidence.includes('nginx upstream'))

  const served = edge(g, 'domain:api.example.com', 'svc:laptop/nginx.service', 'served_by')
  assert.ok(served, 'the vhost is served on :443, so nginx going down takes it down')
  assert.equal(served.hard, true)
})

/* ------------------------------ docker ------------------------------ */

test('a published container port belongs to the container, not to docker-proxy', () => {
  const state = machine({
    containers: [{
      cid: 'abc123def456', name: 'new-api',
      containerPorts: [3000],
      published: [{ hostPort: 51829, containerPort: 3000 }],
      metaReadable: true,
    }],
    ports: [{ port: 51829, proc: 'docker-proxy', pid: 30, unit: '', container: '', addr: '*', uid: 0 }],
    services: [{
      id: 'svc:laptop/docker-new-api', name: 'docker-new-api', kind: 'docker',
      containerId: 'abc123def456', state: 'running',
      containerPorts: [3000], published: [{ hostPort: 51829, containerPort: 3000 }],
    }],
    tunnels: [{
      id: 'tunnel:laptop/frpc#newapi', name: 'newapi', type: 'tcp', localIP: '127.0.0.1',
      localPort: 51829, remotePort: 18646, domains: [], source: 'x',
    }],
  })
  const g = buildGraph(state)
  const route = edge(g, 'tunnel:laptop/frpc#newapi', 'svc:laptop/docker-new-api', 'routes_to')
  assert.ok(route, 'the tunnel reaches the container, not the proxy process')
  assert.equal(route.hard, true)
  assert.ok(!g.nodes.some(n => n.id.includes('docker-proxy')), 'no anonymous docker-proxy service node')

  const container = node(g, 'svc:laptop/docker-new-api')
  assert.deepEqual(container.attrs.publishedPorts, [51829])
  assert.deepEqual(container.attrs.containerPorts, [3000])
})

test('a container with no visible socket still exists as a service', () => {
  const state = machine({
    containers: [{ cid: 'ffff00001111', name: 'redis', containerPorts: [], published: [{ hostPort: 6379, containerPort: 6379 }], metaReadable: true }],
    services: [{ id: 'svc:laptop/docker-redis', name: 'docker-redis', kind: 'docker', containerId: 'ffff00001111', state: 'running', published: [{ hostPort: 6379, containerPort: 6379 }] }],
  })
  const g = buildGraph(state)
  const redis = node(g, 'svc:laptop/docker-redis')
  assert.ok(redis, 'the container is a fact even when its listener is not visible')
  assert.ok(edge(g, 'svc:laptop/docker-redis', 'host:laptop', 'runs_on'))
})

/* -------------------------- cross-machine -------------------------- */

test('a tunnel gets a hard edge to the relay host it dials', () => {
  const state = machine({
    sshHosts: [{ alias: 'ali245', hostname: '198.51.100.13', port: 22 }],
    ports: [{ port: 51829, proc: 'new-api', pid: 20, unit: 'new-api.service', container: '', addr: '*', uid: 1000 }],
    services: [{ id: 'svc:laptop/new-api.service', name: 'new-api.service', kind: 'systemd', state: 'running' }],
    tunnels: [{
      id: 'tunnel:laptop/frpc#newapi', name: 'newapi', type: 'tcp', localIP: '127.0.0.1',
      localPort: 51829, remotePort: 18646, domains: [], source: 'x',
      serverAddr: '198.51.100.13', serverPort: 48656,
    }],
  })
  const g = buildGraph(state)
  const e = edge(g, 'tunnel:laptop/frpc#newapi', 'host:ali245', 'tunnels_via')
  assert.ok(e, 'the relay is a machine, and the tunnel depends on it')
  assert.equal(e.hard, true)
  assert.ok(e.evidence.includes('serverAddr'))
})

test('a relay we have no ssh alias for still becomes a host node', () => {
  const state = machine({
    tunnels: [{
      id: 'tunnel:laptop/frpc#x', name: 'x', type: 'tcp', localIP: '127.0.0.1',
      localPort: 1, remotePort: 2, domains: [], source: 'x',
      serverAddr: '203.0.113.9', serverPort: 7000,
    }],
  })
  const g = buildGraph(state)
  const relay = node(g, 'host:203.0.113.9')
  assert.ok(relay)
  assert.equal(relay.attrs.status, 'external')
  assert.ok(edge(g, 'tunnel:laptop/frpc#x', 'host:203.0.113.9', 'tunnels_via'))
  assert.ok(!g.stats.isolated.includes('host:203.0.113.9'), 'an external relay is not an orphan')
})

test('a remote scan becomes real nodes under its ssh alias', () => {
  const state = machine({
    remotes: [{
      scannedAt: 1770000000000,
      host: { hostname: 'vm-example-01', alias: 'jdcloud', addr: '203.0.113.12', status: 'remote', os: 'Ubuntu', kernel: '6.8' },
      addr: '203.0.113.12',
      ports: [{ port: 443, addr: '*', uid: 0, proc: '', pid: 0, unit: '', container: '' }],
      containers: [],
      services: [],
      tunnels: [{
        id: 'tunnel:vm-example-01/kefu', name: 'kefu', type: 'tcp', localIP: '127.0.0.1',
        localPort: 443, remotePort: 31574, domains: ['kefu.example.com'], source: '/etc/frpc.toml',
      }],
      agents: [], domains: [], certs: [], keyRefs: [], proxies: [], warnings: [],
    }],
  })
  const g = buildGraph(state)
  const host = node(g, 'host:jdcloud')
  assert.ok(host, 'a machine that answered is a first-class host, named the way the user names it')
  assert.equal(host.attrs.status, 'remote')
  assert.equal(host.attrs.hostname, 'vm-example-01')
  assert.equal(g.stats.remoteScanned, 1)
  assert.ok(edge(g, 'tunnel:vm-example-01/kefu', 'port:vm-example-01/443', 'routes_to'))
  assert.ok(edge(g, 'domain:kefu.example.com', 'tunnel:vm-example-01/kefu', 'routes_to'))
})

test('an agent bound to a scanned remote host lands on that host', () => {
  const state = machine({
    sshHosts: [{ alias: 'jdcloud', hostname: '203.0.113.12', port: 22 }],
    agents: [{
      id: 'agent:laptop/zcode', name: 'zcode', kind: 'cli', host: 'host:laptop',
      configPath: '~/.zcode/cli/config.json',
      baseUrls: ['https://203.0.113.12/v1'], models: ['m'], keyRef: '',
    }],
  })
  const g = buildGraph(state)
  const e = edge(g, 'endpoint:https://203.0.113.12/v1', 'host:jdcloud', 'routes_to')
  assert.ok(e, 'the endpoint resolves to the machine we scan, not to a guessed domain')
  assert.equal(e.hard, false, 'we know the host, not that this port answers')
})

test('a machine that is off on purpose is not counted with the dead ones', () => {
  // The desktop is switched off most of the day. Its relationships are real, so
  // it belongs in the graph; its silence is normal, so it must not be filed next
  // to hosts that are genuinely down.
  const state = machine({
    sshHosts: [
      { alias: 'hk', hostname: '198.51.100.14', port: 22 },
      { alias: 'desktop', hostname: '192.168.0.104', port: 22, intermittent: true },
    ],
    reachability: [
      { alias: 'hk', host: '198.51.100.14', port: 22, reachable: true },
      { alias: 'desktop', host: '192.168.0.104', port: 22, reachable: false, intermittent: true },
    ],
  })
  const g = buildGraph(state)
  assert.deepEqual(g.stats.offline, [], 'a scheduled-off machine is not an outage')
  assert.deepEqual(g.stats.intermittentOffline, ['desktop'])
  const node_ = node(g, 'host:desktop')
  assert.equal(node_.attrs.intermittent, true)
  assert.equal(node_.attrs.status, 'unreachable')
  assert.deepEqual(node(g, 'host:laptop').attrs.intermittentHosts, ['desktop'])
})
