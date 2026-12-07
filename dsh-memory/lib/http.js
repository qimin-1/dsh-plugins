/**
 * Routes for the panel.
 *
 * The agent does not use these — it has the `memory` tool. These exist so a
 * person can see what is remembered, and change it without going through a
 * conversation.
 *
 * Every mutation here goes through the same `MemoryStore` methods the tool
 * uses, so the two write paths cannot drift apart: a correction is append-only
 * on both, an empty content is refused on both, a missing id is an error on
 * both. What the routes must never do is reach the archive directly.
 *
 * `remove` is the one destructive action. It is here because a person looking at
 * their own memory panel is exactly the party entitled to delete an entry, and
 * the alternative — "go ask the agent to forget it" — is a worse guarantee than
 * a button with a confirmation.
 *
 * ## Why the registration is factored this way
 *
 * The profile runs with `patchReload: "live"`, which can apply the bundle patch
 * a second time without unloading the plugin first. The host keys fetch routes
 * by path and throws on a duplicate, so a second `apply()` that registered
 * blindly would die partway through: whatever it had registered before the
 * collision stayed, everything after it was missing, and the panel showed a
 * working list with dead buttons.
 *
 * The fix is not to swallow the error — that leaves two live registrations
 * fighting over the same table. It is to make registration per-connection and
 * idempotent: the first call owns the routes, and any later call for the same
 * connection is a no-op that leaves the table exactly as it was.
 */
import fs from 'node:fs'
import path from 'node:path'

/** One record per connection: the routes it holds and the disposers for them. */
const ROUTES_BY_CONNECTION = new WeakMap()

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** The panel's read shape for one entry, plus its ordering score. */
function view(entry, scoreOf) {
  return {
    id: entry.id,
    store: entry.store,
    dim: entry.dim,
    content: entry.content,
    pinned: entry.pinned,
    archived: entry.archived,
    importance: entry.importance,
    recalls: entry.recalls,
    exposures: entry.exposures,
    createdAt: entry.createdAt,
    lastRecalledAt: entry.lastRecalledAt,
    lastExposedAt: entry.lastExposedAt,
    source: entry.source,
    score: scoreOf ? scoreOf(entry) : undefined,
  }
}

/**
 * Build the route table for one live pair of (store, service).
 *
 * Returned as data so the caller decides when and how often it lands on the
 * connection.
 */
