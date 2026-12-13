/**
 * dsh-depgraph - host half.
 *
 * Owns the scanned dependency graph, the `depgraph` tool, the status prompt
 * section and the route set the 3D page talks to. Everything is effect-scoped:
 * unloading the plugin removes the section, the tool, the routes and the timer;
 * the data files stay on disk.
 */
import { fileURLToPath } from 'node:url'
import { DepgraphStore } from './store.js'
import { scopedPromptText } from './session-scope.js'
import { DepgraphService } from './service.js'
import { buildStatusBlock } from './prompt.js'
import { createDepgraphTool } from './tools.js'
import { registerDepgraphRoutes } from './http.js'

export const name = 'dsh-depgraph'

export const inject = ['tools', 'systemPrompt', 'connection']

export const DEFAULT_CONFIG = {
  /** Where state/graph/declared live; defaults to $DSH_HOME/depgraph. */
  dataDir: '',
  /** Butler feed: the Super-agent orchestrator SQLite (read-only) and its panel URL for the conversation entry. */
  butler: { db: '', panelUrl: '' },
  /** Prompt section order (perception uses 55). */
  promptOrder: 56,
  /** Rescan interval in hours; 0 disables the timer (manual scan still works). */
  scanEveryHours: 6,
  /** Scan once shortly after boot when the graph is missing or older than this. */
  bootScanIfOlderHours: 1,
  /** Probe the ssh hosts from the ssh config with a TCP connect. */
  probeRemotes: true,
  /**
   * Which ssh config decides who is a remote host, and which one `ssh -F` reads
   * when connecting. Empty means ~/.ssh/config. Point it at your authoritative
   * copy if `~/.ssh/config` is a stale leftover — a stale list decides both which
   * machines enter the graph and which ones look dead.
   */
  sshConfig: '',
  /**
   * Per-host behaviour and notes, keyed by alias:
   *
   *   hostProfiles:
   *     desktop: { intermittent: true, addr: 192.0.2.11, note: 台式机，随时关机 }
   *
   * `intermittent` marks a machine that is off most of the day on purpose. Its
   * relationships are real, so it belongs in the graph; its silence is normal, so
   * being unreachable is never counted as a fault, never listed with the dead
   * hosts, and never breaks the diff. An entry with an `addr` also adds a host
   * that is not in the ssh list at all — the case of a desktop you switch off and
   * could never scan anyway.
   */
  hostProfiles: {},
  /**
   * Scan the ssh hosts that actually answer, so cross-machine dependencies are
   * real edges. Uses the operator's own ~/.ssh/config and keys; a host that is
   * off is recorded as unreachable and never fails the scan.
   * Set `remoteScan: false` to keep the graph local-only.
   */
  remoteScan: {
    enabled: true,
    /** Restrict to these ssh aliases; empty means every host in the config. */
    hosts: [],
    maxHosts: 8,
    concurrency: 3,
    connectTimeout: 8,
    timeoutMs: 25000,
    /** Per-alias scan identity, e.g. { laptopA: { user: 'root' } }. */
    overrides: {},
  },
  /** Free-form host label used in the UI. */
  hostAlias: '',
  /** Extra frpc config files to parse. */
  tunnelFiles: [],
  /** Extra agent config files ({name, kind, file}) to inspect. */
  agentConfigs: [],
  /** Extra nginx directories. */
  nginxDirs: [],
  /** How many break warnings to put in the prompt. */
  maxWarnings: 4,
  /** How many isolated nodes to put in the prompt. */
  maxIsolated: 4,
  /**
   * The structured event feed (butler design §9.1). Events are derived from each
   * scan's diff + audit and kept newest-first up to `cap`. Read-only: an event
   * is a candidate for an orchestrator to turn into a Ticket, never an order to
   * execute anything.
   */
  events: { cap: 2000 },
  /**
   * laya (the decision gate): deterministic checks over the scanned graph and
   * over rehearsed changes. Advisory in v1 — findings are reported, never
   * enforced. `conventionRun` is how many identical answers in a row turn a
   * reversible choice into a convention (design doc §9.2: 3).
   */
  gate: {
    enabled: true,
    certWarnDays: 21,
    certBlockDays: 7,
    driftThreshold: 12,
    conventionRun: 3,
  },
  /**
   * laya (the residual-relation classifier): a light model asked about the
   * relations the scanner could not prove. Off by default -- it loads a
   * checkpoint, and a scan must never depend on a model being installed.
   *
   * The gate above stays deterministic on purpose. A gate with a probability
   * in it is not a gate. The model only ever produces a guess, marked
   * `guessBy`, and it is never written into the graph as an edge.
   */
  laya: {
    enabled: false,
    /** Script path; empty means the copy shipped inside the plugin. */
    script: '',
    /** Where the checkpoints live. */
    modelRoot: '/opt/laya/models',
    /** How long one batch may take, model load included. */
    timeoutMs: 60000,
    /** Below this the model is guessing; such rows stay unresolved. */
    acceptConfidence: 0.5,
    /** Cap on how many relations go into one batch. */
    maxItems: 200,
    /** Keep the classifier resident while the agent works (~1.8 GB), or load per batch. */
    warm: true,
    /** Idle milliseconds before a warm worker is shut down. */
    idleMs: 45000,
    /** How long a question waits for this turn's own judgement: warm / cold / never. */
    freshWhen: 'warm',
    /** Budget once the worker is warm (~1 s of work). */
    freshBudgetMs: 2500,
    /** Budget when the worker still has to load the checkpoint (~4.8 s). */
    freshColdBudgetMs: 6500,
    /** A contradicting answer must reach this confidence to replace a cached one. */
    stableConfidence: 0.75,
  },
}

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...(config || {}) }
  // The classifier script ships with the plugin, so the default path follows
  // the deployment rather than a hardcoded location. fileURLToPath, not
  // URL.pathname: a Windows path with Chinese in it arrives percent-encoded
  // through pathname and then fails every existence check.
  if (cfg.laya && !cfg.laya.script) {
    const here = fileURLToPath(new URL('.', import.meta.url))
    cfg.laya = { ...cfg.laya, script: `${here.replace(/[\\/]$/, '')}/../tools/laya_classify.py` }
  }
  const store = new DepgraphStore({ dataDir: cfg.dataDir || undefined })
  const service = new DepgraphService(store, cfg)
  // A worker from a previous process may still be holding the checkpoint: kill
  // it, but only if its command line names this exact script.
  try { service.reapLayaOrphan() } catch { /* an orphan is a leak, not an error */ }
  ctx.effect(() => () => service.dispose(), 'dsh-depgraph: stop the resident classifier')

  // Choice questions (design doc §9.1) ride on whatever answerer the host has.
  // `ctx.userQuestions` is the DSH seam the web UI and the terminal both plug
  // into; when it is absent the service degrades to returning the questions so
  // a chat-only session can render them itself. Resolved lazily: the answerer
  // may be mounted after this plugin.
  const userQuestions = () => {
    try { return ctx.get('userQuestions') } catch { return undefined }
  }
  service.askUser = (questions, options = {}) => {
    const uq = userQuestions()
    if (!uq) throw new Error('no user-questions answerer in this host')
    // `agent` is what routes the question into that conversation. Without it
    // the seam falls back to its unscoped waterfall, which a UI is free not to
    // answer — so pass it whenever the caller has one.
    return uq.ask({
      questions,
      ...(options.agent ? { agent: options.agent } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    })
  }
  service.hasAnswerer = () => !!userQuestions()

  // In-process event seam (cordis tutorial ch.4): announce each new structured
  // event so a future orchestrator bridge can `ctx.on('depgraph/event', …)`
  // without polling the HTTP feed. Best-effort and guarded — a host without an
  // emitter still gets the durable feed via the tool and the route.
  if (typeof ctx.emit === 'function') {
    service.emitEvent = (event) => { try { ctx.emit('depgraph/event', event) } catch { /* never break a scan */ } }
  }

  ctx.effect(
    () => ctx.systemPrompt.section({
      name: 'depgraph.sandbox',
      order: cfg.promptOrder,
      // A Bot gets no machine dependency sandbox in its opening context.
      text: scopedPromptText({
        injectIntoBots: cfg.injectIntoBots === true,
        body: () => buildStatusBlock(store, cfg),
      }),
    }),
    'dsh-depgraph: prompt section',
  )

  ctx.effect(
    () => ctx.tools.register(createDepgraphTool(service, cfg)),
    'dsh-depgraph: depgraph tool',
  )

  registerDepgraphRoutes(ctx, service, cfg)

  // Boot scan: never blocks apply; only runs when the stored graph is stale.
  ctx.effect(() => {
    const staleMs = Math.max(0, Number(cfg.bootScanIfOlderHours) || 0) * 3600000
    const meta = store.meta()
    const age = Date.now() - (meta.lastScanAt || 0)
    const timer = setTimeout(() => {
      if (!store.graph() || age > staleMs) void service.scan()
    }, 4000)
    return () => clearTimeout(timer)
  }, 'dsh-depgraph: boot scan')

  // Boot classification: the model only judges the soft edges, and the soft
  // edges are already known from the stored graph. It runs once at start so
  // the verdict is there without waiting for a rescan, and it costs nothing
  // when the model is switched off.
  //
  // setImmediate rather than a timer: a managed timer can be torn down with
  // the plugin scope, and this one-shot warm-up must outlive that.
  if (cfg.laya?.enabled) {
    setImmediate(() => {
      if (store.graph()) void service.classify().catch(() => {})
    })
  }

  // Periodic rescan. The timer only shortens staleness; the scan itself is the
  // source of truth and can be triggered by hand from the tool or the page.
  ctx.effect(() => {
    const hours = Number(cfg.scanEveryHours) || 0
    if (hours <= 0) return () => {}
    const timer = setInterval(() => { void service.scan() }, Math.max(15 * 60000, hours * 3600000))
    return () => clearInterval(timer)
  }, 'dsh-depgraph: rescan timer')
}
