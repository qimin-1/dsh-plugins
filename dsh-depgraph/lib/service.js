/**
 * Scan orchestration: collect → build → diff → persist.
 *
 * This is the only place that writes. A scan is idempotent: the graph is always
 * rebuilt from scratch, and the previous graph is kept only to compute the diff.
 *
 * Remote machines are scanned in the same run as the local one, so a single
 * `scan` produces one graph covering every host that answered.
 */
import { scanLocal, probeTcp } from './collect.js'
import { scanRemotes } from './remote.js'
import { buildGraph, graphRevision } from './graph.js'
import { diff, formatDiff } from './impact.js'
import { auditGraph, gateChange, freshness } from './gate.js'
import { validateGraph, redactGraph } from './validate.js'
import { deriveEvents, filterEvents, eventCounts } from './events.js'
import { DecisionStore } from './decisions.js'
import { buildQuestions, answersToDecisions, situationFor } from './questions.js'
import { HintsStore } from './hints.js'
import { LayaWorker } from './laya_warm.js'
import { classifyGraph, classifyRelations, layaOptions } from './laya.js'

/** What the page needs to draw the status bar after a reload. */
function compactDiff(delta) {
  if (!delta) return null
  const pick = list => (list || []).slice(0, 8).map(n => ({ id: n.id, name: n.name, type: n.type }))
  return {
    first: !!delta.first,
    at: Date.now(),
    total: delta.total || 0,
    added: pick(delta.added),
    removed: pick(delta.removed),
    changed: (delta.changed || []).slice(0, 8).map(n => ({
      id: n.id,
      name: n.name,
      type: n.type,
      keys: (n.changes || []).map(c => c.key).slice(0, 6),
    })),
    edgesAdded: (delta.edgesAdded || []).length,
    edgesRemoved: (delta.edgesRemoved || []).length,
  }
}

/** Remote scanning config with defaults; `false` disables it entirely. */
export function remoteOptions(config = {}) {
  const raw = config.remoteScan
  if (raw === false || raw?.enabled === false) return null
  const o = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: true,
    hosts: Array.isArray(o.hosts) ? o.hosts : [],
    maxHosts: Number(o.maxHosts) || 8,
    concurrency: Number(o.concurrency) || 3,
    connectTimeout: Number(o.connectTimeout) || 8,
    timeoutMs: Number(o.timeoutMs) || 25000,
    // same file decides who is a host and how ssh connects to it
    sshConfig: o.sshConfig || config.sshConfig || '',
    // Optional per-alias scan identity, e.g. { laptopA: { user: 'root' } }.
    // Only affects the scanner; the operator's normal ssh alias is untouched.
    overrides: o.overrides && typeof o.overrides === 'object' ? o.overrides : {},
  }
}

export class DepgraphService {
  constructor(store, config = {}) {
    this.store = store
    this.config = config
    this.running = null
    this.lastError = ''
    this.decisions = new DecisionStore({
      dataDir: store.dir,
      runNeeded: config.gate?.conventionRun,
    })
    this.laya = layaOptions(config)
    // Cached judgements about the ambiguous half of a question (hints.js).
    // Building a question reads this file and never waits for a model.
    this.hints = new HintsStore({ dataDir: store.dir })
    // Optional resident classifier. Off unless asked for: it holds ~1.8 GB
    // while it is up, which is a lot to keep for a background improvement.
    // Read from the normalized options, not the raw config, so the default
    // (`warm` absent) still means "on".
    this.layaWarm = this.laya.warm === true
    this.worker = null
    // Optional in-process event seam (cordis ctx.emit), wired by index.js. A
    // future orchestrator bridge subscribes to 'depgraph/event' without polling.
    this.emitEvent = null
    this.eventsCap = Number(config.events?.cap) || 2000
  }

  /** The resident classifier, created on first use. */
  layaWorker() {
    if (!this.layaWarm) return null
    if (this.worker) return this.worker
    this.worker = new LayaWorker({
      script: this.laya.script,
      modelRoot: this.laya.modelRoot,
      timeoutMs: this.laya.timeoutMs,
      idleMs: this.laya.idleMs,
      pidFile: `${this.store.dir}/laya-worker.pid`,
    })
    return this.worker
  }

