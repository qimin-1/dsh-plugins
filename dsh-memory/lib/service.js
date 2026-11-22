/**
 * The consolidator service.
 *
 * Architecture, and why each piece is where it is:
 *
 * 1. **It reads the session logs on disk, not a live agent.** The previous build
 *    asked `agent.session.deriveMessages()` for the transcript, which works only
 *    while a session is open. Background work almost always runs after the tab
 *    closed, so on this machine every recorded run said
 *    `"skipped": "session is no longer live"` — the consolidator had never
 *    consolidated anything, while the panel, the tool and the prompt block all
 *    looked healthy. Reading the file also makes history from before the plugin
 *    existed eligible, and gives progress a stable unit (a seq).
 *
 * 2. **A conversation is processed once, tracked by a seq high-water mark.** The
 *    mark moves only after the writes land. Recording first and writing after
 *    loses everything a crash swallowed; the reverse costs a retry.
 *
 * 3. **A failed run leaves the mark alone and counts the failure.** The earlier
 *    design retried nothing and reported nothing, so a misconfigured model
 *    produced exactly one symptom — memories that never appeared — with no way
 *    to tell why. Android's build learned this the hard way: on a real device
 *    the memory model was pointed at a provider whose key belonged to another
 *    platform, every run returned HTTP 403, and the only visible effect was a
 *    badge that never appeared. The reason has to be on disk.
 *
 * 4. **Serial, one conversation at a time.** Concurrent runs over one archive
 *    both read the same inventory and both decide to add the same fact.
 *
 * 5. **Nothing runs inside a turn.** A run is scheduled after the turn stops and
 *    debounced, so five quick turns cost one request rather than five.
 */
import {
  buildConsolidationPrompt, inventoryLine, parseOps, MAX_EXISTING_LINES,
} from './extract.js'
import { findSessionLogs, readTranscript, renderTurns, turnsAfter } from './sessions.js'

/** How long to wait after a turn stops before reading it, so bursts coalesce. */
const DEFAULT_IDLE_MS = 30000
/** Automatic sweep for sessions the idle timer missed (restart, crash, sleep). */
const DEFAULT_SWEEP_MS = 120000

export class MemoryService {
  /**
   * @param store  MemoryStore instance
   * @param config normalised plugin config
   */
  constructor(store, config) {
    this.store = store
    this.config = config
    /** Session ids waiting to be read, in arrival order. */
    this.queue = new Set()
    this.timer = null
    this.sweepTimer = null
    this.running = false
    this.last = null
    /** Set by apply(): one model call. */
    this.ask = null
    /**
     * Why the last `ask` produced nothing, when it produced nothing.
     *
     * A background run that fails has no one watching it, and "no answer from
     * the model" covers a missing route, a rejected key, a stream that ended
     * without text and an adapter that threw. Those need different fixes, so the
     * caller's own explanation is kept and folded into the recorded reason.
     */
    this.lastAskNote = ''
    this.closed = false
  }

  /* ------------------------------- reporting ------------------------------- */

  /**
   * The last run, for the status block and the panel.
   *
   * Read from disk first so a restart does not erase the answer to "did the last
   * consolidation actually do anything?".
   */
  lastRun() {
    if (this.store && typeof this.store.lastRun === 'function') {
      const persisted = this.store.lastRun()
      if (persisted) return persisted
    }
    return this.last
  }

