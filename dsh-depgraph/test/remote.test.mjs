import test from 'node:test'
import assert from 'node:assert/strict'
import { splitRemoteBlob, parseRemoteScan, scanRemotes, fetchRemoteFacts, remoteArgs, parseSocketOwners, parseSsNames, unitFromCgroup, containerFromCgroup, parseDockerPs, parseProcessList, processNames } from '../lib/remote.js'

const BLOB = `@@hostname
vm-example-01
@@os
PRETTY_NAME="Ubuntu 24.04.1 LTS"
@@kernel
6.8.0-53-generic
@@uptime
123456.78 900000.00
@@tcp
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:01BB 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 111 1 0
   1: 0100007F:0BB9 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222 1 0
@@file /etc/frpc.toml
serverAddr = "198.51.100.13"
serverPort = 48656

[[proxies]]
name = "kefu"
type = "tcp"
localPort = 3001
remotePort = 31574
@@file /etc/nginx/sites-enabled/kefu
upstream kefuapp {
    server 127.0.0.1:3001;
}
server {
    listen 443 ssl;
    server_name kefu.example.com;
    location / { proxy_pass http://kefuapp; }
}
@@file /etc/systemd/system/kefu.service
[Service]
WorkingDirectory=/opt/kefu
ExecStart=/usr/bin/node server.js --listen 3001
@@done
`

/* ------------------------------ parsing ------------------------------ */

const OWNED_BLOB = `@@hostname
vps
@@tcp
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:01BB 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 111 1 0
   1: 0100007F:0BB9 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222 1 0
@@ss
LISTEN 0      128            [::]:443              [::]:*    users:(("nginx",pid=1,fd=6),("nginx",pid=2,fd=6))
LISTEN 0 4096 127.0.0.1:3001 0.0.0.0:*
@@sock
1 111
77 222
@@cgroup
1 0::/system.slice/nginx.service;
77 0::/system.slice/docker-abcdef1234567890.scope;
@@docker
abcdef1234567890|anythingllm|mintplexlabs/anythingllm:latest|0.0.0.0:3001->3001/tcp
@@done
`

test('a socket is traced back to the unit or container that owns it', () => {
  // inode → pid → cgroup, the three hops that turn "port 443" into "nginx".
  const owners = parseSocketOwners('1 111\n77 222\n99 111\n')
  assert.equal(owners.get('111'), 1, 'the lowest pid wins when several share a socket')
  assert.equal(owners.get('222'), 77)

  assert.deepEqual([...parseSsNames('LISTEN 0 128 [::]:443 [::]:* users:(("nginx",pid=2,fd=6))').entries()], [[443, 'nginx']])
  assert.equal(unitFromCgroup('0::/system.slice/nginx.service;'), 'nginx')
  assert.equal(unitFromCgroup('0::/user.slice/user-1000.slice/app.slice/x@1.service;'), 'x@1')
  assert.equal(unitFromCgroup('0::/init.scope;'), '')
  assert.equal(containerFromCgroup('0::/system.slice/docker-abcdef1234567890.scope;'), 'abcdef123456')
  assert.equal(containerFromCgroup('0::/system.slice/frps.service;'), '')
})

test('a remote host gets named services, not anonymous ports', () => {
  const state = parseRemoteScan('vps', OWNED_BLOB, { addr: '10.0.0.9' })
  const nginx = state.ports.find(p => p.port === 443)
  const app = state.ports.find(p => p.port === 3001)
  assert.equal(nginx.unit, 'nginx')
  assert.equal(nginx.proc, 'nginx')
  assert.equal(app.container, 'abcdef123456')
  assert.equal(app.unit, '', 'a listener inside a container belongs to the container')
  const names = state.services.map(s => s.name)
  assert.ok(names.includes('nginx'), names.join(','))
  assert.ok(names.includes('docker-anythingllm'), names.join(','))
  assert.deepEqual(
    state.containers.find(c => c.cid === 'abcdef123456').published,
    [{ hostPort: 3001, containerPort: 3001 }],
  )
})

