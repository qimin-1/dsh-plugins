/**
 * Contract tests for the host wiring.
 *
 * These exist because the first version shipped a working implementation with a
 * broken registration: the routes were written correctly, `registerMemoryRoutes`
 * was called, and every path still answered 404. The cause was one word missing
 * from `inject` — `connection` — and the guard that skipped the routes did so
 * without a log line. A test can read the declaration; a live 404 cannot.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, inject, DEFAULT_CONFIG, resolveTarget } from '../lib/index.js'
import { MemoryStore } from '../lib/store.js'

function makeCtx(overrides = {}) {
  const registered = { sections: [], tools: [], handlers: {}, routes: [], effects: [] }
  // The route table lives on the connection and is keyed by path, exactly as
  // the host does it — including throwing on a duplicate. A fake that accepts
  // everything would pass a test the real host fails.
  const table = new Map()
  const services = {
    agents: undefined,
    llm: undefined,
    connection: {
      fetch: {
        register: (route) => {
          if (table.has(route.path)) {
            throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} is already registered`)
          }
          table.set(route.path, route)
          registered.routes.push(route)
          return () => { table.delete(route.path) }
        },
      },
    },
    logger: { warn() {}, info() {}, error() {} },
    ...overrides,
  }
  const ctx = {
    effect: (fn) => {
      registered.effects.push(fn)
      if (typeof fn !== 'function') return undefined
      const result = fn()
      // The host accepts a disposer, a promise of one, or an iterable yielding
      // disposers (a generator effect registers each as it is produced). The
      // plugin uses the generator form, so the fake has to understand it or the
      // tests would pass on a shape the host rejects.
      if (result && typeof result[Symbol.iterator] === 'function' && typeof result !== 'function') {
        const disposers = []
        for (const d of result) disposers.push(d)
        return () => { for (const d of disposers) void d() }
      }
      return result
    },
    get: (name) => services[name],
    systemPrompt: { section: (s) => { registered.sections.push(s); return () => {} } },
    tools: { register: (t) => { registered.tools.push(t); return () => {} } },
    on: (evt, fn) => { registered.handlers[evt] = fn; return () => {} },
    logger: services.logger,
  }
  return { ctx, registered, services, table }
}

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-wiring-'))

test('the plugin declares connection, which is what makes the routes reachable', () => {
  // Without this declaration ctx.get('connection') is undefined during apply(),
  // the route registration returns early, and /api/memory/* answers 404 while
  // the source looks correct.
  assert.ok(inject.includes('connection'), 'connection must be injected')
  assert.ok(inject.includes('tools'))
  assert.ok(inject.includes('systemPrompt'))
  // The same failure one layer down: `ctx.get('agentDefaultModel')` is undefined
  // unless the name is declared, and a background run with no route fails every
  // session with "no route" while the source looks right.
  assert.ok(inject.includes('agentDefaultModel'), 'the default model must be injectable')
})

test('a second apply on the same connection keeps every route alive', () => {
  // `patchReload: "live"` applies the bundle patch again without unloading the
  // plugin. This is the failure that cost three deploys: the second pass hit a
  // duplicate on the third route, the throw was swallowed, and the panel showed
  // a working list with dead buttons.
  //
  // The rule now: the first apply on a connection owns the table; a later apply
  // on the same connection is a no-op that reports reuse.
  const first = makeCtx()
  const r1 = apply(first.ctx, { dataDir: tmpdir(), routes: true })
  assert.equal(first.table.size, 11, 'the first pass registers all eleven')

  const second = makeCtx()
  second.ctx.get = (name) => (name === 'connection' ? first.services.connection : undefined)
  apply(second.ctx, { dataDir: tmpdir(), routes: true })

  assert.equal(first.table.size, 11, 'the route table is unchanged and complete')
  assert.equal(second.table.size, 0, 'the second pass added nothing and threw nothing')
  assert.ok(r1.store, 'apply still hands back its store')
})

test('a fresh connection starts clean', () => {
  // The claim must belong to the connection, not to the process: a new host
  // instance has its own empty route table and must be allowed to fill it.
  const a = makeCtx()
  apply(a.ctx, { dataDir: tmpdir(), routes: true })
  assert.ok(a.registered.routes.length >= 11)

  const b = makeCtx()
  apply(b.ctx, { dataDir: tmpdir(), routes: true })
  assert.ok(b.registered.routes.length >= 11, 'an independent connection registers independently')
})

test('apply registers every route the panel needs', () => {
  const { ctx, registered } = makeCtx()
  apply(ctx, { dataDir: tmpdir(), routes: true })
  // `entries` is two routes: GET reads, POST creates. That is intentional — the
  // path names the resource, the verb names the operation.
  const seen = registered.routes.map((r) => `${r.methods.join(',')} ${r.path}`).sort()
  assert.deepEqual(seen, [
    'GET /api/memory/entities',
    'GET /api/memory/entries',
    'GET /api/memory/status',
    'POST /api/memory/consolidate',
    'POST /api/memory/create',
    'POST /api/memory/entity/remove',
    'POST /api/memory/entity/update',
    'POST /api/memory/merge',
    'POST /api/memory/remove',
    'POST /api/memory/sweep',
    'POST /api/memory/update',
  ])
  for (const route of registered.routes) {
    assert.equal(typeof route.fetch, 'function', `${route.path} needs a fetch handler`)
    assert.ok(Array.isArray(route.methods) && route.methods.length > 0, `${route.path} needs methods`)
  }
})

test('routes can be turned off without taking the rest of the plugin down', () => {
  const { ctx, registered } = makeCtx()
  apply(ctx, { dataDir: tmpdir(), routes: false })
  assert.deepEqual(registered.routes, [])
  assert.equal(registered.sections.length, 1, 'the prompt section still registers')
  assert.equal(registered.tools.length, 1, 'the tool still registers')
})

test('a missing connection warns instead of failing silently', () => {
  const warnings = []
  const { ctx } = makeCtx({
    connection: undefined,
    logger: { warn: (msg) => warnings.push(String(msg)) },
  })
  apply(ctx, { dataDir: tmpdir() })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /connection/)
  assert.match(warnings[0], /404/)
})

test('the status route reports the last run from disk', async () => {
  const dir = tmpdir()
  const { ctx, registered } = makeCtx()
  apply(ctx, { dataDir: dir })

  // A store write is what the service does after a run; emulate the landing.
  new MemoryStore({ dataDir: dir }).recordRun({ sessionId: 's-1', ok: true, hadAnswer: true })

  const status = registered.routes.find((r) => r.path === '/api/memory/status')
  const body = await (await status.fetch({})).json()
  assert.equal(body.ok, true)
  assert.equal(body.lastConsolidation.sessionId, 's-1')
  assert.equal(body.lastConsolidation.hadAnswer, true)
})

test('the entries route never exposes anything but reading', async () => {
  const dir = tmpdir()
  const { ctx, registered } = makeCtx()
  const { store } = apply(ctx, { dataDir: dir })
  store.add({ content: '用户偏好简短回复', dim: '偏好' })

  const read = registered.routes.find((r) => r.path === '/api/memory/entries' && r.methods.includes('GET'))
  assert.deepEqual(read.methods, ['GET'], 'a write verb on the read route would be a second write path')
  const body = await (await read.fetch({})).json()
  assert.equal(body.entries.length, 1)
  assert.equal(body.entries[0].content, '用户偏好简短回复')
  assert.equal(typeof body.entries[0].score, 'number', 'the panel sorts by the same score the prompt does')
})

/* ----------------------------- panel write paths ---------------------------- */

