/**
 * UI data channel: exact Fetch routes under `/api/perception/*`.
 *
 * Exact routes are reached only by the browser owner Peer, so this is the
 * plugin's own authenticated bridge between the page and the host store. The
 * agent never uses these routes; it uses the `perception` tool.
 */
import { skeletonInfo } from './prompt.js'
import { typeOf } from './store.js'

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function fail(error, status = 400) {
  return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, status)
}

async function readJson(request) {
  try {
    const raw = await request.text()
    return raw ? JSON.parse(raw) : {}
  } catch {
    throw new Error('request body must be JSON')
  }
}

function nodePayload(store, id) {
  const node = store.get(id)
  if (!node) throw new Error(`no node with id=${id}`)
  return {
    id: node.id,
    parentId: node.parentId,
    title: node.title || '',
    content: node.content || '',
    type: typeOf(node.content),
    path: store.pathOf(node.id),
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    subtreeCount: store.countSubtree(node.id),
    children: store.children(node.id).map(k => ({ id: k.id, title: k.title || '', type: typeOf(k.content) })),
  }
}

/**
 * @param {object} ctx - Cordis context with `connection` and `effect`.
 * @param {import('./store.js').PerceptionStore} store
 * @param {object} config
 */
export function registerPerceptionRoutes(ctx, store, config = {}) {
  const register = (route) => {
    ctx.effect(() => {
      const pending = ctx.connection.fetch.register(route)
      return () => { void Promise.resolve(pending).then(dispose => dispose()).catch(() => {}) }
    }, `dsh-perception: route ${route.path}`)
  }

  register({
    path: '/api/perception/tree',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => json({
      ok: true,
      frameworkId: store.frameworkId(),
      nodes: store.list(),
      stats: store.stats(),
      skeleton: skeletonInfo(store, config),
      config: {
        skeletonMaxNodes: config.skeletonMaxNodes || 5000,
        skeletonBudgetTokens: config.skeletonBudgetTokens || 20000,
      },
    }),
  })

  register({
    path: '/api/perception/node',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        if (request.method === 'GET') {
          const url = new URL(request.url)
          const id = Number(url.searchParams.get('id')) || 0
          if (!id) throw new Error('id is required')
          return json({ ok: true, node: nodePayload(store, id) })
        }
        const body = await readJson(request)
        const op = String(body.op || '').trim()
        if (op === 'create') {
          const node = store.add(Number(body.parent) || 0, body.title, body.content)
          return json({ ok: true, node: nodePayload(store, node.id) })
        }
        if (op === 'update') {
          const id = Number(body.id) || 0
          if (!id) throw new Error('update needs id')
          const patch = {}
          if (body.title !== undefined) patch.title = body.title
          if (body.content !== undefined) patch.content = body.content
          store.update(id, patch)
          return json({ ok: true, node: nodePayload(store, id) })
        }
        if (op === 'move') {
          const id = Number(body.id) || 0
          if (!id) throw new Error('move needs id')
          store.move(id, Number(body.parent) || 0)
          return json({ ok: true, node: nodePayload(store, id) })
        }
        throw new Error(`unknown op "${op}" (create / update / move)`)
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/perception/search',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const url = new URL(request.url)
        const q = url.searchParams.get('q') || ''
        const limit = Number(url.searchParams.get('limit')) || 50
        return json({ ok: true, results: store.search(q, limit) })
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/perception/archive',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const url = new URL(request.url)
        const limit = Number(url.searchParams.get('limit')) || 20
        const offset = Number(url.searchParams.get('offset')) || 0
        return json({ ok: true, ...store.listArchive(limit, offset) })
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/perception/delete',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readJson(request)
        const id = Number(body.id) || 0
        if (!id) throw new Error('delete needs id')
        return json({ ok: true, ...store.removeSubtree(id) })
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/perception/restore',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readJson(request)
        const archiveId = Number(body.archiveId) || 0
        if (!archiveId) throw new Error('restore needs archiveId')
        return json({ ok: true, ...store.restore(archiveId) })
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/perception/purge',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readJson(request)
        const archiveId = Number(body.archiveId) || 0
        if (!archiveId) throw new Error('purge needs archiveId')
        if (String(body.confirm || '') !== '删除') throw new Error('type 删除 to confirm permanent deletion')
        return json({ ok: true, ...store.purge(archiveId) })
      } catch (error) {
        return fail(error)
      }
    },
  })
}
