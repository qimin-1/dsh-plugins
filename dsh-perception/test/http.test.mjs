import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PerceptionStore } from '../lib/store.js'
import { registerPerceptionRoutes } from '../lib/http.js'

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-perception-http-'))
  const store = new PerceptionStore({ dataDir: dir })
  const routes = new Map()
  const ctx = {
    effect(fn) { fn() },
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return async () => {}
        },
      },
    },
  }
  registerPerceptionRoutes(ctx, store, { skeletonMaxNodes: 5000, skeletonBudgetTokens: 20000 })
  const call = async (routePath, method = 'GET', body) => {
    const pathname = routePath.split('?')[0]
    const route = routes.get(pathname)
    assert.ok(route, `route ${routePath} registered`)
    assert.ok(route.methods.includes(method), `${routePath} supports ${method}`)
    const req = new Request(`http://localhost${routePath}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
    const res = await route.fetch(req)
    return { status: res.status, json: await res.json() }
  }
  return { store, routes, call }
}

test('registers all UI routes', () => {
  const { routes } = setup()
  for (const p of ['/api/perception/tree', '/api/perception/node', '/api/perception/search', '/api/perception/archive', '/api/perception/delete', '/api/perception/restore', '/api/perception/purge']) {
    assert.ok(routes.has(p), `missing ${p}`)
  }
})

test('tree / create / update / move / delete / archive / restore / purge', async () => {
  const { call, store } = setup()
  const tree = await call('/api/perception/tree')
  assert.equal(tree.status, 200)
  assert.ok(tree.json.frameworkId > 0)
  assert.equal(tree.json.stats.nodeCount, 1)

  const created = await call('/api/perception/node', 'POST', { op: 'create', parent: 0, title: 'apps', content: '' })
  assert.equal(created.status, 200)
  const rootId = created.json.node.id

  const child = await call('/api/perception/node', 'POST', { op: 'create', parent: rootId, title: 'WX', content: '- type: object' })
  assert.equal(child.status, 200)
  assert.equal(child.json.node.path, 'apps / WX')

  const updated = await call('/api/perception/node', 'POST', { op: 'update', id: child.json.node.id, content: '- type: object\n- summary: ok' })
  assert.equal(updated.status, 200)
  assert.match(updated.json.node.content, /summary/)

  const moved = await call('/api/perception/node', 'POST', { op: 'move', id: child.json.node.id, parent: 0 })
  assert.equal(moved.status, 200)
  assert.equal(moved.json.node.parentId, 0)

  const deleted = await call('/api/perception/delete', 'POST', { id: rootId })
  assert.equal(deleted.status, 200)
  assert.equal(deleted.json.count, 1)

  const archive = await call('/api/perception/archive')
  assert.equal(archive.json.total, 1)

  const restored = await call('/api/perception/restore', 'POST', { archiveId: deleted.json.archiveId })
  assert.equal(restored.status, 200)
  assert.equal(restored.json.restored, 1)

  const restoredNode = store.list().find(n => n.title === 'apps')
  await call('/api/perception/delete', 'POST', { id: restoredNode.id })
  const archive2 = await call('/api/perception/archive')
  const row = archive2.json.rows[0]

  const badPurge = await call('/api/perception/purge', 'POST', { archiveId: row.id, confirm: 'delete' })
  assert.equal(badPurge.status, 400)

  const purged = await call('/api/perception/purge', 'POST', { archiveId: row.id, confirm: '删除' })
  assert.equal(purged.status, 200)
  assert.equal(store.listArchive().total, 0)
})

test('search route finds content', async () => {
  const { call } = setup()
  await call('/api/perception/node', 'POST', { op: 'create', parent: 0, title: 'Morgan', content: '- type: object\n- summary: college friend' })
  const res = await call(`/api/perception/search?q=${encodeURIComponent('college friend')}`)
  assert.equal(res.status, 200)
  assert.ok(res.json.results.some(r => r.title === 'Morgan'))
})