const route = (registered, path, method) =>
  registered.routes.find((r) => r.path === path && r.methods.includes(method))

const post = (handler, payload) =>
  handler.fetch({ json: async () => payload })

test('the panel can create an entry through the same store method the tool uses', async () => {
  const { ctx, registered } = makeCtx()
  const { store } = apply(ctx, { dataDir: tmpdir() })
  const create = route(registered, '/api/memory/create', 'POST')

  const res = await post(create, { content: '用户的笔记本是 Ubuntu 26.04', dim: '环境' })
  const body = await res.json()
  assert.equal(body.ok, true)
  assert.equal(store.all().length, 1)
  assert.equal(store.all()[0].source, 'panel', 'provenance says who wrote it')
  assert.equal(store.all()[0].dim, '环境')
})

test('the panel cannot create an empty entry', async () => {
  const { ctx, registered } = makeCtx()
  const { store } = apply(ctx, { dataDir: tmpdir() })
  const create = route(registered, '/api/memory/create', 'POST')
  const res = await post(create, { content: '   ' })
  assert.equal(res.status, 400)
  assert.equal(store.all().length, 0)
})

test('the panel cannot rewrite a correction, matching the store', async () => {
  // A panel that offers an edit the server will reject is worse than one that
  // explains why there is no edit.
  const { ctx, registered } = makeCtx()
  const { store } = apply(ctx, { dataDir: tmpdir() })
  const entry = store.add({ content: '不要自动加记忆', dim: '纠正' })
  const update = route(registered, '/api/memory/update', 'POST')
  const res = await post(update, { id: entry.id, content: '改写过的纠正' })
  const body = await res.json()
  assert.equal(body.ok, false)
  assert.match(body.error, /append-only/)
  assert.equal(store.get(entry.id).content, '不要自动加记忆')
})