function routeTable({ store, service, config, scoreOf }) {
  const readBody = async (req) => {
    try {
      return await req.json()
    } catch {
      return {}
    }
  }

  return [
    /* --------------------------------- read --------------------------------- */
    {
      path: '/api/memory/entries',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        const entries = store.all()
        const cursors = store.cursors ? store.cursors() : {}
        return json({
          ok: true,
          stats: store.stats(),
          budgets: {
            memory: config.memoryBudget,
            work: config.workBudget,
            self: config.selfBudget,
            standing: config.standingBudget,
          },
          entries: entries.map(e => view(e, scoreOf)),
          entities: store.entities ? store.entities() : [],
          entityStats: store.entityStats ? store.entityStats() : { total: 0, byType: {} },
          trash: store.trashStats ? store.trashStats() : { entries: 0, entities: 0, total: 0 },
          // Which sessions have unprocessed turns is a question the panel can
          // only answer if it can see both sides: the logs on disk and the
          // marks in the store. `sessions` below is the answer, computed by the
          // service so the two cannot disagree.
          sessions: service.pending ? service.pending() : [],
          cursors,
        })
      },
    },
    {
      path: '/api/memory/status',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => json({
        ok: true,
        enabled: config.enabled,
        stats: store.stats(),
        entityStats: store.entityStats ? store.entityStats() : { total: 0, byType: {} },
        trash: store.trashStats ? store.trashStats() : { entries: 0, entities: 0, total: 0 },
        budgets: {
          memory: config.memoryBudget,
          work: config.workBudget,
          self: config.selfBudget,
          standing: config.standingBudget,
        },
        idleMs: config.idleMs,
        sweepMs: config.sweepMs,
        sessionsDir: config.sessionsDir,
        // Consecutive failures per session. The count is the only way to tell
        // "never got to it" from "tried and failed", which is the exact pair the
        // previous build could not distinguish.
        fails: store.fails ? store.fails() : {},
        lastConsolidation: service.lastRun(),
        // The route the next run will take, and whether that is a choice
        // ("settings" / "config") or a fallback that can move with the session.
        consolidator: service.consolidatorInfo ? service.consolidatorInfo() : undefined,
      }),
    },
    {
      path: '/api/memory/entities',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => json({
        ok: true,
        entities: store.entities ? store.entities() : [],
        stats: store.entityStats ? store.entityStats() : { total: 0, byType: {} },
      }),
    },

    /* -------------------------------- create -------------------------------- */
    {
      path: '/api/memory/create',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (req) => {
        const body = await readBody(req)
        const content = String(body.content == null ? '' : body.content).trim()
        if (!content) return json({ ok: false, error: 'content is required' }, 400)
        const entry = store.add({
          content,
          dim: body.dim ? String(body.dim) : undefined,
          store: body.store ? String(body.store) : undefined,
          pinned: body.pinned === true,
          source: 'panel',
        })
        if (!entry) return json({ ok: false, error: 'content was empty after trimming' }, 400)
        return json({ ok: true, entry: view(entry, scoreOf) })
      },
    },

    /* -------------------------------- update -------------------------------- */
    {
      path: '/api/memory/update',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (req) => {
        const body = await readBody(req)
        const id = num(body.id)
        if (!id) return json({ ok: false, error: 'id is required' }, 400)
        // Pin and archive are separate flags, not text edits, so they take
        // their own path and keep working on a correction entry.
        if (body.pinned !== undefined) {
          const r = store.setPinned(id, body.pinned === true)
          return r.ok ? json({ ok: true, entry: view(r.entry, scoreOf) }) : json({ ok: false, error: r.error }, 404)
        }
        if (body.archived !== undefined) {
          const r = store.setArchived(id, body.archived === true)
          return r.ok ? json({ ok: true, entry: view(r.entry, scoreOf) }) : json({ ok: false, error: r.error }, 404)
        }
        const content = String(body.content == null ? '' : body.content).trim()
        if (!content) return json({ ok: false, error: 'content is required' }, 400)
        const r = store.update(id, content, body.dim ? String(body.dim) : undefined)
        if (!r.ok) return json({ ok: false, error: r.error }, 400)
        return json({ ok: true, entry: view(r.entry, scoreOf), before: r.before })
      },
    },
    {
      path: '/api/memory/merge',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (req) => {
        const body = await readBody(req)
        const id = num(body.id)
        if (!id) return json({ ok: false, error: 'id is required' }, 400)
        const content = String(body.content == null ? '' : body.content).trim()
        if (!content) return json({ ok: false, error: 'content is required' }, 400)
        const r = store.merge(id, content)
        if (!r.ok) return json({ ok: false, error: r.error }, 400)
        return json({ ok: true, entry: view(r.entry, scoreOf), unchanged: !!r.unchanged })
      },
    },

    /* -------------------------------- delete -------------------------------- */
    {
      path: '/api/memory/remove',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (req) => {
        const body = await readBody(req)
        const id = num(body.id)
        if (!id) return json({ ok: false, error: 'id is required' }, 400)
        const r = store.remove(id)
        if (!r.ok) return json({ ok: false, error: r.error }, 404)
        return json({ ok: true, removed: view(r.entry, scoreOf), trashId: r.trashId, trashed: true })
      },
    },
    {
      // Read-only: the exact injected block plus per-store budget/truncation and
      // the cheap self-checks. No model call, no exposure counters touched.
      path: '/api/memory/preview',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        if (!service.preview) return json({ ok: false, error: 'preview is not available' }, 501)
        return json(service.preview())
      },
    },
    {
      // The recycle bin. GET lists it; POST acts on it. `restore` puts a record
      // back, `purge` erases one for good, `empty` clears a half or the whole bin.
      path: '/api/memory/trash',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (req) => {
        const method = String((req && req.method) || 'GET').toUpperCase()
        if (!store.listTrash) return json({ ok: false, error: 'the recycle bin is not available' }, 501)
        if (method === 'GET') return json({ ok: true, ...store.listTrash() })
        const body = await readBody(req)
        const action = String(body.action || '')
        const kind = body.kind === 'entity' ? 'entity' : 'entry'
        if (action === 'restore') {
          const id = num(body.id)
          if (!id) return json({ ok: false, error: 'id is required' }, 400)
          const r = store.restoreTrash(kind, id)
          if (!r.ok) return json({ ok: false, error: r.error }, 404)
          return json({ ok: true, restored: r.entry ? view(r.entry, scoreOf) : r.entity })
        }
        if (action === 'purge') {
          const id = num(body.id)
          if (!id) return json({ ok: false, error: 'id is required' }, 400)
          const r = store.purgeTrash(kind, id)
          if (!r.ok) return json({ ok: false, error: r.error }, 404)
          return json({ ok: true, purged: { trashId: r.trashId, kind } })
        }
        if (action === 'empty') {
          const r = store.emptyTrash(body.kind)
          return json({ ok: true, removed: r.removed })
        }
        return json({ ok: false, error: 'action must be restore, purge or empty' }, 400)
      },
    },

    /* ------------------------------ consolidate ----------------------------- */
    {
      path: '/api/memory/consolidate',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (req) => {
        // Manual trigger, so a user who just had an important conversation does
        // not have to wait for the idle timer. Same code path as the automatic
        // one: there is no "force" mode that skips validation.
        const body = await readBody(req)
        const sessionId = String(body.sessionId || '')
        if (!sessionId) return json({ ok: false, error: 'sessionId is required' }, 400)
        const result = await service.consolidateSession(sessionId)
        return json({ ok: true, result })
      },
    },
    {
      path: '/api/memory/sweep',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async () => {
        // The same sweep the timer runs, on demand. This is what makes the
        // promise "history from before the plugin was installed is eligible"
        // something a person can act on rather than wait for.
        const result = await service.sweep()
        return json({ ok: true, result })
      },
    },

    /* ------------------------------- entities ------------------------------- */
    {
      path: '/api/memory/entity/update',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (req) => {
        const body = await readBody(req)
        if (!store.upsertEntity) return json({ ok: false, error: 'entities are not available' }, 501)
        const saved = store.upsertEntity({
          name: body.name ? String(body.name) : '',
          type: body.type ? String(body.type) : undefined,
          attributes: body.attributes && typeof body.attributes === 'object' ? body.attributes : undefined,
        })
        if (!saved) return json({ ok: false, error: 'name is required' }, 400)
        return json({ ok: true, entity: saved })
      },
    },
    {
      path: '/api/memory/entity/remove',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (req) => {
        const body = await readBody(req)
        const id = num(body.id)
        if (!id) return json({ ok: false, error: 'id is required' }, 400)
        if (!store.removeEntity) return json({ ok: false, error: 'entities are not available' }, 501)
        const r = store.removeEntity(id)
        if (!r.ok) return json({ ok: false, error: r.error }, 404)
        return json({ ok: true, removed: r.entity, trashId: r.trashId, trashed: true })
      },
    },

    /* ------------------------------- backup ---------------------------------- */
    {
      // A file, not a JSON body: the panel saves it with the browser's own
      // download and the filename carries the date, so two backups from
      // different days cannot overwrite each other on the way out.
      path: '/api/memory/export',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        const doc = store.exportArchive()
        const stamp = new Date(doc.exportedAt).toISOString().replace(/[:]/g, '-').slice(0, 16)
        return new Response(JSON.stringify(doc, null, 2), {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-disposition': `attachment; filename="dsh-memory-${stamp}.json"`,
            'cache-control': 'no-store',
          },
        })
      },
    },
    {
      // Merge, never replace — the store owns that decision and its doc comment
      // says why. The route only refuses a document that is not a backup at all.
      path: '/api/memory/import',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (req) => {
        const body = await readBody(req)
        if (!body || typeof body !== 'object' || !Array.isArray(body.entries)) {
          return json({ ok: false, error: 'expected a memory backup with an entries array' }, 400)
        }
        return json(store.importArchive(body))
      },
    },

    /* --------------------------- consolidator model -------------------------- */
    {
      // One path, two verbs: the panel reads the current choice and writes a new
      // one. The route table is keyed by path, so two entries here would collide
      // on a live reload.
      path: '/api/memory/settings',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (req) => {
        if (!service.settings) return json({ ok: false, error: 'settings are not available' }, 501)
        const method = String((req && req.method) || 'GET').toUpperCase()
        if (method === 'GET') {
          const saved = service.settings.read()
          return json({
            ok: true,
            saved: { provider: saved.provider, model: saved.model },
            error: saved.error,
            effective: service.consolidatorInfo ? service.consolidatorInfo() : undefined,
          })
        }
        const body = await readBody(req)
        const result = service.settings.write({ provider: body.provider, model: body.model })
        if (!result.ok) return json({ ok: false, error: result.error }, 400)
        return json({
          ok: true,
          saved: result.settings,
          effective: service.consolidatorInfo ? service.consolidatorInfo() : undefined,
        })
      },
    },
    {
      path: '/api/memory/models',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => json({
        ok: true,
        providers: service.listModelRoutes ? await service.listModelRoutes() : [],
      }),
    },
  ]
}

