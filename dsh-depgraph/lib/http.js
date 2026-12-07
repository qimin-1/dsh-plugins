/**
 * UI data channel: exact Fetch routes under `/api/depgraph/*`.
 *
 * Only the browser owner Peer reaches exact routes, so this is the plugin's own
 * authenticated bridge. The agent never uses these; it uses the `depgraph` tool.
 */
import { impact } from './impact.js'
import { simulate, CHANGE_OPS } from './simulate.js'
import { gateChange, freshness } from './gate.js'
import { buildOverview } from './overview.js'
import { looksSecret } from './collect.js'
import { readButler } from './butler.js'

const DECLARED_TYPES = new Set(['host', 'service', 'port', 'tunnel', 'relay', 'domain', 'cert', 'endpoint', 'agent', 'keyref', 'note'])

function clean(value, max = 200) {
  const s = typeof value === 'string' ? value.trim() : ''
  if (!s) return ''
  if (looksSecret(s)) throw new Error('这个字段看起来是密钥，图谱只登记名字与位置')
  return s.slice(0, max)
}

/** The declared layer is hand-written, so it is validated rather than trusted. */
export function sanitizeDeclared(body) {
  const entities = []
  for (const e of Array.isArray(body?.entities) ? body.entities : []) {
    const id = clean(e?.id, 160)
    const name = clean(e?.name, 160)
    if (!id && !name) continue
    const type = DECLARED_TYPES.has(String(e?.type)) ? String(e.type) : 'note'
    entities.push({
      id: id || `${type}:${name}`,
      type,
      name: name || id,
      host: clean(e?.host, 160),
      note: clean(e?.note, 400),
    })
  }
  const edges = []
  for (const e of Array.isArray(body?.edges) ? body.edges : []) {
    const from = clean(e?.from, 160)
    const to = clean(e?.to, 160)
    if (!from || !to) continue
    edges.push({
      from,
      to,
      type: clean(e?.type, 40) || 'depends_on',
      note: clean(e?.note, 400),
    })
  }
  return { entities: entities.slice(0, 500), edges: edges.slice(0, 1000), note: clean(body?.note, 400) }
}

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

/**
 * @param {object} ctx - Cordis context with `connection` and `effect`.
 * @param {import('./service.js').DepgraphService} service
 */