  /**
   * Start the classifier now, so the next background refresh is instant.
   *
   * Also pushes the idle deadline out: the worker is meant to be warm while the
   * agent is working and gone a minute after it stops. Never throws and never
   * blocks a caller.
   */
  warmLaya() {
    const worker = this.layaWorker()
    if (!worker) return Promise.resolve({ ok: false, reason: 'warm worker disabled', reused: false })
    return worker.warm().catch(error => ({ ok: false, reason: error instanceof Error ? error.message : String(error) }))
  }

  /** Keep the deadline moving while the agent is active. Cheap and sync. */
  touchLaya() {
    const worker = this.layaWorker()
    if (!worker) return
    if (worker.alive) worker.touch()
    else this.warmLaya()
  }

  /** Kill any classifier left behind by a previous process, then forget it. */
  reapLayaOrphan() {
    const worker = this.layaWorker()
    return worker ? worker.reapOrphan() : { reaped: false }
  }

  layaState() {
    const worker = this.layaWorker()
    return worker ? worker.state() : { alive: false, warm: false }
  }

  dispose() {
    // Guarded: nothing else in this class tolerates a half-built worker, and
    // teardown must never throw into the host's unload path.
    if (this.worker && typeof this.worker.dispose === 'function') this.worker.dispose()
    this.worker = null
  }

