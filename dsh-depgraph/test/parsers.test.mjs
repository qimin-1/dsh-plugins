import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseNginxUpstreams, parseNginxServers, parseNginxConf, splitHostPort,
  parseDockerPortBindings, parseDockerName, parseFrpcServer, parseFrpcToml,
} from '../lib/collect.js'

/* ------------------------------ host:port ------------------------------ */

test('splitHostPort reads the forms nginx and frp actually use', () => {
  assert.deepEqual(splitHostPort('127.0.0.1:49823'), { host: '127.0.0.1', port: 49823 })
  assert.deepEqual(splitHostPort('http://127.0.0.1:3081/api'), { host: '127.0.0.1', port: 3081 })
  assert.deepEqual(splitHostPort('backend'), { host: 'backend', port: 80 }, 'a bare name is port 80')
  assert.deepEqual(splitHostPort('[::1]:8080'), { host: '::1', port: 8080 })
  assert.equal(splitHostPort('unix:/run/app.sock'), null, 'a socket is not a tcp target')
  assert.equal(splitHostPort(''), null)
})

/* ------------------------------ upstream ------------------------------ */

test('a named upstream group is resolved into its members', () => {
  const conf = `
upstream api {
    server 127.0.0.1:49823;
    server 127.0.0.1:49824 backup;
}
upstream nothing { }
`
  const groups = parseNginxUpstreams(conf)
  assert.deepEqual(groups.api, [
    { host: '127.0.0.1', port: 49823 },
    { host: '127.0.0.1', port: 49824 },
  ])
  assert.equal(groups.nothing, undefined, 'an empty group is not a target')
})

test('proxy_pass through an upstream group resolves to the real service', () => {
  const conf = `
upstream newapi {
    server 127.0.0.1:51829;
}
server {
    listen 443 ssl;
    server_name api.example.com;
    location / {
        proxy_pass http://newapi;
    }
}
`
  const [srv] = parseNginxServers(conf, parseNginxUpstreams(conf))
  assert.deepEqual(srv.listens, [443])
  assert.deepEqual(srv.names, ['api.example.com'])
  assert.equal(srv.targets.length, 1)
  assert.equal(srv.targets[0].port, 51829, 'not 80: the group name must be followed')
  assert.equal(srv.targets[0].via, 'nginx upstream newapi')
})

test('a vhost keeps the location it proxies to', () => {
  const rows = parseNginxConf(`
server {
  listen 80;
  server_name a.example.com;
  location /api/ { proxy_pass http://127.0.0.1:51829/api/; }
}`)
  assert.deepEqual(rows[0].targets, ['http://127.0.0.1:51829/api'])
  assert.deepEqual(rows[0].listens, ['80'])
})

test('a listen with a bind address still yields the port', () => {
  const [srv] = parseNginxServers(`
server {
  listen 127.0.0.1:8443 ssl;
  server_name x.example.com;
  proxy_pass http://127.0.0.1:9000;
}`)
  assert.deepEqual(srv.listens, [8443])
})

/* ------------------------------ docker ------------------------------ */

test('docker port bindings map host port to container port', () => {
  const hostconfig = JSON.stringify({
    HostConfig: {
      PortBindings: {
        '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8080' }],
        '443/tcp': [{ HostIp: '0.0.0.0', HostPort: '8443' }],
        '9000/tcp': null,
      },
      // next to the bindings lives the container env, which must never be read
      Env: ['API_KEY=sk-not-a-real-value-0123456789abcdef'],
    },
  })
  const rows = parseDockerPortBindings(hostconfig)
  assert.deepEqual(rows, [
    { hostPort: 8080, containerPort: 80 },
    { hostPort: 8443, containerPort: 443 },
  ])
  assert.ok(!JSON.stringify(rows).includes('sk-'), 'env values never leave the parser')
  assert.deepEqual(parseDockerPortBindings('not json'), [])
})

test('a container name is used instead of its volatile id', () => {
  assert.equal(parseDockerName('{"Name":"/new-api"}'), 'new-api')
  assert.equal(parseDockerName('{}'), '')
  assert.equal(parseDockerName('broken'), '')
})

/* ------------------------------ frpc ------------------------------ */

test('the frps endpoint a tunnel dials is read from the file', () => {
  const conf = `
serverAddr = "198.51.100.13"
serverPort = 48656

[[proxies]]
name = "newapi-nb"
type = "tcp"
localPort = 51829
remotePort = 18646
`
  assert.deepEqual(parseFrpcServer(conf), { addr: '198.51.100.13', port: 48656 })
  const [proxy] = parseFrpcToml(conf)
  assert.equal(proxy.name, 'newapi-nb')
  assert.equal(Number(proxy.localPort), 51829, 'the toml reader hands back raw scalars')
})

test('a frpc file without a server block yields an empty endpoint', () => {
  assert.deepEqual(parseFrpcServer('[[proxies]]\nname = "x"\n'), { addr: '', port: 0 })
})
