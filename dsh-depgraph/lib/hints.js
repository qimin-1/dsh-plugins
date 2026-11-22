/**
 * laya hints for the ambiguous half of a choice question (design doc §9.1).
 *
 * A question has two halves. Which nodes are affected, and which options exist,
 * are *computable*: the graph proves them. Which candidate is the closest
 * replacement, and what a free-text answer meant, are *judgements* — that is
 * where the light model belongs.
 *
 * Three hard rules keep this a hint layer instead of a second decision maker:
 *
 *  1. **It can only reorder.** The option set is built from the graph; laya
 *     never adds, drops or renames an option. `keep` and `delete` are pinned to
 *     their positions (last, second-to-last) so "do nothing" can never look
 *     like the recommendation and "delete" can never become the default.
 *  2. **It never touches the verdict.** `gate` stays deterministic. A model
 *     with a 0.4 confidence does not get to relax an irreversible answer.
 *  3. **Nothing waits on it.** Hints are cached in `laya-hints.json` and
 *     applied when they already exist; a refresh runs in the background so the
 *     *next* identical question is smarter. Building a question never spawns a
 *     child process, because the user may be looking at the page right now.
 *
 * Free text is treated as an interpretation, never as a rewrite: what the user
 * typed is what gets recorded, and the model's reading is shown next time so
 * they can correct it. Auto-applying a model's reading of a destructive
 * sentence is exactly the mistake this design avoids.
 */
import fs from 'node:fs'
import path from 'node:path'

export const HINTS_VERSION = 1

/** A hint older than this is not used: the graph around it has likely moved. */
export const DEFAULT_HINT_MAX_AGE_MS = 24 * 60 * 60 * 1000

/**
 * Codes whose position is a design decision, not a preference.
 *
 * `keep` must stay last (a no-op must never look recommended) and `delete` must
 * stay immediately before it (the destructive option is never the easy click).
 * Both are excluded from reordering and from any reversibility change.
 */
const PINNED_CODES = new Set(['keep', 'delete'])

export function isPinned(code) {
  return PINNED_CODES.has(String(code || ''))
}

/**
 * A hint is only valid for the exact option set it was computed on.
 *
 * Encoding the codes into the key means a graph change (an agent gaining or
 * losing an upstream) invalidates the hint instead of silently reordering a
 * different list.
 */
export function hintKey(nodeId, situation, codes) {
  const signature = (codes || []).slice().sort().join(',')
  return `${nodeId}|${situation}|${signature}`
}

/**
 * Candidates laya may rank: only options that *name another target*.
 *
 * The question it answers is "which of these is the closest replacement", and
 * that comparison is meaningless for "give up" options. Measured on the real
 * machine, a wider candidate set made the model pick `disable` as the closest
 * replacement for a dead upstream — technically an available option, actually
 * the worst possible advice. So `disable`, `keep`, `delete`, `restart` and
 * `renew` are excluded here rather than filtered later: an option that does not
 * replace anything cannot be the closest replacement.
 */
export function rankableOptions(options) {
  return (options || []).filter(o => !isPinned(o.code)
    && o.irreversible !== true
    // A target-naming code carries its id after the colon (`rebind:<endpoint>`).
    && String(o.code || '').includes(':'))
}

/**
 * One classifier item per question, asking which candidate is the closest
 * replacement for the one that is going away.
 *
 * Multi-choice rather than one yes/no per candidate: a single inference ranks
 * all of them on one scale, which is both cheaper and more comparable than K
 * independent confidences.
 */
export function buildOrderItems(metaEntry, removedNames = []) {
  const candidates = rankableOptions(metaEntry.options)
  if (candidates.length < 2) return null
  const criteria = {}
  candidates.forEach((o, i) => { criteria[`c${i}`] = o.label })
  const removed = removedNames.length ? removedNames.join('、') : '原接入点'
  return {
    id: hintKey(metaEntry.nodeId, metaEntry.situation, metaEntry.options.map(o => o.code)),
    type: 'replacement',
    text: [
      `实体：${metaEntry.name}（${metaEntry.type}）`,
      `即将失效/移除的接入点：${removed}`,
      `候选：${candidates.map((o, i) => `${i + 1}. ${o.label}`).join('；')}`,
    ].join('\n'),
    questions: {
      replacement: {
        type: 'choice',
        instructions: 'Which candidate is the closest replacement for the one that is going away?',
        criteria: Object.fromEntries(Object.entries(criteria).map(([k, label]) => [k, `候选「${label}」最接近被移除的那个`])),
      },
    },
    _candidates: candidates.map(o => o.code),
  }
}

/**
 * Turn one order result into a hint body.
 *
 * Only the *order* survives: a hint never says "remove this option", so a
 * result that names one candidate still leaves the other options in place.
 */