test('docker ps rows are parsed without any container env', () => {
  const rows = parseDockerPs('abcdef1234567890|kefu|img:1|0.0.0.0:8080->80/tcp, :::8080->80/tcp\nnot-a-container|nope||\n')
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].containerPorts, [80])
  assert.deepEqual(rows[0].published, [{ hostPort: 8080, containerPort: 80 }])
})

test('a remote certificate becomes a dated node, and a key file never does', () => {
  const blob = `@@hostname
relayB-relay
@@file /etc/nginx/ssl/example.com.crt
-----BEGIN CERTIFICATE-----
MIIB
-----END CERTIFICATE-----
@@file /etc/letsencrypt/live/ds.example.net/cert.pem
-----BEGIN CERTIFICATE-----
MIIB
-----END CERTIFICATE-----
@@file /etc/letsencrypt/live/ds.example.net/privkey.pem
-----BEGIN PRIVATE KEY-----
NEVER-READ
-----END PRIVATE KEY-----
@@file /root/.acme.sh/1.example.com_ecc/1.example.com.cer
-----BEGIN CERTIFICATE-----
MIIB
-----END CERTIFICATE-----
@@file /root/.acme.sh/1.example.com_ecc/ca.cer
-----BEGIN CERTIFICATE-----
MIIB
-----END CERTIFICATE-----
@@done
`
  const state = parseRemoteScan('relayB', blob)
  assert.deepEqual(
    state.certs.map(c => c.name).sort(),
    ['1.example.com', 'ds.example.net', 'example.com'],
    'ca.cer is an intermediate, not a site',
  )
  for (const c of state.certs) {
    assert.equal(c.host, 'host:relayB-relay')
    assert.ok(c.id.startsWith('cert:relayB-relay/'), 'the id says which machine holds this copy')
    assert.equal(c.expiresInDays, null, 'a body that will not parse is undated, not wrong')
  }
  assert.ok(!JSON.stringify(state).includes('NEVER-READ'), 'no key material reaches the state')
})

test('a deployed unit that listens on nothing still becomes a service', () => {
  const blob = `@@hostname
nb
@@tcp
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 111 1 0
@@sock
4242 111
@@cgroup
4242 0::/system.slice/nginx.service
@@units
  nginx.service loaded active running A high performance web server
  xianyu-frpc.service loaded active running 闲鱼隧道
  backup.service loaded inactive dead 每日备份
@@file /etc/systemd/system/nginx.service
[Service]
ExecStart=/usr/sbin/nginx
@@file /etc/systemd/system/xianyu-frpc.service
[Service]
ExecStart=/usr/local/bin/frpc -c /home/user/frpc.toml
@@file /etc/systemd/system/backup.service
[Service]
ExecStart=/usr/local/bin/backup.sh
@@done
`
  const state = parseRemoteScan('nb', blob)
  const byName = new Map(state.services.map(s => [s.name, s]))
  assert.equal(byName.get('nginx').state, 'running')
  assert.equal(state.services.filter(s => s.name === 'nginx').length, 1, 'a unit that listens is not added twice')
  assert.equal(byName.get('xianyu-frpc').state, 'running')
  assert.equal(byName.get('xianyu-frpc').desc, '闲鱼隧道')
  assert.equal(byName.get('backup').state, 'stopped', 'deployed but not running is a fact worth keeping')
})

test('the delimited blob splits into machine facts and per-file text', () => {
  const { sections, files } = splitRemoteBlob(BLOB)
  assert.equal(sections.hostname.trim(), 'vm-example-01')
  assert.ok(sections.os.includes('Ubuntu'))
  assert.ok(Object.keys(files).includes('/etc/frpc.toml'))
  assert.ok(Object.keys(files).includes('/etc/nginx/sites-enabled/kefu'))
  assert.equal(sections.done.trim(), '')
})