export function registerMemoryRoutes(ctx, deps) {
  const connection = (() => { try { return ctx.get('connection') } catch { return undefined } })()
  // A missing connection is a wiring bug, not a normal state: `inject` asks for
  // it, so by the time apply() runs it should be there. Say so once rather than
  // returning silently — three routes answering 404 with no log line is how the
  // first version hid this.
  const logger = (() => { try { return ctx.get('logger') } catch { return undefined } })()
  const warn = logger && typeof logger.warn === 'function' ? logger.warn.bind(logger) : console.warn
  const info = logger && typeof logger.info === 'function' ? logger.info.bind(logger) : () => {}

  if (!connection || !connection.fetch || typeof connection.fetch.register !== 'function') {
    warn('dsh-memory: connection.fetch is unavailable, so /api/memory/* will answer 404. ' +
      'Check that the plugin declares "connection" in its inject list.')
    return { registered: 0 }
  }

  // Already live on this connection: a live patch reload, not a fresh boot.
  // Leaving the existing table alone is the correct answer — re-registering
  // would collide, and tearing it down first would drop a working panel for as
  // long as the rebuild takes.
  const existing = ROUTES_BY_CONNECTION.get(connection)
  if (existing) {
    info(`dsh-memory: ${existing.registered} route(s) already live on this connection`)
    return { registered: existing.registered, reused: true }
  }

  const routes = routeTable(deps)
  let registered = 0
  const failed = []

  // Register one route at a time, reporting each failure by name.
  //
  // A bare generator that throws stops iterating, so the routes after the
  // failure never land — and the panel then shows a working list beside dead
  // buttons while the log stays silent about why. Catching per route means a
  // bad route costs exactly one route.
  ctx.effect(() => {
    const disposers = []
    for (const route of routes) {
      try {
        const pending = connection.fetch.register(route)
        registered += 1
        disposers.push(() => { void Promise.resolve(pending).then(d => d()).catch(() => {}) })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        failed.push({ path: route.path, message })
        warn(`dsh-memory: route ${route.path} refused: ${message}`)
      }
    }
    return () => { for (const d of disposers) void d() }
  }, 'dsh-memory: /api/memory routes')

  ROUTES_BY_CONNECTION.set(connection, { registered, routes, failed })
  const summary = `dsh-memory: ${registered}/${routes.length} route(s) live` +
    (failed.length ? `; refused: ${failed.map(f => `${f.path} (${f.message})`).join(' | ')}` : '')
  info(summary)
  writeDiagnostic(deps, summary, { registered, failed })
  return { registered, failed }
}