export function orderHint(item, result, acceptConfidence) {
  if (!item || !result) return null
  const conf = Number(result.confidence) || 0
  if (!result.choice || conf < acceptConfidence) return null
  const idx = Number(String(result.choice).replace(/^c/, ''))
  const codes = item._candidates || []
  if (!Number.isInteger(idx) || idx < 0 || idx >= codes.length) return null
  const first = codes[idx]
  return {
    order: [first, ...codes.filter(c => c !== first)],
    confidence: conf,
    at: Date.now(),
  }
}

/**
 * Apply one hint to an option list.
 *
 * `pinnedFirst` are codes that must lead the rankable middle regardless of what
 * the model prefers — the caller passes the user's own precedent here, because
 * a habit outranks a guess.
 *
 * Returns the options in their final order plus a note for the question body.
 * The pinned tail is rebuilt first and the rankable middle is filled from the
 * hint, so a malformed hint can drop a candidate back to its graph order but
 * can never move `keep` off the end or make `delete` reversible.
 */
export function applyHint(options, hint, pinnedFirst = []) {
  const opts = (options || []).map(o => ({ ...o }))
  if (!hint) return { options: opts, note: '', applied: [] }

  const pinnedTail = opts.filter(o => o.code === 'delete' || o.code === 'keep')
  const middle = opts.filter(o => !isPinned(o.code))
  const applied = []

  if (Array.isArray(hint.order) && hint.order.length) {
    // First occurrence wins: a hint that names a code twice must not demote it.
    // Only target-naming codes are rankable; "give up" options keep their graph
    // order even if a hand-written or stale hint tries to promote them.
    const rank = new Map()
    hint.order.forEach((code, i) => {
      if (rank.has(code)) return
      if (!String(code || '').includes(':')) return
      rank.set(code, i)
    })
    const lead = new Map()
    ;(pinnedFirst || []).forEach((code, i) => { if (code) lead.set(code, i) })
    const keyOf = code => (lead.has(code)
      ? [0, lead.get(code)]
      : rank.has(code) ? [1, rank.get(code)] : [2, Number.MAX_SAFE_INTEGER])
    middle.sort((a, b) => {
      const [ga, ra] = keyOf(a.code)
      const [gb, rb] = keyOf(b.code)
      return ga - gb || ra - rb
    })
    if (rank.size) applied.push('order')
  }

  // Conservative only: a flag can be raised on a reversible option, never
  // lowered, and never on a pinned one. Asking more often is the safe error.
  if (Array.isArray(hint.irreversible)) {
    for (const o of middle) {
      if (hint.irreversible.includes(o.code) && o.irreversible !== true) {
        o.irreversible = true
        o.description = o.description ? `${o.description}（laya 判断这一步不好回退）` : 'laya 判断这一步不好回退'
        applied.push(`irreversible:${o.code}`)
      }
    }
  }

  const note = applied.includes('order') && hint.confidence
    ? `候选顺序参考了本地模型（置信度 ${Number(hint.confidence).toFixed(2)}），只是排序，不是建议`
    : ''

  return { options: [...middle, ...pinnedTail], note, applied }
}

/**
 * Interpret a free-text answer against the options that were on offer.
 *
 * Advisory by construction: the caller shows the reading next time and never
 * overwrites what the user actually typed.
 */
export function buildCustomItem(pending, metaEntry) {
  const text = String((pending && pending.text) || '').trim()
  if (!text || !metaEntry) return null
  const criteria = {}
  metaEntry.options.forEach((o, i) => { criteria[`k${i}`] = o.label })
  return {
    id: `custom|${metaEntry.nodeId}|${metaEntry.situation}`,
    type: 'free-text',
    text: `用户的自由回答：「${text}」`,
    questions: {
      reading: {
        type: 'choice',
        instructions: 'Which of the listed choices does the user sentence most likely mean?',
        criteria: Object.fromEntries(Object.entries(criteria).map(([k, label]) => [k, `用户的意思是「${label}」`])),
      },
    },
    _options: metaEntry.options.map(o => ({ code: o.code, label: o.label })),
    _nodeId: metaEntry.nodeId,
    _situation: metaEntry.situation,
    _text: text,
  }
}

/** Turn one reading result into the advisory body stored on the hint. */
export function customHint(item, result, acceptConfidence) {
  if (!item || !result || !result.choice) return null
  const conf = Number(result.confidence) || 0
  if (conf < acceptConfidence) return null
  const idx = Number(String(result.choice).replace(/^k/, ''))
  const opts = item._options || []
  if (!Number.isInteger(idx) || idx < 0 || idx >= opts.length) return null
  return { code: opts[idx].code, label: opts[idx].label, confidence: conf, at: Date.now() }
}

function emptyFile() {
  return { version: HINTS_VERSION, hints: {} }
}

export class HintsStore {
  constructor(options = {}) {
    this.dir = options.dataDir
    this.file = path.join(this.dir, 'laya-hints.json')
    this.maxAgeMs = Number(options.maxAgeMs) || DEFAULT_HINT_MAX_AGE_MS
    this.inflight = new Set()
  }

