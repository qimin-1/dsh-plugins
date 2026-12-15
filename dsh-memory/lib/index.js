/**
 * dsh-memory — host half.
 *
 * Two long-lived stores ride in every request as a prompt section; a background
 * pass turns finished conversations into add/update/merge operations; a
 * `memory` tool lets the agent read and — only when the user asked — delete.
 *
 * Everything is effect-scoped. Unloading the plugin removes the section, the
 * tool, the routes and the timer. The data files stay on disk, because a
 * dependency being unloaded is not a reason to forget the user.
 */
import path from 'node:path'
import os from 'node:os'
import { MemoryStore } from './store.js'
import { MemoryService } from './service.js'
import { buildMemoryBlock, estimateTokens } from './prompt.js'
import { score } from './prompt.js'
import { createMemoryTool } from './tools.js'
import { registerMemoryRoutes } from './http.js'
import { readSettings, writeSettings } from './settings.js'
import { scopedPromptText } from './session-scope.js'

export const name = 'dsh-memory'

/**
 * `llm` is optional on purpose. Without it the stores still inject and the tool
 * still works — the background pass simply has no model to ask, and says so in
 * its status. Halting the plugin over a missing consolidator would take the
 * memory the user already has offline.
 *
 * `connection` is here because the read-only routes live on it. Declaring it
 * matters: a service reached through `ctx.get()` before it is injected resolves
 * to undefined, and a register guarded by `if (!connection) return` then skips
 * every route without a word. That is exactly how the first version shipped
 * three routes that answered 404 while looking correct in the source.
 *
 * `agentDefaultModel` has the same lesson, learned a second time: `ctx.get()`
 * returned undefined for it because it was never declared, so a background run
 * had no route and every session failed with "no route". It is optional in
 * cordis terms so a profile without that plugin still boots, but it must be
 * named here to be readable.
 */
export const inject = ['tools', 'systemPrompt', 'connection', 'agentDefaultModel']

export const DEFAULT_CONFIG = {
  /** Where memories.json and cursors.json live; defaults to $DSH_HOME/memory. */
  dataDir: '',
  /**
   * Where the host writes session logs; defaults to $DSH_HOME/sessions.
   *
   * This is the consolidator's only input. The previous build read transcripts
   * through a live agent, which meant a run only worked while the session was
   * open — and a background run almost never is. On this machine every recorded
   * run said `"skipped": "session is no longer live"`, so nothing had ever been
   * consolidated.
   */
  sessionsDir: '',
  /** Off switches both the injection and the background pass. */
  enabled: true,
  /**
   * Inject the host memory block into Bot (teamkit-*) sessions too. Off by
   * default: a Bot is a scoped persona, and the operator's standing rules and
   * personal archive must not become every Bot's opening context.
   */
  injectIntoBots: false,
  /** Prompt section order. Depgraph is 56, perception 55; memory goes later so it reads as context. */
  promptOrder: 60,
  /**
   * Token caps. Caps, not targets: a normal archive is far below them.
   *
   * `standingBudget` is separate because pinned entries are not competing with
   * the rest — they are instructions, they go first, and they must not be the
   * part that gets cut when the archive grows.
   */
  memoryBudget: 350000,
  workBudget: 200000,
  selfBudget: 100000,
  standingBudget: 20000,
  /** Idle time after a turn stops before it is read. Bursts coalesce. */
  idleMs: 30000,
  /** How often to look for work the idle timer missed (restart, sleep, crash). */
  sweepMs: 120000,
  /** How much conversation text one consolidation run may send. */
  maxSpanChars: 120000,
  /**
   * Turns one run may send, mirroring Android's "300 messages per run" cap.
   *
   * `maxSpanChars` bounds the request by size; this bounds it by count, and the
   * two disagree on shape: sixty short exchanges fit comfortably in 120k
   * characters but produce an answer that has to cover sixty separate events.
   * The mark only advances past what was actually sent, so the rest is picked up
   * by the next run rather than dropped.
   */
  maxTurnsPerRun: 300,
  /**
   * Sampling for the consolidator. Android pins 0.1 and a mid thinking level for
   * the same job: this is extraction against a fixed schema, where variety is
   * noise. Left undefined here means "whatever the route defaults to", which for
   * a reasoning model can spend the whole output budget before writing JSON.
   */
  temperature: 0.1,
  /**
   * Reasoning effort for the consolidator. Empty means "do not override the
   * route"; a value must be one the host knows (off / low / medium / high).
   */
  reasoningEffort: '',
  /**
   * Model for the consolidator. Empty means "reuse whatever the session itself
   * was routed to", which avoids configuring a second endpoint for a feature
   * that runs in the background.
   */
  provider: '',
  model: '',
  /**
   * Output cap for one consolidation answer.
   *
   * Sized for the shape of the work, not for the size of the answer. A
   * reasoning model spends most of its budget thinking before it writes a single
   * character of JSON: on a real machine 4096 ran out during reasoning and the
   * answer was `max-tokens` with zero text, which looks exactly like a broken
   * route. Android's build landed on 110000 for the same reason.
   */
  maxTokens: 32000,
  /** Expose the read-only /api/memory/* routes the panel uses. */
  routes: true,
}