/**
 * Append one line to `memory/routes.log` beside the archive.
 *
 * The host's logger is not always wired to stdout for plugin-owned contexts —
 * on this machine `logger.info` produced nothing in the service log, which made
 * a silent half-registration look like a routing bug for three deploys. A file
 * next to the data cannot be that quiet.
 *
 * Capped: the tail is kept once the file passes 64 KiB. This is a diagnostic,
 * not a journal, and an unbounded file next to the user's memories would be its
 * own small betrayal.
 */
const ROUTES_LOG_CAP = 64 * 1024

function writeDiagnostic(deps, line, detail) {
  try {
    const dir = deps && deps.store && deps.store.dir
    if (!dir) return
    const file = path.join(dir, 'routes.log')
    const stamp = new Date().toISOString()
    const payload = `${stamp} ${line}${detail && detail.failed && detail.failed.length
      ? `\n  ${JSON.stringify(detail.failed)}`
      : ''}\n`
    fs.appendFileSync(file, payload, 'utf8')
    const size = fs.statSync(file).size
    if (size > ROUTES_LOG_CAP) {
      const text = fs.readFileSync(file, 'utf8')
      // Keep the newer half, cut on a line boundary so no entry is half-shown.
      const tail = text.slice(-Math.floor(ROUTES_LOG_CAP / 2))
      const nl = tail.indexOf('\n')
      fs.writeFileSync(file, nl >= 0 ? tail.slice(nl + 1) : tail, 'utf8')
    }
  } catch { /* diagnostics are not load-bearing */ }
}
