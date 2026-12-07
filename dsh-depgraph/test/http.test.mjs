import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerDepgraphRoutes } from '../lib/http.js'

// A shared connection that refuses a duplicate exact route, the way the DSH host webserver does.
function sharedConnection() {
  const routes = new Map()
  return {
    routes,
    fetch: {
      register(route) {
        if (routes.has(route.path)) throw new Error(`connection: exact Fetch route "${route.path}" is already registered`)
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
  }
}
function ctxWith(connection) {
  const disposers = []
  return {
    connection,
    disposers,
    effect(body) { disposers.push(body()) },
  }
}
const stubService = { graph: () => ({ nodes: [], edges: [] }), status: () => ({}), events: () => [], eventSummary: () => ({}) }

test('route registration is idempotent across multiple loads on one shared connection', () => {
  const connection = sharedConnection()
  const first = ctxWith(connection)
  registerDepgraphRoutes(first, stubService, {})
  const count = connection.routes.size
  assert.ok(count > 0, 'the first load registers the routes')
  // A second load (e.g. a worker preset alongside the profile plugin) shares the connection: duplicates are skipped, not thrown.
  const second = ctxWith(connection)
  assert.doesNotThrow(() => registerDepgraphRoutes(second, stubService, {}))
  assert.equal(connection.routes.size, count, 'no duplicate routes are added')
})

test('a non-duplicate registration error still propagates', () => {
  const connection = { fetch: { register() { throw new Error('connection refused') } } }
  const ctx = ctxWith(connection)
  assert.throws(() => registerDepgraphRoutes(ctx, stubService, {}), /connection refused/)
})