export function registerDepgraphRoutes(ctx, service, config = {}) {
  const register = (route) => {
    ctx.effect(() => {
      let pending
      try {
        pending = ctx.connection.fetch.register(route)
      } catch (error) {
        // Another depgraph load in this process already owns this exact route on the shared connection
        // (e.g. a worker preset alongside the profile plugin). The tools still work; skip the duplicate route.
        if (String(error?.message ?? error).includes('already registered')) return () => {}
        throw error
      }
      return () => { void Promise.resolve(pending).then(dispose => dispose()).catch(() => {}) }
    }, `dsh-depgraph: route ${route.path}`)
  }

  // The proactive butler's tickets/reports, read from the Super-agent store (read-only file IPC).
  register({
    path: '/api/depgraph/butler',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => json({ ok: true, ...readButler(config.butler?.db || undefined), panelUrl: config.butler?.panelUrl || '' }),
  })

  register({
    path: '/api/depgraph/graph',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      const graph = service.graph()
      const meta = service.store.meta()
      const decisions = {
        conventions: service.store.conventions(),
        suspended: service.store.suspended(),
        nodes: service.store.decisionNodes(),
      }
      if (!graph) {
        return json({
          ok: true,
          empty: true,
          graph: { nodes: [], edges: [], stats: { nodes: 0, edges: 0, byType: {}, isolated: [], warnings: [] } },
          meta,
          decisions,
        })
      }
      return json({ ok: true, graph, meta, decisions })
    },
  })

  register({
    path: '/api/depgraph/scan',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async () => {
      const result = await service.scan()
      if (!result.ok) return fail(result.error, 500)
      return json({
        ok: true,
        durationMs: result.durationMs,
        graph: result.graph,
        diff: result.diff,
        audit: result.audit || null,
        validation: result.validation || null,
        revision: result.revision,
        events: result.events || null,
        decisions: { conventions: service.store.conventions(), suspended: service.store.suspended(), nodes: service.store.decisionNodes() },
        meta: service.store.meta(),
      })
    },
  })

  register({
    path: '/api/depgraph/impact',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const graph = service.graph()
      if (!graph) return fail('graph not built yet, run a scan first', 409)
      const url = new URL(request.url)
      const id = String(url.searchParams.get('id') || '').trim()
      if (!id) return fail('id is required')
      const depth = Number(url.searchParams.get('depth')) || 6
      const direction = String(url.searchParams.get('dir') || 'both')
      return json({ ok: true, ...impact(graph, id, { depth, direction }) })
    },
  })

  register({
    path: '/api/depgraph/plan',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const graph = service.graph()
      if (!graph) return fail('graph not built yet, run a scan first', 409)
      try {
        const body = await readJson(request)
        const changes = Array.isArray(body?.changes) ? body.changes : (body?.op ? [body] : [])
        if (!changes.length) return fail(`changes is required (ops: ${CHANGE_OPS.join(', ')})`)
        const result = simulate(graph, changes, { depth: body?.depth })
        if (!result.ok) return json({ ok: false, error: result.error, rejected: result.rejected }, 400)
        return json({ ok: true, ...result })
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/depgraph/declared',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      if (request.method === 'GET') return json({ ok: true, declared: service.store.declared() })
      try {
        const body = await readJson(request)
        const saved = service.store.patchDeclared(sanitizeDeclared(body))
        const result = await service.scan()
        return json({ ok: true, declared: saved, rescan: result.ok })
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/depgraph/decisions',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      if (request.method === 'GET') {
        return json({ ok: true, summary: service.decisions.summary() })
      }
      try {
        const body = await readJson(request)
        const node = clean(body?.node, 160)
        const situation = clean(body?.situation, 120)
        const choice = clean(body?.choice, 200)
        if (!node || !situation || !choice) return fail('node / situation / choice 都是必填')
        const result = service.decisions.record({
          node, situation, choice, note: clean(body?.note, 400), source: 'page',
          ...(typeof body?.irreversible === 'boolean' ? { irreversible: body.irreversible } : {}),
        })
        return json({ ok: true, ...result, summary: service.decisions.summary() })
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/depgraph/feedback',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readJson(request)
        const node = clean(body?.node, 160)
        const situation = clean(body?.situation, 120)
        const choice = clean(body?.choice, 200)
        const outcome = String(body?.outcome || '').trim()
        if (!node || !situation || !choice) return fail('node / situation / choice 都是必填')
        if (outcome !== 'ok' && outcome !== 'bad') return fail("outcome 必须是 'ok' 或 'bad'")
        const result = service.decisions.recordOutcome({ node, situation, choice, outcome, note: clean(body?.note, 400) })
        return json({ ok: true, ...result, summary: service.decisions.summary() })
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/depgraph/overview',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      const graph = service.graph()
      if (!graph) return fail('graph not built yet, run a scan first', 409)
      return json({ ok: true, ...buildOverview(graph) })
    },
  })

  register({
    path: '/api/depgraph/events',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const url = new URL(request.url)
      const filter = {
        type: url.searchParams.get('type') || '',
        severity: url.searchParams.get('severity') || '',
        node: url.searchParams.get('node') || '',
        since: url.searchParams.get('since') || '',
        limit: url.searchParams.get('limit') || '',
      }
      const list = service.events(filter)
      const summary = service.eventSummary()
      return json({
        ok: true,
        revision: summary.revision,
        counts: { critical: summary.critical, warning: summary.warning, info: summary.info, total: summary.total },
        shown: list.length,
        events: list,
        mode: 'observe',
      })
    },
  })

  register({
    path: '/api/depgraph/gate',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      if (request.method === 'GET') {
        const meta = service.store.meta()
        return json({
          ok: true,
          audit: meta.lastAudit || null,
          validation: meta.lastValidate || null,
          conventions: service.store.conventions(),
          suspended: service.store.suspended(),
          freshness: freshness(meta.lastScanAt),
          coverage: { decisions: service.store.decisionNodes().length },
        })
      }
      try {
        const graph = service.graph()
        if (!graph) return fail('graph not built yet, run a scan first', 409)
        const body = await readJson(request)
        const changes = Array.isArray(body?.changes) ? body.changes : (body?.op ? [body] : [])
        if (!changes.length) return fail(`changes is required (ops: ${CHANGE_OPS.join(', ')})`)
        const result = gateChange(graph, changes, {
          depth: body?.depth,
          config: config.gate,
          conventions: service.decisions.conventionMap(),
          scannedAt: service.store.meta().lastScanAt || graph.scanAt,
        })
        return json({ ok: result.ok, ...result })
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/depgraph/ask',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const graph = service.graph()
        if (!graph) return fail('graph not built yet, run a scan first', 409)
        const body = await readJson(request)
        const changes = Array.isArray(body?.changes) ? body.changes : (body?.op ? [body] : [])
        if (!changes.length) return fail(`changes is required (ops: ${CHANGE_OPS.join(', ')})`)
        // The page calls this to raise the questions itself; a page-initiated
        // ask must never also pop the chat UI, so the answerer is skipped and
        // the questions are returned for the page to render. It uses the same
        // bounded freshen step as the tool, so what the panel shows is what the
        // agent would ask.
        const built = typeof service.buildQuestionsFresh === 'function'
          ? await service.buildQuestionsFresh(changes, { depth: body?.depth })
          : (service.buildQuestionsOnly?.(changes) || null)
        if (built) return json({ ok: true, ...built })
        const result = await service.ask(changes, { depth: body?.depth })
        return json({ ok: result.ok, ...result })
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/depgraph/laya',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      if (request.method === 'GET') {
        return json({
          ok: true,
          enabled: config.laya?.enabled === true,
          last: service.store.meta().lastLaya || null,
        })
      }
      try {
        const graph = service.graph()
        if (!graph) return fail('graph not built yet, run a scan first', 409)
        const result = await service.classify(graph)
        return json({ ok: result.ok, ...result })
      } catch (error) {
        return fail(error)
      }
    },
  })

  register({
    path: '/api/depgraph/status',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => json({
      ok: true,
      stats: service.store.stats(),
      meta: service.store.meta(),
      freshness: freshness(service.store.meta().lastScanAt),
      events: service.eventSummary(),
      conventions: { active: service.store.conventions().length, suspended: service.store.suspended().length },
      config: {
        scanEveryHours: config.scanEveryHours || 0,
        probeRemotes: config.probeRemotes !== false,
        remoteScan: config.remoteScan !== false && config.remoteScan?.enabled !== false,
      },
      // Whether a question would actually pop the host's UI or come back for
      // the caller to render in chat. A live read of the seam, not a guess.
      answerer: (() => {
        try { return typeof service.hasAnswerer === 'function' ? !!service.hasAnswerer() : false } catch { return false }
      })(),
      // Cached judgements about the ambiguous half of a question: how many are
      // in force, and whether the model is even switched on.
      hints: (() => {
        try { return { count: service.hints ? service.hints.count() : 0, enabled: service.laya.enabled === true } } catch { return { count: 0, enabled: false } }
      })(),
      // The resident classifier: whether it is up, how long its load took, and
      // when it last answered. This is how you see the 1.8 GB earning its keep.
      layaWorker: (() => {
        try { return service.layaState ? service.layaState() : { alive: false } } catch { return { alive: false } }
      })(),
    }),
  })
}