  /** Full scan. Concurrent calls share the same run. */
  scan(options = {}) {
    if (this.running) return this.running
    this.running = (async () => {
      const startedAt = Date.now()
      const previous = this.store.graph()
      const deps = options.deps || {}
      try {
        const state = await scanLocal({
          alias: this.config.hostAlias || '',
          tunnelFiles: this.config.tunnelFiles || [],
          agentConfigs: this.config.agentConfigs || [],
          nginxDirs: this.config.nginxDirs?.length ? this.config.nginxDirs : undefined,
          sshConfig: this.config.sshConfig || '',
          hostProfiles: this.config.hostProfiles || {},
          probeRemotes: this.config.probeRemotes !== false,
        }, deps)

        // Remote scanning rides on reachability: without a probe we would be
        // opening ssh sessions to machines that are off, which is exactly the
        // kind of slow, noisy behaviour a background scan must not have.
        const remote = this.config.probeRemotes === false ? null : remoteOptions(this.config)
        if (remote && options.remote !== false) {
          const found = await scanRemotes(state.sshHosts || [], {
            ...remote,
            probe: deps.probe || probeTcp,
            selfHosts: state.host?.ips || [],
          })
          state.remotes = found.states
          state.remoteStatus = found.status
          // Why a host was not scanned lives in remoteStatus (shown as coverage
          // in the prompt and on the host node). It is not a broken link, and
          // mixing it into `warnings` would bury the breaks that are real.
        } else {
          state.remotes = []
          state.remoteStatus = []
        }

        const declared = this.store.declared()
        let graph = buildGraph(state, declared, options)
        // Pre-publish validation (security red line, defence in depth): the
        // collectors already sanitise, but this is the final gate before the
        // graph reaches disk / the page / the prompt. A secret-looking value is
        // masked rather than published; structural problems are surfaced.
        const validation = validateGraph(graph)
        if (!validation.ok) graph = redactGraph(graph)
        // Stable content revision of the final (post-redaction) graph: the
        // snapshot identity an orchestrator binds a Mandate to (§9.1/§9.3).
        graph.revision = graphRevision(graph)
        const delta = diff(previous, graph)
        // laya post-hoc audit: deterministic checks on the fresh graph. It runs
        // on every scan so the prompt block and the page always show the same
        // verdict; findings are stored, never acted on automatically.
        const audit = auditGraph(graph, delta, this.config.gate, declared)
        // Fold validation findings into the same audit so there is one place the
        // page and the prompt ask "is anything wrong right now".
        if (validation.issues.length) {
          const order = { block: 3, warn: 2, record: 1, pass: 0 }
          audit.findings.push(...validation.issues)
          for (const f of validation.issues) audit.counts[f.level] = (audit.counts[f.level] || 0) + 1
          let verdict = 'pass'
          for (const f of audit.findings) if (order[f.level] > order[verdict]) verdict = f.level
          audit.verdict = verdict
        }
        this.store.saveState(state)
        this.store.saveGraph(graph)
        if (previous) this.store.saveSnapshot(previous)
        const meta = this.store.meta()
        this.store.saveMeta({
          lastScanAt: graph.scanAt,
          lastScanMs: Date.now() - startedAt,
          lastError: '',
          scanCount: (meta.scanCount || 0) + 1,
          revision: graph.revision,
          lastDiff: compactDiff(delta),
          lastAudit: { at: Date.now(), verdict: audit.verdict, findings: audit.findings.slice(0, 40), counts: audit.counts },
          lastValidate: { at: Date.now(), ok: validation.ok, counts: validation.counts, issues: validation.issues.slice(0, 20) },
          remoteStatus: state.remoteStatus,
        })
        this.lastError = ''
        // Depgraph Source (§9.1): turn this scan's proved changes into a durable,
        // idempotent event stream, and announce each genuinely new event on the
        // cordis seam so an in-process orchestrator can subscribe without polling.
        // Derived at this named call point — never from a timer or callback race.
        const fresh = freshness(graph.scanAt, Date.now(), this.config.gate?.staleHours)
        const appended = this.recordEvents({ graph, delta, audit, fresh, meta: { lastError: '' }, now: Date.now() })
        // The residual relations are classified after the scan has already
        // answered, and not waited for: the model costs a few seconds to load
        // and the scan must not hang on it. The verdict lands in meta.lastLaya
        // when it is ready, and action=classify runs it synchronously.
        if (this.laya.enabled) {
          void this.classify(graph).catch(() => {})
        }
        return {
          ok: true,
          graph,
          diff: delta,
          audit,
          validation,
          state,
          durationMs: Date.now() - startedAt,
          summary: formatDiff(delta),
          revision: graph.revision,
          events: { added: appended.added, total: appended.total },
        }
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error)
        const meta = this.store.meta()
        this.store.saveMeta({ ...meta, lastError: this.lastError })
        return { ok: false, error: this.lastError, durationMs: Date.now() - startedAt }
      } finally {
        this.running = null
      }
    })()
    return this.running
  }

  /** Graph as stored; never scans implicitly so read paths stay fast. */
  graph() {
    return this.store.graph()
  }

  /** The structured event feed, filtered (butler design §9.1/§9.2). Read-only. */
  events(filter = {}) {
    return filterEvents(this.store.events(), filter)
  }

  /** Severity counts over the whole feed, for the page badge / status block. */
  eventSummary() {
    const all = this.store.events()
    return { ...eventCounts(all), revision: this.store.meta().revision || this.graph()?.revision || '' }
  }

  /**
   * Derive this scan's events, persist them deduped, and emit each genuinely new
   * one on the cordis seam. Returns {added, total, fresh}. Separated from scan()
   * so the derive→persist→emit chain is testable without a real machine scan.
   */
  recordEvents({ graph, delta = null, audit = null, fresh = null, meta = null, now = Date.now() } = {}) {
    const derived = deriveEvents({ graph, delta, audit, fresh, meta, now })
    const appended = this.store.appendEvents(derived, this.eventsCap)
    if (typeof this.emitEvent === 'function') {
      for (const e of appended.fresh) { try { this.emitEvent(e) } catch { /* emission is best-effort */ } }
    }
    return appended
  }

  /**
   * Ask laya about the relations the scanner could not prove.
   *
   * The result is a second opinion, never a fact: accepted rows carry a
   * confidence and a `guessBy`, and they are kept out of the graph itself so
   * an error in the model cannot turn into a wrong edge. Nothing here throws
   * -- a missing model is a normal state, not a failure.
   */
  async classify(graph = null) {
    const target = graph || this.graph()
    if (!target) {
      return { ok: false, reason: 'no graph yet', total: 0, accepted: [], unresolved: [] }
    }
    // Mark the run before it starts, so a stale verdict from an earlier run
    // cannot sit in meta and read as current.
    const meta = this.store.meta()
    this.store.saveMeta({
      ...meta,
      lastLaya: { at: Date.now(), ok: null, reason: 'running', model: '', loadMs: 0, total: 0, accepted: [], unresolved: [] },
    })
    const result = await classifyGraph(target, this.laya)
    const after = this.store.meta()
    this.store.saveMeta({
      ...after,
      lastLaya: {
        at: Date.now(),
        ok: result.ok,
        reason: result.reason,
        model: result.model || '',
        loadMs: result.loadMs || 0,
        total: result.total || 0,
        accepted: (result.accepted || []).slice(0, 40),
        unresolved: (result.unresolved || []).slice(0, 40),
      },
    })
    return result
  }

  ensure() {
    return this.graph() || null
  }

  /**
   * How long the caller may wait for a fresh judgement on these questions.
   *
   * `0` means "do not wait at all" and the question is built from the cache or
   * from the graph order. The two budgets differ because the costs differ: a
   * warm worker answers in about a second, a cold one has to load the
   * checkpoint first (~4.8 s here), and paying 2.5 s into a 4.8 s load would
   * mean paying for nothing.
   */
  freshBudget() {
    if (!this.laya.enabled) return 0
    if (this.laya.freshWhen === 'never') return 0
    if (this.laya.freshWhen === 'always') return this.laya.freshColdBudgetMs
    const worker = this.layaWorker()
    if (!worker) return 0
    return worker.alive ? this.laya.freshBudgetMs : this.laya.freshColdBudgetMs
  }

  /**
   * Refresh these questions' hints, but only for as long as the budget allows.
   *
   * The refresh itself is not cancelled on timeout: it keeps running and lands
   * in the cache for the next question. Timing out therefore costs the caller a
   * bounded delay and nobody else anything.
   */
  async refreshHintsWithin(metas = [], customs = []) {
    const budgetMs = this.freshBudget()
    if (!(budgetMs > 0) || !metas.length) {
      return { ok: false, reason: 'no budget', added: 0, timedOut: false, budgetMs: 0 }
    }
    const started = Date.now()
    const run = this.refreshHints(metas, customs)
    let timer
    const expiry = new Promise(resolve => {
      timer = setTimeout(() => resolve(null), budgetMs)
      if (timer.unref) timer.unref()
    })
    const result = await Promise.race([run, expiry])
    clearTimeout(timer)
    if (result === null) {
      return { ok: false, reason: `budget of ${budgetMs}ms expired`, added: 0, timedOut: true, budgetMs, ms: Date.now() - started }
    }
    return { ...result, timedOut: false, budgetMs, ms: Date.now() - started }
  }

  /**
   * Build the questions for a change without asking anyone.
   *
   * The page uses this: it renders the questions in its own panel, so raising
   * the chat answerer as well would ask the same thing twice.
   */
  buildQuestionsOnly(changes, options = {}) {
    const graph = options.graph || this.graph()
    if (!graph) return { questions: [], meta: [], situation: '', skipped: 0, verdict: '' }
    const ops = Array.isArray(changes) ? changes : []
    const gateResult = options.gateResult || gateChange(graph, ops, {
      depth: options.depth,
      config: this.config.gate,
      conventions: this.decisions.conventionMap(),
    })
    const built = buildQuestions(graph, ops, gateResult, this.decisions.conventionMap(), this.hints.all())
    return { ...built, verdict: gateResult.verdict || '', risk: gateResult.risk || '', summary: gateResult.summary || '' }
  }

  /**
   * Same, but wait (bounded) for the model's opinion on *this* question.
   *
   * This is the "use it now" path: a question is about to be put in front of
   * the user, so a judgement that arrives in a second is worth waiting for, and
   * one that will not arrive within the budget is not worth blocking on. When
   * nothing arrives, the answer is byte-for-byte the deterministic build.
   */
  async buildQuestionsFresh(changes, options = {}) {
    const first = this.buildQuestionsOnly(changes, options)
    if (!first.questions.length) return first
    const fresh = await this.refreshHintsWithin(first.meta)
    if (!fresh.added) return { ...first, fresh }
    const again = this.buildQuestionsOnly(changes, options)
    // Only a reordering is expected, so a different question count means the
    // graph moved underneath us: keep the first build rather than surprise the
    // caller with a different set of questions.
    return { ...(again.questions.length === first.questions.length ? again : first), fresh }
  }

  /**
   * Refresh the cached hints for these questions, in the background.
   *
   * Called after a question is built or answered, never before: the user is
   * waiting, and a cold model costs about five seconds. The next identical
   * question is the one that gets the benefit. Failures stay silent by design
   * (a hint is an improvement, not a promise).
   */
  refreshHints(metas = [], customs = []) {
    if (!this.laya.enabled) return Promise.resolve({ ok: false, reason: 'disabled', added: 0 })
    // A resident worker turns a ~4.8 s checkpoint load into a ~0.2 s request.
    // Without one, fall back to the one-shot batch: same script, same answers.
    const worker = this.layaWorker()
    const classify = worker
      ? items => worker.run(items)
      : items => classifyRelations(items, this.laya)
    const run = () => this.hints.refresh({
      metas,
      customs,
      classify,
      acceptConfidence: this.laya.acceptConfidence,
      stableConfidence: this.laya.stableConfidence,
      maxItems: Math.min(40, this.laya.maxItems || 40),
    }).catch(error => ({ ok: false, reason: error instanceof Error ? error.message : String(error), added: 0 }))
    this.lastHintRun = run()
    return this.lastHintRun
  }

  /**
   * Ask the user how to handle a rehearsed change (design doc §9.1).
   *
   * The questions come from the graph, not from a prompt: every option is an
   * entity that exists right now. Answering is delegated to whatever answerer
   * the host has (`ctx.userQuestions`), so this works in the web UI, in a
   * terminal, or not at all — with no answerer the questions are returned
   * unasked, which is exactly what a caller in a chat-only session wants.
   *
   * Answers are recorded as they settle, so the same question is not asked
   * twice: the next identical change finds a precedent, and after
   * `gate.conventionRun` identical answers the option is marked as a habit.
   */
  async ask(changes, options = {}) {
    const graph = options.graph || this.graph()
    if (!graph) return { ok: false, reason: 'no graph yet', questions: [] }
    const ops = Array.isArray(changes) ? changes : []
    if (!ops.length) return { ok: false, reason: 'ask needs changes', questions: [] }

    const gateResult = options.gateResult || gateChange(graph, ops, {
      depth: options.depth,
      config: this.config.gate,
      conventions: this.decisions.conventionMap(),
    })
    // Wait (bounded) for this question's own fresh judgement: the user is about
    // to be asked, so an ordering that arrives in a second is worth having and
    // one that will not arrive is not worth blocking on.
    const built = await this.buildQuestionsFresh(ops, { graph, gateResult, depth: options.depth })
    if (!built.questions.length) {
      return {
        ok: true,
        asked: false,
        reason: '预演没有产生需要选的项目',
        situation: built.situation,
        verdict: gateResult.verdict || '',
        questions: [],
        decisions: [],
      }
    }

    if (typeof this.askUser !== 'function' || (typeof this.hasAnswerer === 'function' && !this.hasAnswerer())) {
      // No answerer in this host: hand the questions back so the caller can
      // render them in chat. Nothing is recorded — an unasked question has no
      // answer, and inventing one would poison the choice memory.
      this.refreshHints(built.meta)
      return {
        ok: true,
        asked: false,
        reason: 'this host has no user-questions answerer; render these questions in chat',
        situation: built.situation,
        verdict: gateResult.verdict || '',
        questions: built.questions,
        hinted: built.hinted || 0,
        fresh: built.fresh || null,
        decisions: [],
      }
    }

    let answer
    try {
      answer = await this.askUser(built.questions, {
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.agent ? { agent: options.agent } : {}),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code = error && error.code
      // The seam exists but nobody is listening (headless run, every answerer
      // detached), or the caller is a delegated child that has no human by
      // design. Both mean "you render these in chat", not "something broke".
      if (code === 'NO_PROVIDER' || code === 'DELEGATED_CALLER' || code === 'CALLER_NOT_LIVE') {
        return {
          ok: true,
          asked: false,
          reason: code === 'NO_PROVIDER'
            ? 'the host has a user-questions seam but no answerer attached; render these questions in chat'
            : 'this agent cannot ask a human directly (delegated child); include these questions in the reply and render them in chat',
          situation: built.situation,
          verdict: gateResult.verdict || '',
          questions: built.questions,
          hinted: built.hinted || 0,
          fresh: built.fresh || null,
          decisions: [],
        }
      }
      return {
        ok: false,
        asked: false,
        reason: message,
        situation: built.situation,
        questions: built.questions,
        decisions: [],
      }
    }

    const rows = answersToDecisions(built.meta, answer)
    const recorded = []
    for (const row of rows) {
      try {
        const r = this.decisions.record({ ...row, source: 'gate-ask' })
        recorded.push({ node: row.node, situation: row.situation, choice: row.choice, promoted: r.promoted, irreversible: !!row.irreversible })
      } catch { /* one bad row must not lose the others */ }
    }
    // Free text is already recorded verbatim, so this can only add an
    // interpretation for the next time the same question comes up.
    const customs = rows
      .filter(r => String(r.choice).startsWith('custom:'))
      .map(r => ({ nodeId: r.node, situation: r.situation, text: String(r.note || '') }))
    this.refreshHints(built.meta, customs)
    return {
      ok: true,
      asked: true,
      situation: built.situation,
      verdict: gateResult.verdict || '',
      questions: built.questions,
      hinted: built.hinted || 0,
      fresh: built.fresh || null,
      answers: (answer && answer.answers) || [],
      decisions: recorded,
    }
  }
}