function normalize(config) {
  const c = { ...DEFAULT_CONFIG, ...(config || {}) }
  c.memoryBudget = Math.max(500, Number(c.memoryBudget) || DEFAULT_CONFIG.memoryBudget)
  c.workBudget = Math.max(500, Number(c.workBudget) || DEFAULT_CONFIG.workBudget)
  c.selfBudget = Math.max(500, Number(c.selfBudget) || DEFAULT_CONFIG.selfBudget)
  c.standingBudget = Math.max(200, Number(c.standingBudget) || DEFAULT_CONFIG.standingBudget)
  c.idleMs = Math.max(1000, Number(c.idleMs) || DEFAULT_CONFIG.idleMs)
  c.sweepMs = Math.max(30000, Number(c.sweepMs) || DEFAULT_CONFIG.sweepMs)
  c.maxSpanChars = Math.max(2000, Number(c.maxSpanChars) || DEFAULT_CONFIG.maxSpanChars)
  c.maxTurnsPerRun = Math.max(1, Number(c.maxTurnsPerRun) || DEFAULT_CONFIG.maxTurnsPerRun)
  c.maxTokens = Math.max(1024, Number(c.maxTokens) || DEFAULT_CONFIG.maxTokens)
  // 0 is a meaningful temperature (fully deterministic), so it must survive a
  // `||` default. Only a non-number falls back.
  c.temperature = Number.isFinite(Number(c.temperature)) && c.temperature !== null && c.temperature !== ''
    ? Number(c.temperature)
    : DEFAULT_CONFIG.temperature
  c.reasoningEffort = String(c.reasoningEffort || '').trim()
  c.enabled = c.enabled !== false
  c.routes = c.routes !== false
  // Resolved here rather than in the service so a config mistake shows up as a
  // path on boot instead of as "nothing ever happened" three days later.
  c.sessionsDir = String(c.sessionsDir || '').trim() || defaultSessionsDir()
  return c
}

/** `$DSH_HOME/sessions`, matching where the host writes its logs. */
export function defaultSessionsDir() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'sessions')
}