test('a remote blob becomes the same shape a local scan produces', () => {
  const state = parseRemoteScan('vmB', BLOB, { addr: '203.0.113.12' })
  assert.equal(state.host.alias, 'vmB')
  assert.equal(state.host.hostname, 'vm-example-01')
  assert.equal(state.remote, true)
  assert.deepEqual(state.ports.map(p => p.port), [443, 3001], 'only LISTEN sockets, both families')
  assert.ok(state.host.uptime.startsWith('1d'), 'uptime is rendered like the local one')

  const tunnel = state.tunnels.find(t => t.name === 'kefu')
  assert.ok(tunnel)
  assert.equal(tunnel.localPort, 3001)
  assert.equal(tunnel.serverAddr, '198.51.100.13', 'the relay endpoint travels with the tunnel')

  const domain = state.domains.find(d => d.fqdn === 'kefu.example.com')
  assert.deepEqual(domain.targets, ['http://127.0.0.1:3001'], 'the upstream group was resolved')

  const proxy = state.proxies.find(p => p.frontPort === 443)
  assert.ok(proxy)
  assert.equal(proxy.targetPort, 3001)
  assert.equal(proxy.via, 'nginx upstream kefuapp')
})

test('a remote scan is honest about what it could not read', () => {
  const state = parseRemoteScan('vmB', BLOB)
  assert.equal(state.warnings.length, 1, 'one summary line, not one per unit')
  assert.ok(state.warnings[0].includes('工作目录'))
  assert.ok(state.warnings[0].includes('kefu.service'), 'the unit is still named')
})

test('a truncated blob yields a usable, near-empty state', () => {
  const state = parseRemoteScan('dead', '@@hostname\nbox\n')
  assert.equal(state.host.hostname, 'box')
  // No section at all reads the same as a hidden table: the one thing proven is
  // the ssh port this scan is talking over, so that is all that is claimed.
  assert.deepEqual(state.ports.map(p => p.port), [22])
  assert.equal(state.host.socketTable, 'unavailable')
  assert.equal(state.host.os, '')
})

/* --------------------------- degradation --------------------------- */

test('a machine that is off is recorded as unreachable, never as an error', async () => {
  const hosts = [{ alias: 'main', hostname: '203.0.113.11', port: 38031 }]
  const out = await scanRemotes(hosts, { probe: async () => false })
  assert.equal(out.states.length, 0)
  assert.equal(out.status.length, 1)
  assert.equal(out.status[0].alias, 'main')
  assert.equal(out.status[0].status, 'unreachable')
})

test('a probe that throws does not take the scan down with it', async () => {
  const hosts = [{ alias: 'weird', hostname: '10.0.0.1', port: 22 }]
  const out = await scanRemotes(hosts, { probe: async () => { throw new Error('boom') } })
  assert.equal(out.states.length, 0)
  assert.equal(out.status[0].status, 'unreachable')
})

test('an alias that is not a plain host name is refused before any spawn', async () => {
  const out = await fetchRemoteFacts('-oProxyCommand=touch /tmp/pwned')
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'bad-alias')
  const spaced = await fetchRemoteFacts('host; rm -rf /')
  assert.equal(spaced.reason, 'bad-alias')
})

test('the host allowlist and the cap are honoured', async () => {
  const hosts = [
    { alias: 'a', hostname: '10.0.0.1', port: 22 },
    { alias: 'b', hostname: '10.0.0.2', port: 22 },
  ]
  const out = await scanRemotes(hosts, { probe: async () => false, hosts: ['b'] })
  assert.deepEqual(out.status.map(r => r.alias), ['b'])
  const capped = await scanRemotes(hosts, { probe: async () => false, maxHosts: 1 })
  assert.equal(capped.status.length, 1)
})

test('the local windows host is not scanned over ssh', async () => {
  const out = await scanRemotes([{ alias: 'win', hostname: '192.0.2.11', port: 22 }], { probe: async () => true })
  assert.equal(out.status.length, 0)
})

test('an alias that points at this machine is not scanned as a remote', async () => {
  // Scanning ourselves over ssh returns a duplicate host node carrying a second
  // copy of every local service.
  const byAddr = await scanRemotes(
    [{ alias: 'laptopA', hostname: '192.0.2.12', port: 22 }],
    { probe: async () => true, selfHosts: ['192.0.2.12'] },
  )
  assert.equal(byAddr.status.length, 0)
  const byName = await scanRemotes(
    [{ alias: 'me', hostname: 'box.lan', port: 22 }],
    { probe: async () => true, selfHosts: ['box.lan'] },
  )
  assert.equal(byName.status.length, 0)
})