  /**
   * Record a run outcome both in memory and on disk.
   *
   * Every exit path goes through here, including the ones that wrote nothing. A
   * silently skipped run is the one failure the archive cannot show, so it is the
   * one that most needs a record.
   */
  #report(entry) {
    this.last = entry
    if (this.store && typeof this.store.recordRun === 'function') this.store.recordRun(entry)
    return entry
  }

  /**
   * Record why a model call produced nothing, for the next failure report.
   *
   * Called by `apply`'s `ask` implementation. Kept as a method rather than a
   * property so the note is always reset before a call and never leaks from one
   * session's failure into another's success.
   */
  noteAsk(note) {
    this.lastAskNote = String(note == null ? '' : note).slice(0, 300)
  }

  /* ------------------------------- scheduling ------------------------------ */

  /** Sessions root, resolved once so a config change needs a restart. */
  #sessionsRoot() {
    return this.config.sessionsDir || ''
  }

  /**
   * Note that a session has unfinished work.
   *
   * Called on every turn stop. The idle timer is reset each time, so a user
   * firing five quick turns gets one consolidation over all five.
   */
  noteActivity(sessionId) {
    if (this.closed || !this.config.enabled) return
    if (sessionId) this.queue.add(String(sessionId))
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.drain()
    }, Math.max(1000, Number(this.config.idleMs) || DEFAULT_IDLE_MS))
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  /**
   * Queue every session that has unprocessed turns, then drain.
   *
   * This is the safety net the idle timer cannot provide: a timer that fired
   * while the process was shutting down, a machine that slept, a session written
   * before the plugin was installed. Android's build runs this every two minutes
   * and the reason is the same — "it did not get to it" must not mean "it never
   * will".
   *
   * Awaits the drain by default. The earlier version kicked it off and returned,
   * which made the numbers it returned a claim about intent rather than fact:
   * every caller saw `queued > 0` while nothing had been read yet, including the
   * panel's manual scan, which reported success and changed nothing. The timer
   * path passes `awaitDrain: false` so a slow sweep cannot push the next tick
   * out by its own duration.
   */
  async sweep({ awaitDrain = true } = {}) {
    if (this.closed || !this.config.enabled) return { queued: 0, scanned: 0 }
    const root = this.#sessionsRoot()
    if (!root) return { queued: 0, scanned: 0 }
    const logs = findSessionLogs(root)
    let queued = 0
    for (const log of logs) {
      if (this.#alreadyAhead(log)) continue
      this.queue.add(log.sessionId)
      queued += 1
    }
    if (queued === 0) return { queued: 0, scanned: logs.length }
    const drained = this.drain()
    if (awaitDrain) await drained
    else void drained.catch(() => {})
    return { queued, scanned: logs.length }
  }

  /** True when the store's mark for this session already covers the log. */
  #alreadyAhead(log) {
    const cursors = this.store.cursors()
    const from = Number(cursors[log.sessionId]) || 0
    // `mtimeMs` is not a seq, so this can only rule out clearly-finished logs by
    // remembering which file version and size were read last time.
    const seen = this.store.progress ? this.store.progress(log.sessionId) : null
    if (!seen) return false
    return seen.bytes === log.size && seen.mtimeMs === log.mtimeMs && from > 0
  }

  /**
   * What still has unprocessed work, and why nothing happened to it.
   *
   * The panel shows this because "0 memories so far" is not an answer: it is
   * the same reading whether the model is failing, the sessions directory is
   * wrong, or every conversation has genuinely been read. Listing the sessions
   * with their marks, their failure counts and their last reason turns that
   * ambiguity into something a person can act on.
   *
   * Cheap by design: it lists and stats files but decompresses nothing, so it
   * is safe to call on every panel refresh.
   */
  pending() {
    const root = this.#sessionsRoot()
    if (!root) return { root: '', sessions: [], error: 'no sessions directory configured' }
    const logs = findSessionLogs(root)
    const cursors = this.store.cursors()
    const fails = this.store.fails ? this.store.fails() : {}
    const sessions = logs.map((log) => {
      const from = Number(cursors[log.sessionId]) || 0
      const seen = this.store.progress ? this.store.progress(log.sessionId) : null
      const done = !!seen && seen.bytes === log.size && seen.mtimeMs === log.mtimeMs && from > 0
      const fail = fails[log.sessionId]
      return {
        sessionId: log.sessionId,
        workspace: log.workspace,
        bytes: log.size,
        mtimeMs: log.mtimeMs,
        cursor: from,
        done,
        queued: this.queue.has(log.sessionId),
        failCount: fail && Number(fail.count) ? Number(fail.count) : 0,
        failReason: fail && fail.reason ? String(fail.reason) : '',
      }
    })
    return {
      root,
      sessions,
      scanned: logs.length,
      done: sessions.filter(s => s.done).length,
      failing: sessions.filter(s => s.failCount > 0).length,
    }
  }

  /** Start the periodic sweep. Called once from apply(). */
  startSweep() {
    if (this.closed || !this.config.enabled) return
    const every = Math.max(30000, Number(this.config.sweepMs) || DEFAULT_SWEEP_MS)
    const arm = () => {
      if (this.closed) return
      this.sweepTimer = setTimeout(() => {
        this.sweepTimer = null
        // Do not wait: the next tick is scheduled from this callback's tail, and
        // waiting would make a slow sweep postpone itself by its own duration.
        void this.sweep({ awaitDrain: false }).catch(() => {}).finally(arm)
      }, every)
      if (typeof this.sweepTimer.unref === 'function') this.sweepTimer.unref()
    }
    arm()
  }

  /* --------------------------------- running ------------------------------ */

  /** Process everything queued, one conversation at a time. */
  async drain() {
    if (this.closed || this.running) return
    this.running = true
    try {
      while (this.queue.size > 0) {
        const sessionId = this.queue.values().next().value
        this.queue.delete(sessionId)
        try {
          await this.consolidateSession(sessionId)
        } catch (err) {
          this.#report({
            sessionId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
    } finally {
      this.running = false
    }
  }

  /**
   * Consolidate one session from its mark to the end of its log.
   *
   * Serial per session: two passes over the same span would both see the same
   * mark and both add the same fact.
   */
  async consolidateSession(sessionId) {
    const key = String(sessionId)
    if (this.inflight && this.inflight.has(key)) return this.inflight.get(key)
    if (!this.inflight) this.inflight = new Map()
    const run = this.#consolidate(key).finally(() => this.inflight.delete(key))
    this.inflight.set(key, run)
    return run
  }

  async #consolidate(sessionId) {
    if (this.closed || !this.config.enabled) return this.#report({ sessionId, ok: false, skipped: 'disabled' })
    // "No model configured" is one fact about the install, not one fact per
    // session. Counting it as a per-session failure turned a single missing
    // route into 64 entries in failures.json on this machine, which buries the
    // session-specific reasons the file exists to show.
    if (typeof this.ask !== 'function') return this.#report({ sessionId, ok: false, skipped: 'no model available' })

    const root = this.#sessionsRoot()
    if (!root) return this.#report({ sessionId, ok: false, skipped: 'no sessions directory configured' })

    const logs = findSessionLogs(root)
    const log = logs.find(l => l.sessionId === sessionId)
    if (!log) return this.#report({ sessionId, ok: false, skipped: 'no log on disk for this session' })

    const read = readTranscript(log)
    if (!read.ok) {
      this.store.bumpFail?.(sessionId, read.error)
      return this.#report({ sessionId, ok: false, error: read.error })
    }
    if (read.complete === false) {
      // A frame failed to decode: the file is mid-write or damaged. Do not
      // advance, do not record, retry on the next sweep.
      this.store.bumpFail?.(sessionId, 'incomplete transcript')
      return this.#report({
        sessionId, ok: false,
        error: 'the session log did not decode completely',
        frames: read.frames,
      })
    }

    const cursors = this.store.cursors()
    const from = Number(cursors[sessionId]) || 0
    const fresh = turnsAfter(read.turns, from)
    if (fresh.length === 0) {
      // Move the mark as well as the file stamp. A log whose every user-role
      // message turned out to be harness plumbing has no turns at all, so the
      // mark would otherwise stay at 0 — and `#alreadyAhead` requires a non-zero
      // mark, which means the sweep would re-decompress this session on every
      // pass, forever. A seq that has been seen stays seen: any future turn has
      // a higher one.
      if (read.lastSeq > from) this.store.setCursor(sessionId, read.lastSeq)
      this.store.noteProgress?.(sessionId, { bytes: log.size, mtimeMs: log.mtimeMs, lastSeq: read.lastSeq })
      return this.#report({ sessionId, ok: true, skipped: 'nothing new', advancedTo: read.lastSeq })
    }

    // Cap the span so one enormous transcript cannot blow the request up. The
    // mark only advances past what was actually sent, so the rest is read next
    // time rather than dropped.
    //
    // Two caps, because they bound different things: `maxSpanChars` bounds the
    // request by size, `maxTurnsPerRun` by count (Android's "300 messages per
    // run"). Sixty short exchanges fit in 120k characters but ask the model to
    // cover sixty separate events in one answer, which is where quality falls
    // off long before the budget does.
    const maxChars = Math.max(2000, Number(this.config.maxSpanChars) || 120000)
    const maxTurns = Math.max(1, Number(this.config.maxTurnsPerRun) || 300)
    let send = fresh.length > maxTurns ? fresh.slice(0, maxTurns) : fresh
    let transcript = renderTurns(send)
    while (transcript.length > maxChars && send.length > 1) {
      send = send.slice(0, Math.max(1, Math.floor(send.length / 2)))
      transcript = renderTurns(send)
    }
    if (!transcript.trim()) {
      this.store.setCursor(sessionId, read.lastSeq)
      return this.#report({ sessionId, ok: true, empty: true, advancedTo: read.lastSeq })
    }

    const existing = this.store
      .all()
      .filter(e => !e.archived)
      .slice(0, MAX_EXISTING_LINES)
      .map(inventoryLine)
      .join('\n')

    const prompt = buildConsolidationPrompt({ existing, transcript })

    let answer
    this.lastAskNote = ''
    try {
      answer = await this.ask({ prompt })
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err)
      this.store.bumpFail?.(sessionId, why)
      return this.#report({ sessionId, ok: false, error: why, messages: send.length, promptChars: prompt.length })
    }
    if (answer == null) {
      // Why the call produced nothing is the one thing a summary cannot show,
      // so the reason captured during the call is carried into the report.
      const why = this.lastAskNote ? `no answer from the model (${this.lastAskNote})` : 'no answer from the model'
      this.store.bumpFail?.(sessionId, why)
      return this.#report({
        sessionId, ok: false, error: why,
        messages: send.length, promptChars: prompt.length,
      })
    }

    const { ops, entities, rejected, hadAnswer } = parseOps(answer)
    const applied = { added: 0, updated: 0, merged: 0, failed: 0, entities: 0 }
    for (const op of ops) {
      try {
        if (op.op === 'add') {
          if (this.store.add({ content: op.content, dim: op.dim, store: op.store, source: 'consolidator' })) {
            applied.added += 1
          }
        } else if (op.op === 'update') {
          if (this.store.update(op.id, op.content, op.dim).ok) applied.updated += 1
          else applied.failed += 1
        } else if (op.op === 'merge') {
          // The consolidator's merge carries the COMPLETE merged text — the prompt
          // asks for "the merged full text" / "complete replacement content" — so it
          // replaces the entry, exactly as Android's updateMemoryContent does.
          // store.merge() folds a fragment onto the end and belongs to the panel /
          // tool path; routing the full text through it appended the entry to itself
          // and doubled it (live proof: entry 53 carried six verbatim-repeat sentences).
          // update() without a dim keeps the dimension and still refuses 纠正.
          if (this.store.update(op.id, op.content).ok) applied.merged += 1
          else applied.failed += 1
        }
      } catch {
        applied.failed += 1
      }
    }
    for (const ent of entities) {
      try {
        if (this.store.upsertEntity(ent)) applied.entities += 1
      } catch {
        applied.failed += 1
      }
    }

    // Advance only after the writes landed. `hadAnswer === false` means the model
    // produced nothing usable — retry that span later rather than declaring it
    // read, and count the failure so the panel can show it.
    //
    // `consumedAll` matters: the file stamp below is what `#alreadyAhead` uses to
    // skip a finished session, and it describes the WHOLE file. Writing it after
    // a partial read made the sweep skip a session whose remaining turns had
    // never been sent — they were only recovered when the log grew again, which
    // for an abandoned session may be never. The mark is right either way; the
    // stamp is what has to wait.
    const consumedAll = send.length === fresh.length
      && send[send.length - 1].seq === fresh[fresh.length - 1].seq
    if (hadAnswer) {
      this.store.setCursor(sessionId, send[send.length - 1].seq)
      this.store.clearFail?.(sessionId)
      if (consumedAll) {
        this.store.noteProgress?.(sessionId, { bytes: log.size, mtimeMs: log.mtimeMs, lastSeq: read.lastSeq })
      }
    } else {
      this.store.bumpFail?.(sessionId, 'the model answer was unusable')
    }

    return this.#report({
      sessionId,
      ok: true,
      hadAnswer,
      applied,
      rejected: rejected.length,
      messages: send.length,
      promptChars: prompt.length,
      answerChars: answer.length,
      answerHead: String(answer).slice(0, 500),
      ...(hadAnswer ? {} : { note: 'the answer was unusable, so the mark did not advance and this span will be retried' }),
      ...(hadAnswer && !consumedAll
        ? { note: `sent ${send.length} of ${fresh.length} turns; the rest stays queued for the next run` }
        : {}),
    })
  }

  /** Validate and apply a hand-supplied operation list (tests, `--patch`). */
  applyOps(ops) {
    const out = { added: 0, updated: 0, merged: 0, failed: 0, entities: 0 }
    for (const op of Array.isArray(ops) ? ops : []) {
      if (op.op === 'add') {
        if (this.store.add({ content: op.content, dim: op.dim, store: op.store, source: 'manual' })) out.added += 1
      } else if (op.op === 'update') {
        if (this.store.update(op.id, op.content, op.dim).ok) out.updated += 1
        else out.failed += 1
      } else if (op.op === 'merge') {
        // Same contract as the consolidator: a merge op carries the full merged
        // text and replaces the entry. See consolidateOne for why store.merge()
        // (fragment folding) is the wrong path here.
        if (this.store.update(op.id, op.content).ok) out.merged += 1
        else out.failed += 1
      }
    }
    return out
  }

  /** Stop timers. Called from the plugin's effect disposer. */
  dispose() {
    this.closed = true
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (this.sweepTimer) { clearTimeout(this.sweepTimer); this.sweepTimer = null }
    this.queue.clear()
    if (this.inflight) this.inflight.clear()
    // Exposure counters are written on a delay (see store.js `dirtyExposure`),
    // so a clean shutdown is the last chance to persist them.
    try { this.store.flush?.() } catch { /* a measurement, not state */ }
  }
}