export function apply(ctx, config = {}) {
  const cfg = normalize(config)
  const store = new MemoryStore({ dataDir: cfg.dataDir || undefined })
  const service = new MemoryService(store, cfg)

  /**
   * The consolidator's model, chosen in the panel.
   *
   * The plugin config is the install default; this file is the person's own
   * choice and wins without a restart. Read on every call rather than cached:
   * a background run happens minutes after the choice, and an in-memory copy is
   * exactly how "I switched it but it kept using the old model" happens.
   */
  const settingsDir = store.dir
  service.settings = {
    read: () => readSettings(settingsDir),
    write: (value) => writeSettings(settingsDir, value || {}),
  }
  const chosenRoute = () => {
    const saved = readSettings(settingsDir)
    return saved && saved.provider && saved.model
      ? { provider: saved.provider, model: saved.model }
      : null
  }

  /**
   * The route a background run should use, remembered rather than looked up.
   *
   * `resolveTarget` can read a route off a *live* agent, and a background run
   * essentially never has one: it fires after the turn stopped, often after the
   * tab closed. Asking the registry for the session then returns undefined and
   * the run is skipped — which is half of why the previous build consolidated
   * nothing. So the last route seen on a real turn is kept and reused. It is the
   * same model the user was already talking to, which is the intent of leaving
   * `provider`/`model` empty.
   */
  let lastRoute = null
  /** Route discovered from the registry, tried only when nothing was seen yet. */
  let discoveredRoute = null
  const rememberRoute = (agent) => {
    const t = resolveTarget({ provider: '', model: '' }, agent)
    if (t) lastRoute = t
  }

  /**
   * Find a route for a background run.
   *
   * Order matters, and each step exists because of a real failure:
   *
   * 1. **The user's configured default** (`ctx.agentDefaultModel`). This is the
   *    model the product itself uses for an agent with no session selection, so
   *    it is by definition a route someone has made work. On this machine that
   *    turned out to matter: asking the registry instead picked the first
   *    registered provider, which answered HTTP 404 on every call.
   * 2. **Whatever a real turn was routed to** (`lastRoute`), which is the most
   *    specific answer when it exists.
   * 3. **The registry**, as a last resort — and a candidate that fails is struck
   *    off, so a bad guess costs one call rather than one per session.
   */
  const configuredRoute = () => {
    try {
      const d = ctx.get('agentDefaultModel')
      // DSH 0.3.0: agentDefaultModel became a service whose selection is read
      // through currentSelection(). Older hosts exposed provider/model directly.
      const sel = d && typeof d.currentSelection === 'function' ? d.currentSelection() : d
      if (sel && sel.provider && sel.model) return { provider: String(sel.provider), model: String(sel.model) }
    } catch { /* not installed */ }
    return null
  }

  /**
   * The install's fixed route: the plugin config if it names one, otherwise the
   * product's own default model. Both are deliberate; the session's route is
   * only a fallback because it changes with whatever conversation is open.
   */
  const configRoute = () => (cfg.provider && cfg.model
    ? { provider: String(cfg.provider), model: String(cfg.model) }
    : null) || configuredRoute()

  /** A route someone explicitly chose for this job: the panel first, then the install. */
  const explicitRoute = () => chosenRoute() || configRoute()

  /**
   * What the next consolidation will use, and where that answer came from.
   * `source` matters in the panel: "settings" is a choice, "session" is a
   * fallback that can move on its own.
   */
  service.consolidatorInfo = () => {
    const saved = chosenRoute()
    if (saved) return { ...saved, source: 'settings' }
    const fixed = configRoute()
    if (fixed) return { ...fixed, source: 'config' }
    if (lastRoute) return { ...lastRoute, source: 'session' }
    return { provider: '', model: '', source: 'none' }
  }

  /** Providers and their models, for the panel's picker. */
  service.listModelRoutes = async () => {
    const llm = (() => { try { return ctx.get('llm') } catch { return undefined } })()
    if (!llm || typeof llm.listProviders !== 'function') return []
    let providers = []
    try { providers = llm.listProviders() || [] } catch { return [] }
    const out = []
    for (const p of providers) {
      const id = String((p && (p.id || p.provider)) || '')
      if (!id) continue
      let list = []
      try {
        if (typeof llm.listModels === 'function') list = await llm.listModels(id)
      } catch { /* the provider may not enumerate; its config may still list models */ }
      if ((!Array.isArray(list) || list.length === 0) && p && Array.isArray(p.models)) list = p.models
      const models = (Array.isArray(list) ? list : []).map((m) => {
        const mid = String((m && (m.id || m.model)) || m || '')
        return { id: mid, name: String((m && (m.name || m.displayName)) || mid) }
      }).filter((m) => m.id)
      // A provider with no catalogue is still selectable: the host accepts any
      // model id through the config, and hiding it would leave the picker unable
      // to express a route that already works.
      out.push({ id, name: String((p && (p.displayName || p.name)) || id), models })
    }
    return out
  }

  /**
   * The exact block the next request will carry, plus the checks that are worth
   * doing on that string.
   *
   * Read-only on purpose. It does not call `noteExposure` — looking at the
   * preview is not the model using a memory, and counting it would let a visit
   * to this panel reorder the archive — and it does not call the model.
   */
  service.preview = () => {
    const block = buildMemoryBlock(store, cfg)
    const text = String(block.text || '')
    const s = block.stats || {}
    const at = (st) => ({
      used: Number(st && st.used) || 0,
      included: Number(st && st.included) || 0,
      total: Number(st && st.total) || 0,
      budget: Number(st && st.budget) || 0,
    })
    const stores = [
      { key: 'standing', label: '钉住规则', ...at(s.standing) },
      { key: 'memory', label: '关于用户', ...at(s.memory) },
      { key: 'work', label: '工作记录', ...at(s.work) },
      { key: 'self', label: '关于它自己', ...at(s.self) },
    ]

    const normalize = (value) => String(value == null ? '' : value).trim().replace(/\s+/g, ' ')
    const rows = store.all()
    const active = rows.filter(e => !e.archived)
    const groups = new Map()
    for (const e of active) {
      const body = normalize(e.content)
      const key = `${e.store}\u0000${body}`
      const hit = groups.get(key)
      if (hit) hit.ids.push(e.id)
      else groups.set(key, { store: e.store, content: body.slice(0, 120), ids: [e.id] })
    }
    const duplicates = [...groups.values()].filter(g => g.ids.length > 1)
    const short = active.filter(e => normalize(e.content).length < 4)
      .map(e => ({ id: e.id, store: e.store, dim: e.dim, content: normalize(e.content).slice(0, 40) }))
    // `renderBlock` always takes the first entry even when it alone exceeds the
    // cap, so an over-budget store is a real state and not an impossible one.
    const overBudget = stores.filter(st => st.budget > 0 && st.used > st.budget)
    const fails = (() => {
      try { return store.fails ? store.fails() : {} } catch { return {} }
    })()
    const failures = Object.entries(fails)
      .filter(([, v]) => v && Number(v.count) > 0)
      .map(([sessionId, v]) => ({ sessionId, count: Number(v.count) || 0, reason: String(v.reason || '').slice(0, 160) }))

    return {
      ok: true,
      text,
      chars: text.length,
      tokens: estimateTokens(text),
      stores,
      totals: {
        entries: rows.length,
        active: active.length,
        archived: rows.length - active.length,
        pinned: active.filter(e => e.pinned).length,
        included: stores.reduce((n, st) => n + st.included, 0),
        cut: stores.reduce((n, st) => n + Math.max(0, st.total - st.included), 0),
        entities: store.entities ? store.entities().length : 0,
      },
      checks: {
        duplicates: duplicates.slice(0, 20),
        duplicateCount: duplicates.reduce((n, g) => n + g.ids.length - 1, 0),
        short: short.slice(0, 20),
        shortCount: short.length,
        overBudget,
        failures: failures.slice(0, 20),
        failureCount: failures.length,
        lastRun: service.lastRun ? service.lastRun() : null,
      },
    }
  }

  const discoverRoute = async (llm) => {
    const configured = configuredRoute()
    if (configured) return configured
    if (discoveredRoute === false) {
      // Nothing cached. A struck-off list means earlier candidates failed, so
      // the registry is walked again on the next attempt rather than given up
      // on — but only for providers not already struck.
      if (struck.size === 0) return null
    }
    if (discoveredRoute) return discoveredRoute
    try {
      if (typeof llm.listProviders !== 'function') { discoveredRoute = false; return null }
      const providers = llm.listProviders()
      if (!Array.isArray(providers) || providers.length === 0) { discoveredRoute = false; return null }
      for (const p of providers) {
        if (!p || !p.id) continue
        if (struck.has(String(p.id))) continue
        let model = ''
        try {
          const models = typeof llm.listModels === 'function' ? await llm.listModels(p.id) : []
          const first = Array.isArray(models) ? models.find(m => m && (m.id || m.model)) : null
          if (first) model = String(first.id || first.model)
        } catch { /* the provider may not enumerate; fall through */ }
        if (!model) continue
        discoveredRoute = { provider: String(p.id), model }
        return discoveredRoute
      }
    } catch { /* no registry, or it refused */ }
    discoveredRoute = false
    return null
  }

  /** Providers that failed a call, so they are not tried again this session. */
  const struck = new Set()

  /** One-shot auxiliary model call. Built here because it needs `ctx`. */
  service.ask = async ({ prompt, agent }) => {
    const llm = (() => { try { return ctx.get('llm') } catch { return undefined } })()
    if (!llm) { service.noteAsk?.('no llm service'); return null }
    if (agent) rememberRoute(agent)
    const target = explicitRoute() || resolveTarget(cfg, agent) || lastRoute || await discoverRoute(llm)
    if (!target) { service.noteAsk?.('no route'); return null }
    const options = {
      provider: target.provider,
      model: target.model,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: cfg.maxTokens,
      purpose: 'memory-consolidation',
      sessionId: agent && agent.session ? agent.session.id : undefined,
    }
    // Extraction against a fixed schema: variety is noise, and Android pins 0.1
    // for the same job. `undefined` keeps the route's own default, which is what
    // an unset config should mean.
    if (Number.isFinite(cfg.temperature)) options.temperature = cfg.temperature
    if (cfg.reasoningEffort) options.reasoningEffort = cfg.reasoningEffort
    const chunks = []
    /** Set when the finish reason already explains an empty answer. */
    let explained = false
    try {
      for await (const chunk of llm.stream(options)) {
        if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') chunks.push(chunk.text)
        else if (chunk && chunk.type === 'block-end' && chunk.block && chunk.block.type === 'text') {
          // Some adapters emit only whole blocks; take it if we have no deltas.
          if (chunks.length === 0 && typeof chunk.block.text === 'string') chunks.push(chunk.block.text)
        } else if (chunk && chunk.type === 'finish') {
          // `reason` is a tagged object (`{ kind: 'stop' }`, `{ kind: 'max-tokens' }`,
          // `{ kind: 'error', failure }`), not a string. Comparing it to 'stop'
          // was always true, so every successful call was thrown away and the
          // archive stayed empty while failures.json filled up. Read `kind`.
          const kind = chunk.reason && typeof chunk.reason === 'object'
            ? String(chunk.reason.kind || '')
            : String(chunk.reason || '')
          if (kind && kind !== 'stop' && chunks.length === 0) {
            if (kind === 'tool-calls') {
              // The model chose a tool instead of prose. For an auxiliary call
              // that is a normal empty answer, not a failure to retry.
              explained = true
              continue
            }
            // The failure object carries the actual reason — a rejected key, a
            // model that does not exist, a rate limit. "finish error" alone is
            // not actionable, and a background run has no other way to say it.
            const detail = chunk.reason && chunk.reason.failure
            const why = detail
              ? `${detail.code || ''} ${detail.message || ''}`.trim()
              : ''
            service.noteAsk?.(`finish ${kind} from ${target.provider}/${target.model}${why ? `: ${why}` : ''}`)
            // A provider that answers with an HTTP failure of its own is not a
            // candidate for the next session either. `max-tokens` is NOT that:
            // the provider worked and the answer was cut short, so striking it
            // would retire the one route that functions. (That happened: one
            // good provider was struck after a budget stop and the remaining 62
            // sessions all reported "no route".)
            if (kind !== 'max-tokens' && !lastRoute && !explicitRoute()) {
              struck.add(options.provider)
              if (discoveredRoute && discoveredRoute.provider === options.provider) discoveredRoute = false
            }
            return null
          }
        }
      }
    } catch (err) {
      // A discovered route that does not actually work must not be tried again
      // on every session: on a real boot that turned one bad guess into 64 failed
      // sessions. Remember the failure and rethrow so the caller records the
      // reason against this session.
      if (!lastRoute && !configuredRoute()) {
        struck.add(options.provider)
        if (discoveredRoute && discoveredRoute.provider === options.provider) discoveredRoute = false
      }
      service.noteAsk?.(`stream threw from ${target.provider}/${target.model}: ${err instanceof Error ? err.message : String(err)}`)
      throw err
    }
    const text = chunks.join('').trim()
    if (!text && discoveredRoute && discoveredRoute.provider === options.provider && !lastRoute) {
      // A route that streams nothing is no better than one that throws. Drop it
      // so the next session tries another provider rather than failing all of
      // them the same way.
      discoveredRoute = false
    }
    // Only an unexplained empty answer is worth a note. "The model finished by
    // asking for a tool, so it had no prose for us" is a legitimate empty
    // answer, and flagging it would train the reader to ignore the note.
    if (!text && !explained) service.noteAsk?.(`empty answer from ${target.provider}/${target.model}`)
    return text || null
  }

  /** Find the live agent for a session id, via the registry the host already keeps. */
  service.agentFor = (sessionId) => {
    const agents = (() => { try { return ctx.get('agents') } catch { return undefined } })()
    if (!agents) return undefined
    // rc.5 exposed get(id) and list(); `roots()` was removed upstream. Try the
    // narrow lookup first and fall back to a scan so either generation works.
    try {
      if (typeof agents.get === 'function') {
        const hit = agents.get(sessionId)
        if (hit) return hit
      }
    } catch { /* fall through to the scan */ }
    try {
      if (typeof agents.list === 'function') {
        return agents.list().find(a => a && a.session && String(a.session.id) === String(sessionId))
      }
    } catch { /* no registry */ }
    return undefined
  }

  ctx.effect(() => () => service.dispose(), 'dsh-memory: stop the consolidator timer')

  if (cfg.enabled) {
    ctx.effect(
      () => ctx.systemPrompt.section({
        name: 'memory.longterm',
        order: cfg.promptOrder,
        // Bot sessions are silent by default (see session-scope.js): a room
        // member must not receive the operator's whole personal archive and
        // pinned standing instructions on every wake. `injectIntoBots` is an
        // explicit opt-in for a deployment that wants the old behaviour.
        text: scopedPromptText({
          injectIntoBots: cfg.injectIntoBots === true,
          body: () => {
            const block = buildMemoryBlock(store, cfg)
            // Exposure is a measurement, not a vote — see store.js. Recording it
            // must never change the ordering it was computed from.
            try { store.noteExposure(block.ids) } catch { /* measurement only */ }
            return block.text
          },
        }),
      }),
      'dsh-memory: prompt section',
    )
  }

  ctx.effect(
    () => ctx.tools.register(createMemoryTool(service)),
    'dsh-memory: memory tool',
  )

  // A turn stopping is the moment its transcript stops growing. The service
  // debounces from there, so five quick turns cost one consolidation. The same
  // moment is when a live agent is available to read the model route from, and
  // the only such moment a background run will ever get.
  ctx.on('agent/turn-stopping', ({ agent }) => {
    if (!agent || !agent.session) return
    rememberRoute(agent)
    service.noteActivity(agent.session.id)
  })

  // A disposed session will never gain another turn; flush whatever is queued
  // so the last thing said is not the one thing forgotten. The log it reads is
  // already on disk at this point, so the flush does not need the agent.
  //
  // The exposure counters go with it: they are written on a delay, and the
  // session ending is a natural point to stop deferring.
  ctx.on('session/disposed', (session) => {
    if (!session || !session.id) return
    try { store.flush?.() } catch { /* a measurement, not state */ }
    void service.consolidateSession(session.id).catch(() => {})
  })

  // Start looking for work the idle timer cannot have seen: logs written before
  // the plugin was installed, turns from a process that exited mid-debounce, a
  // machine that slept through its timer. The first sweep runs on the next tick
  // rather than inline, so boot is not delayed by decompressing history.
  if (cfg.enabled) {
    service.startSweep()
    setTimeout(() => { void service.sweep().catch(() => {}) }, 5000)
    const logger = (() => { try { return ctx.get('logger') } catch { return undefined } })()
    const info = logger && typeof logger.info === 'function' ? logger.info.bind(logger) : () => {}
    info(`dsh-memory: watching ${cfg.sessionsDir} for sessions to consolidate`)
  }

  if (cfg.routes) {
    const result = registerMemoryRoutes(ctx, {
      store, service, config: cfg,
      // The panel sorts by the same score the prompt block does, so what the
      // user sees ranked first is what the model sees ranked first.
      scoreOf: (entry) => score(entry),
    })
    // One line on boot saying how many routes went live. The alternative —
    // reading a 404 and guessing whether the route, the auth, or the manifest
    // is at fault — costs far more than this line does.
    const logger = (() => { try { return ctx.get('logger') } catch { return undefined } })()
    const info = logger && typeof logger.info === 'function' ? logger.info.bind(logger) : () => {}
    info(`dsh-memory: ${result ? result.registered : '?'} route(s) live`)
  }

  return { store, service, config: cfg }
}

/**
 * Pick the model for a consolidation call.
 *
 * Order: explicit config, then whatever the session was last routed to, then
 * the agent's own default. Returning undefined is a real answer — the caller
 * then skips the run instead of guessing a provider.
 */
export function resolveTarget(cfg, agent) {
  if (cfg.provider && cfg.model) return { provider: cfg.provider, model: cfg.model }
  try {
    const header = agent && agent.session && agent.session.requestHeader
      ? agent.session.requestHeader()
      : undefined
    const c = header && header.config
    if (c && c.provider && c.model) return { provider: c.provider, model: c.model }
  } catch { /* no header yet */ }
  try {
    const o = agent && agent.options
    if (o && o.provider && o.model) return { provider: o.provider, model: o.model }
  } catch { /* no options */ }
  return undefined
}
