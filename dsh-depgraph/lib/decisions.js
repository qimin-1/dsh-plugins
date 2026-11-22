/**
 * Choice memory (design doc §9).
 *
 * Every time the user decides how to handle an affected node, the choice is
 * appended to decisions.jsonl: node identity + situation + choice + time.
 * The graph is a snapshot of reality; choices are user preference data — so
 * they live in their own file, never inside graph.json.
 *
 * Situation matching is exact (node id + situation string), never fuzzy
 * semantics: a "rebind upstream" habit must not leak onto a "migrate server".
 *
 * A convention forms when the same (node, situation) has been answered the
 * same way N times in a row (default 3). Conventions only ever cover
 * reversible situations; delete/rebuild-class situations stay on the
 * ask-every-time track no matter how often they were answered.
 */
import fs from 'node:fs'
import path from 'node:path'

/** Situations that may never become a convention (§9.3 rule 2). */
const IRREVERSIBLE = /删除|重建|销毁|清空|格式化|覆盖|drop|delete|rebuild|destroy/i

export const DEFAULT_CONVENTION_RUN = 3

export function situationKey(node, situation) {
  return `${node}|${situation}`
}

export function isIrreversible(situation) {
  return IRREVERSIBLE.test(String(situation || ''))
}

/**
 * Whether *this decision* may never become a habit (§9.3 rule 2).
 *
 * Two kinds of row, two readings:
 *
 *  - gate-ask rows carry a per-option flag, which is the precise verdict. The
 *    situation there is the *batch* change type ("删除实体时"), but a reversible
 *    option offered during that batch (rebuild a tunnel, rebind an agent) must
 *    stay reversible — "I always rebind this agent when an upstream goes away"
 *    is a useful habit even though a deletion triggered the question. So for
 *    gate-ask the flag wins and the batch situation does not override it.
 *
 *  - hand-entered rows (the `decide` tool, the page) name the situation
 *    directly, so the situation string IS the change type. A delete/rebuild
 *    situation is irreversible no matter what — including stale rows that an
 *    old default wrote `irreversible:false` onto. The safety floor is monotonic:
 *    a flag can add irreversibility, never lift a delete-class situation off
 *    the ask-every-time track.
 *
 * A row with no flag at all falls back to the situation name (conservative).
 */
export function rowIrreversible(row) {
  if (!row) return false
  if (row.irreversible === true) return true
  if (row.source !== 'gate-ask' && isIrreversible(row.situation)) return true
  if (typeof row.irreversible === 'boolean') return row.irreversible
  return isIrreversible(row.situation)
}

/** Parse a jsonl body into records; bad lines are skipped, never fatal. */
export function parseDecisions(text) {
  const rows = []
  for (const line of String(text || '').split('\n')) {
    const s = line.trim()
    if (!s) continue
    try {
      const row = JSON.parse(s)
      if (row && typeof row === 'object' && row.node && row.situation) rows.push(row)
    } catch { /* a torn write never poisons the ledger */ }
  }
  return rows
}

export function serializeDecision(row) {
  return JSON.stringify(row)
}

/**
 * Find precedent for (node, situation): the most recent matching choice and
 * how many times in a row it was chosen (the trailing run).
 */
export function matchPrecedent(rows, node, situation) {
  const key = situationKey(node, situation)
  const hits = rows.filter(r => situationKey(r.node, r.situation) === key)
  if (!hits.length) return null
  const last = hits[hits.length - 1]
  let run = 0
  for (let i = hits.length - 1; i >= 0; i--) {
    if (hits[i].choice === last.choice) run += 1
    else break
  }
  return { node, situation, choice: last.choice, run, at: last.at || 0, irreversible: rowIrreversible(last) }
}

/** Parse an outcomes jsonl body; bad lines are skipped, never fatal. */
export function parseOutcomes(text) {
  const rows = []
  for (const line of String(text || '').split('\n')) {
    const s = line.trim()
    if (!s) continue
    try {
      const row = JSON.parse(s)
      if (row && typeof row === 'object' && row.node && row.situation && (row.outcome === 'ok' || row.outcome === 'bad')) rows.push(row)
    } catch { /* a torn write never poisons the ledger */ }
  }
  return rows
}

export function serializeOutcome(row) {
  return JSON.stringify(row)
}

/**
 * Result-based health of a convention (design doc v2: promote/demote by outcome).
 *
 * A convention is a habit formed from repeated identical answers. But a habit
 * that keeps producing bad results should not keep being followed silently. So
 * the user (or the agent, after verifying) can record an outcome for the choice
 * a convention covers: 'ok' or 'bad'. The most recent outcome wins — a single
 * 'bad' suspends the convention (demotion), and a later 'ok' rehabilitates it.
 * This is deliberately demotion-only: nothing here ever executes or auto-applies
 * a choice; it only decides whether "already a habit" may be claimed at the gate.
 *
 * Outcomes are matched on (node, situation) and, when given, the exact choice —
 * feedback about a different choice must not demote this one.
 */
export function conventionHealth(outcomes, node, situation, choice) {
  const key = situationKey(node, situation)
  const hits = (outcomes || []).filter(o =>
    situationKey(o.node, o.situation) === key && (!choice || o.choice === choice))
  let ok = 0
  let bad = 0
  let last = null
  for (const o of hits) {
    if (o.outcome === 'ok') ok += 1
    else if (o.outcome === 'bad') bad += 1
    last = o.outcome
  }
  return { ok, bad, last, total: hits.length, suspended: last === 'bad' }
}