test('the budget goes to the machines that answer, not the first ones in the file', async () => {
  const hosts = [
    { alias: 'dead1', hostname: '10.0.0.1', port: 22 },
    { alias: 'dead2', hostname: '10.0.0.2', port: 22 },
    { alias: 'live', hostname: '10.0.0.3', port: 22 },
  ]
  const out = await scanRemotes(hosts, {
    maxHosts: 1,
    probe: async host => host === '10.0.0.3',
    // no real ssh here: the point is that the live host was attempted at all
    sshBinary: 'depgraph-definitely-not-a-real-ssh-binary',
  })
  assert.deepEqual(out.status.map(r => r.alias), ['live'])
  assert.notEqual(out.status[0].status, 'unreachable')
})

test('a host known only by address is never turned into an ssh session', async () => {
  // `ssh desktop` has no Host block to resolve, so attempting it is pure noise.
  const out = await scanRemotes(
    [{ alias: 'desktop', hostname: '192.0.2.11', port: 22, fromProfile: true }],
    { probe: async () => true, sshBinary: 'depgraph-definitely-not-a-real-ssh-binary' },
  )
  assert.deepEqual(out.status, [])
})

test('ps rows become a process list with the plumbing left out', () => {
  const rows = parseProcessList([
    '  PID COMMAND',
    '11105 /data/data/com.termux/files/usr/bin/sshd -D',
    '11200 node /data/data/com.termux/files/home/server.js',
    '403 bash -c echo "@@ps"; ps -A -o pid,args',
    '404 ps -A -o pid,args',
    '405 grep LISTEN',
    '    ',
  ].join('\n'))
  assert.deepEqual(rows.map(r => r.pid), [11105, 11200, 403, 404, 405])
  assert.deepEqual(processNames(rows), ['sshd', 'node'], 'the scanner own helpers and the @@ marker line are dropped')
})

test('a phone that hides its socket table still reports what runs, and admits it', () => {
  const blob = `@@hostname
phone
@@kernel
5.15.178-android13
@@tcp
@@ss
netstat: no support for \`AF INET (tcp)' on this system.
@@ps
11105 /data/data/com.termux/files/usr/bin/sshd -D
11200 node server.js
@@done`
  const state = parseRemoteScan('phone', blob, { addr: '192.0.2.13', port: 8022 })
  assert.equal(state.host.socketTable, 'unavailable')
  assert.equal(state.host.processCount, 2)
  assert.deepEqual(state.host.processes, ['sshd', 'node'])
  const ssh = state.ports.find(p => p.port === 8022)
  assert.ok(ssh, 'the ssh port this session is proving exists is kept')
  assert.equal(ssh.proc, 'sshd')
  assert.equal(state.ports.length, 1, 'no invented listeners beyond the proven one')
  assert.ok(state.warnings.some(w => /连接表/.test(w)), state.warnings.join(' | '))
})

test('a per-host scan identity adds -l/-i without touching the normal alias', () => {
  const plain = remoteArgs('laptopA', { sshConfig: '/tmp/ssh_config' })
  assert.ok(!plain.includes('-l'), 'no login override by default')
  assert.equal(plain[plain.length - 2], 'laptopA')

  const args = remoteArgs('laptopA', {
    sshConfig: '/tmp/ssh_config',
    overrides: { laptopA: { user: 'root', identityFile: '/home/u/.ssh/id_yaos' } },
  })
  const at = args.indexOf('-l')
  assert.ok(at > 0)
  assert.equal(args[at + 1], 'root')
  const ik = args.indexOf('-i')
  assert.equal(args[ik + 1], '/home/u/.ssh/id_yaos')
  // The alias is still the target; the override changes identity only.
  assert.equal(args[args.length - 2], 'laptopA')

  // A hostile value is dropped rather than passed to ssh.
  const bad = remoteArgs('laptopA', {
    overrides: { laptopA: { user: 'root; rm -rf /', identityFile: '/x\n/y' } },
  })
  assert.ok(!bad.includes('-l'))
  assert.ok(!bad.includes('-i'))
})