  read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!parsed || parsed.version !== HINTS_VERSION || typeof parsed.hints !== 'object') return emptyFile()
      return { version: HINTS_VERSION, hints: parsed.hints || {} }
    } catch {
      return emptyFile()
    }
  }

  write(file) {
    fs.mkdirSync(this.dir, { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(file, null, 2) + '\n')
    fs.renameSync(tmp, this.file)
  }

  /** Every hint, with stale ones filtered out. Never throws. */
  all(now = Date.now()) {
    const out = {}
    for (const [key, hint] of Object.entries(this.read().hints)) {
      if (!hint || typeof hint !== 'object') continue
      if (Number(hint.at) && now - Number(hint.at) > this.maxAgeMs) continue
      out[key] = hint
    }
    return out
  }

  get(key, now = Date.now()) {
    return this.all(now)[key] || null
  }

  count(now = Date.now()) {
    return Object.keys(this.all(now)).length
  }

  /** Merge hints, dropping entries that went stale, and persist once. */
  merge(entries, now = Date.now()) {
    const file = this.read()
    let changed = false
    for (const [key, hint] of Object.entries(entries || {})) {
      if (!hint) continue
      const prior = file.hints[key] || {}
      file.hints[key] = { ...prior, ...hint, at: Number(hint.at) || now }
      changed = true
    }
    for (const [key, hint] of Object.entries(file.hints)) {
      if (Number(hint && hint.at) && now - Number(hint.at) > this.maxAgeMs) {
        delete file.hints[key]
        changed = true
      }
    }
    if (changed) this.write(file)
    return changed
  }

  /**
   * Refresh the hints for a batch of questions, in the background.
   *
   * `classify` is injected (`classifyRelations`) so this module stays testable
   * without a model, a child process or a filesystem. The same call also
   * refreshes free-text readings for the questions that carry pending text.
   *
   * Failures are swallowed on purpose: a hint is an improvement, and a missing
   * model must never surface as an error in the question the user is reading.
   */
  async refresh({ metas = [], customs = [], classify, acceptConfidence = 0.5, stableConfidence = 0.75, maxItems = 40 } = {}) {
    if (typeof classify !== 'function') return { ok: false, reason: 'no classifier' }
    const items = []
    const byId = new Map()
    for (const meta of metas) {
      const item = buildOrderItems(meta)
      if (item && !this.inflight.has(item.id)) {
        items.push(item)
        byId.set(item.id, item)
      }
    }
    for (const pending of customs) {
      const meta = metas.find(m => m.nodeId === pending.nodeId && m.situation === pending.situation)
      if (!meta) continue
      const item = buildCustomItem(pending, meta)
      if (item && !this.inflight.has(item.id)) {
        items.push(item)
        byId.set(item.id, item)
      }
    }
    if (!items.length) return { ok: true, reason: 'nothing ambiguous enough to ask about', added: 0 }

    // Underscore-prefixed keys are local bookkeeping; the child sees only the
    // fields it was designed to read.
    const wire = item => Object.fromEntries(Object.entries(item).filter(([k]) => !k.startsWith('_')))
    const batch = items.slice(0, maxItems).map(wire)
    for (const item of items.slice(0, maxItems)) this.inflight.add(item.id)
    try {
      const out = await classify(batch)
      if (!out || !out.ok) return { ok: false, reason: (out && out.reason) || 'classifier failed', added: 0 }
      const fresh = {}
      let unstable = 0
      for (const result of out.results || []) {
        const item = byId.get(result.id)
        if (!item) continue
        const hint = item.type === 'free-text'
          ? customHint(item, result, acceptConfidence)
          : orderHint(item, result, acceptConfidence)
        if (!hint) continue
        if (item.type === 'free-text') {
          // Keyed by node+situation with an empty code signature: the reading
          // belongs to the question, not to one particular option list.
          const key = hintKey(item._nodeId, item._situation, [])
          fresh[key] = { ...(fresh[key] || {}), custom: hint }
        } else {
          // A contradicting answer only wins if it is confident. Measured on
          // this machine: the same question asked twice a minute apart came back
          // with opposite rankings at confidence ≈0.5, so without this guard the
          // order flips from one question to the next and looks like noise.
          // Keeping the incumbent makes the display stable; a confident answer
          // (>= stableConfidence) still replaces it.
          const prior = this.get(item.id)
          const flips = prior && Array.isArray(prior.order) && prior.order[0] && prior.order[0] !== hint.order[0]
          if (flips && hint.confidence < stableConfidence) {
            unstable += 1
            continue
          }
          fresh[item.id] = { ...(fresh[item.id] || {}), ...hint, ...(flips ? { replaced: true } : {}) }
        }
      }
      const added = Object.keys(fresh).length
      if (added) this.merge(fresh)
      return {
        ok: true,
        reason: 'ok',
        asked: out.results ? out.results.length : 0,
        added,
        unstable,
        model: out.model || '',
      }
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error), added: 0 }
    } finally {
      for (const item of items.slice(0, maxItems)) this.inflight.delete(item.id)
    }
  }
}