/**
 * Split eligible (node, situation) pairs into active conventions and ones
 * suspended by a bad outcome. Eligible = trailing run reached `runNeeded` and
 * the situation is reversible. A user can also revoke an active one by answering
 * differently once — the run resets naturally.
 */
function conventionSplit(rows, runNeeded, outcomes) {
  const seen = new Set()
  const active = []
  const suspended = []
  for (const r of rows) {
    const key = situationKey(r.node, r.situation)
    if (seen.has(key)) continue
    seen.add(key)
    const p = matchPrecedent(rows, r.node, r.situation)
    if (p && p.run >= runNeeded && !p.irreversible) {
      const health = conventionHealth(outcomes, p.node, p.situation, p.choice)
      const entry = { node: p.node, situation: p.situation, choice: p.choice, run: p.run, since: p.at, health }
      if (health.suspended) suspended.push(entry)
      else active.push(entry)
    }
  }
  return { active, suspended }
}

/**
 * All active conventions: eligible pairs not suspended by a bad outcome.
 * `outcomes` defaults to empty, so callers that pass nothing keep the original
 * run-only behaviour (backward compatible).
 */
export function conventions(rows, runNeeded = DEFAULT_CONVENTION_RUN, outcomes = []) {
  return conventionSplit(rows, runNeeded, outcomes).active
}

/** Eligible conventions currently suspended by a bad outcome (for the panel). */
export function suspendedConventions(rows, runNeeded = DEFAULT_CONVENTION_RUN, outcomes = []) {
  return conventionSplit(rows, runNeeded, outcomes).suspended
}

/** Which nodes carry choice history — the gold-ring set for the 3D page. */
export function nodesWithDecisions(rows) {
  return [...new Set(rows.map(r => r.node))]
}

export class DecisionStore {
  constructor(options = {}) {
    this.dir = options.dataDir
    this.file = path.join(this.dir, 'decisions.jsonl')
    this.outcomesFile = path.join(this.dir, 'outcomes.jsonl')
    this.runNeeded = Math.max(2, Number(options.runNeeded) || DEFAULT_CONVENTION_RUN)
  }

  read() {
    try {
      return parseDecisions(fs.readFileSync(this.file, 'utf8'))
    } catch {
      return []
    }
  }

  readOutcomes() {
    try {
      return parseOutcomes(fs.readFileSync(this.outcomesFile, 'utf8'))
    } catch {
      return []
    }
  }

  /** Append one choice. Returns the record and its fresh precedent view. */
  record({ node, situation, choice, note = '', source = 'user', irreversible }) {
    if (!node || !situation || !choice) {
      throw new Error('decisions need node + situation + choice')
    }
    const row = {
      at: Date.now(),
      node: String(node),
      situation: String(situation),
      choice: String(choice),
      note: String(note || '').slice(0, 400),
      source: String(source),
      // Written whenever the caller actually judged the answer. A caller that
      // says nothing leaves the key off, and the situation name decides instead
      // — the conservative reading for hand-entered choices.
      ...(typeof irreversible === 'boolean' ? { irreversible } : {}),
    }
    fs.mkdirSync(this.dir, { recursive: true })
    fs.appendFileSync(this.file, serializeDecision(row) + '\n')
    const rows = this.read()
    const precedent = matchPrecedent(rows, row.node, row.situation)
    const promoted = !!(precedent && precedent.run >= this.runNeeded && !precedent.irreversible)
    return { row, precedent, promoted }
  }

  /**
   * Record how a choice turned out (design doc v2: result-based demotion).
   * outcome is 'ok' or 'bad'. A 'bad' outcome suspends the matching convention;
   * a later 'ok' rehabilitates it. Nothing is executed — this only feeds health.
   */
  recordOutcome({ node, situation, choice, outcome, note = '' }) {
    if (!node || !situation || !choice) {
      throw new Error('outcome needs node + situation + choice')
    }
    if (outcome !== 'ok' && outcome !== 'bad') {
      throw new Error("outcome must be 'ok' or 'bad'")
    }
    const row = {
      at: Date.now(),
      node: String(node),
      situation: String(situation),
      choice: String(choice),
      outcome,
      note: String(note || '').slice(0, 400),
    }
    fs.mkdirSync(this.dir, { recursive: true })
    fs.appendFileSync(this.outcomesFile, serializeOutcome(row) + '\n')
    const health = conventionHealth(this.readOutcomes(), row.node, row.situation, row.choice)
    return { row, health, suspended: health.suspended }
  }

  /** Precedent for one (node, situation), or null. */
  precedent(node, situation) {
    return matchPrecedent(this.read(), node, situation)
  }

  /** Active conventions as a `${node}|${situation}` → choice map (bad-outcome ones excluded). */
  conventionMap() {
    const map = {}
    for (const c of conventions(this.read(), this.runNeeded, this.readOutcomes())) {
      map[situationKey(c.node, c.situation)] = c.choice
    }
    return map
  }

  summary() {
    const rows = this.read()
    const outcomes = this.readOutcomes()
    const { active, suspended } = conventionSplit(rows, this.runNeeded, outcomes)
    return {
      total: rows.length,
      conventions: active,
      suspended,
      nodes: nodesWithDecisions(rows),
      recent: rows.slice(-8).reverse(),
      outcomes: outcomes.slice(-8).reverse(),
    }
  }
}