test('pin and archive work on a correction even though its text cannot change', async () => {
  const { ctx, registered } = makeCtx()
  const { store } = apply(ctx, { dataDir: tmpdir() })
  const entry = store.add({ content: '不要自动加记忆', dim: '纠正' })
  const update = route(registered, '/api/memory/update', 'POST')

  const pinned = await (await post(update, { id: entry.id, pinned: true })).json()
  assert.equal(pinned.ok, true)
  assert.equal(store.get(entry.id).pinned, true)

  const archived = await (await post(update, { id: entry.id, archived: true })).json()
  assert.equal(archived.ok, true)
  assert.equal(store.get(entry.id).archived, true)
  assert.ok(store.get(entry.id), 'archiving does not delete')
})

test('the panel can merge into an entry', async () => {
  const { ctx, registered } = makeCtx()
  const { store } = apply(ctx, { dataDir: tmpdir() })
  const entry = store.add({ content: '用户偏好简短回复', dim: '偏好' })
  const merge = route(registered, '/api/memory/merge', 'POST')
  const body = await (await post(merge, { id: entry.id, content: '回答先给结论' })).json()
  assert.equal(body.ok, true)
  assert.match(store.get(entry.id).content, /简短回复.*先给结论/)
})

test('the panel can delete for real, and only with an id', async () => {
  const { ctx, registered } = makeCtx()
  const { store } = apply(ctx, { dataDir: tmpdir() })
  const entry = store.add({ content: '临时条目', dim: '笔记' })
  const remove = route(registered, '/api/memory/remove', 'POST')

  const missing = await post(remove, {})
  assert.equal(missing.status, 400)

  const gone = await (await post(remove, { id: entry.id })).json()
  assert.equal(gone.ok, true)
  assert.equal(store.all().length, 0)
})

test('a write to a missing id is an error, not a silent no-op', async () => {
  const { ctx, registered } = makeCtx()
  apply(ctx, { dataDir: tmpdir() })
  const update = route(registered, '/api/memory/update', 'POST')
  const body = await (await post(update, { id: 999, content: '不存在' })).json()
  assert.equal(body.ok, false)
  assert.match(body.error, /no memory with id 999/)
})

test('resolveTarget prefers explicit config over the session route', () => {
  const agent = { session: { requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) } }
  assert.deepEqual(resolveTarget({ provider: 'x', model: 'y' }, agent), { provider: 'x', model: 'y' })
  assert.deepEqual(resolveTarget({ provider: '', model: '' }, agent), { provider: 'p', model: 'm' })
  assert.equal(resolveTarget({ provider: '', model: '' }, {}), undefined)
})

test('the default config keeps the budgets the README quotes', () => {
  assert.equal(DEFAULT_CONFIG.memoryBudget, 350000)
  assert.equal(DEFAULT_CONFIG.selfBudget, 100000)
  assert.equal(DEFAULT_CONFIG.idleMs, 30000)
  assert.equal(DEFAULT_CONFIG.routes, true)
})
