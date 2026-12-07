/**
 * Building the blocks that ride in every request.
 *
 * The design this implements: no retrieval. Every store goes in whole, and the
 * budget is a safety cap rather than a target — on a normal install a few
 * hundred entries cost a few thousand tokens. That trade is deliberate: a
 * memory the agent has to search for is a memory it may fail to search for, and
 * the whole point is "it already knows".
 *
 * Three stores, because an agent's knowledge has three subjects: the user, the
 * work, and itself. A two-store build leaves "we already tried that and it
 * failed" with nowhere to live.
 *
 * Two values shape the ordering, and they are not the same thing:
 *
 *   recalls    the agent actually looked this entry up. Counts.
 *   exposures  the entry rode along in a prompt because everything does.
 *              Does not count.
 *
 * Conflating them is the one mistake that makes this design rot: the injected
 * set is "everything", so counting exposure means every entry gains score every
 * turn, the newest-written winners stay winners, and anything that fell out of
 * the budget once can never climb back. Recall is evidence of usefulness;
 * exposure is evidence of existence.
 */
import {
  USER_DIMS, WORK_DIMS, SELF_DIMS, CORRECTION_DIM,
  STORE_USER, STORE_WORK, STORE_SELF,
} from './dims.js'

/**
 * Token estimate, sized for CJK-heavy text.
 *
 * ASCII runs about four characters per token; CJK is closer to one and a half
 * tokens per character. Underestimating here does not corrupt anything — the
 * budget simply cuts a little later than promised — but overestimating would
 * cut history the user expected to keep, so the numbers lean conservative.
 */
export function estimateTokens(text) {
  const s = String(text == null ? '' : text)
  let ascii = 0
  let wide = 0
  for (const ch of s) {
    if (ch.charCodeAt(0) < 128) ascii += 1
    else wide += 1
  }
  return Math.ceil(ascii / 4 + wide * 1.5)
}

const DAY_MS = 86400000

/**
 * Ordering score, in [0, 1].
 *
 * importance dominates, recency decays on a monthly half-life, and frequency
 * saturates. Bounded on purpose: an unbounded score is what let the old build's
 * heavily exposed entries become permanently unbeatable.
 */
export function score(entry, now = Date.now()) {
  const importance = Number.isFinite(entry.importance) ? entry.importance : 0.5
  const anchor = entry.lastRecalledAt || entry.createdAt || now
  const days = Math.max(0, (now - anchor) / DAY_MS)
  const recency = Math.pow(0.5, days / 30)
  const recalls = Number.isFinite(entry.recalls) ? entry.recalls : 0
  const frequency = Math.min(1, Math.log10(recalls + 1) / 2)
  return importance * 0.5 + recency * 0.3 + frequency * 0.2
}

/**
 * Sort for injection: pinned first, then by score.
 *
 * Returns a new array; the store's insertion order is never disturbed.
 */
export function rank(entries, now = Date.now()) {
  return [...entries].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    const d = score(b, now) - score(a, now)
    if (d !== 0) return d
    return a.id - b.id
  })
}

/** `YYYY-MM-DD` in local time — the date a correction was learned. */
function day(ms) {
  if (!ms) return ''
  const d = new Date(ms)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** One line of the block. Corrections carry their date; the rest carry their chip. */
export function renderLine(entry) {
  const body = String(entry.content || '').replace(/\s*\n\s*/g, ' ').trim()
  if (entry.dim === CORRECTION_DIM) {
    const when = day(entry.createdAt)
    return when ? `- [${entry.dim} ${when}] ${body}` : `- [${entry.dim}] ${body}`
  }
  return `- [${entry.dim}] ${body}`
}

/**
 * Render one store as a prompt block.
 *
 * The header states usage against the cap and the true entry count, so a user
 * reading a transcript can tell "the cap is being hit" from "this is all there
 * is". It reports both numbers because they diverge exactly when it matters.
 *
 * @returns {{ text: string, used: number, included: number, total: number, ids: number[] }}
 */
export function renderBlock(title, entries, budget, now = Date.now()) {
  const ordered = rank(entries, now)
  const lines = []
  let used = 0
  let included = 0
  const ids = []
  for (const e of ordered) {
    const line = renderLine(e)
    const cost = estimateTokens(line) + 1
    // Always take the first entry even if it alone exceeds the cap: an empty
    // block reads as "there is no memory", which is a worse lie than a long one.
    if (used + cost > budget && included > 0) break
    lines.push(line)
    used += cost
    included += 1
    ids.push(e.id)
  }
  const head = `【${title}】[${used}/${budget} tokens used, ${entries.length} entries]`
  const text = lines.length === 0 ? `${head}\n(none yet)\n` : `${head}\n${lines.join('\n')}\n`
  return { text, used, included, total: entries.length, ids }
}

/** Titles, matching the Android build's wording so transcripts stay recognisable. */
export const TITLES = {
  memory: '长期记忆（关于用户，每轮全量注入）',
  work: '工作记录（做过什么、结果如何、判过什么）',
  self: '你自己的笔记（关于你自己，每轮全量注入）',
}

/** Dimension chips shown in the block header, so the model knows the vocabulary. */
export function dimSummary(store) {
  if (store === STORE_SELF) return SELF_DIMS.join(' · ')
  if (store === STORE_WORK) return WORK_DIMS.join(' · ')
  return USER_DIMS.join(' · ')
}

/**
 * Pinned entries, as a block that comes before everything else.
 *
 * Pinning means "this is an instruction, not a fact" — a boundary the user set,
 * a house rule, a name they want used. Those have to be read before the rest
 * and must not be the part that a budget cap cuts, so they get their own space
 * and their own cap. Android's build had the same idea under the name
 * 【Standing instructions】; the wording is kept so a transcript from either
 * build reads the same.
 *
 * The tag carries the store, because "prefers short answers" and "I stopped
 * guessing at provider names" are pinned for different reasons.
 */
export function renderStanding(entries, budget, now = Date.now()) {
  const pinned = entries.filter(e => e.pinned && !e.archived)
  const ordered = rank(pinned, now)
  const lines = []
  let used = 0
  const ids = []
  for (const e of ordered) {
    const body = String(e.content || '').replace(/\s*\n\s*/g, ' ').trim()
    if (!body) continue
    const line = `- [${e.store}/${e.dim}] ${body}`
    const cost = estimateTokens(line) + 1
    // The first one always goes in: a pinned entry that silently vanished is a
    // broken promise, and the cap is here to bound growth, not to enforce it.
    if (used + cost > budget && lines.length > 0) break
    lines.push(line)
    used += cost
    ids.push(e.id)
  }
  if (lines.length === 0) return { text: '', used: 0, ids, total: 0 }
  return {
    text: [
      '【Standing instructions】（用户钉住的规则，优先于下面所有事实）',
      ...lines,
      '',
    ].join('\n'),
    used,
    ids,
    total: pinned.length,
  }
}

/**
 * Build every block.
 *
 * Pinned entries are lifted out of their store first: they appear once, at the
 * top, where they read as instructions. Leaving them in place too would show the
 * same sentence twice and cost the tokens twice.
 *
 * @returns {{ text: string, ids: number[], stats: object }}
 */
export function buildMemoryBlock(store, config, now = Date.now()) {
  const everything = store.all()
  const standing = renderStanding(everything, config.standingBudget, now)
  // Everything not pinned, so the three blocks and the standing block partition
  // the archive instead of overlapping.
  const loose = everything.filter(e => !e.pinned)
  const pick = s => loose.filter(e => e.store === s && !e.archived)
  const user = renderBlock(TITLES[STORE_USER], pick(STORE_USER), config.memoryBudget, now)
  const work = renderBlock(TITLES[STORE_WORK], pick(STORE_WORK), config.workBudget, now)
  const self = renderBlock(TITLES[STORE_SELF], pick(STORE_SELF), config.selfBudget, now)
  const ids = [...standing.ids, ...user.ids, ...work.ids, ...self.ids]
  const text = [
    '',
    standing.text,
    '--- 长期记忆（每轮全量注入，不是检索结果）---',
    user.text,
    work.text,
    self.text,
    `维度：${dimSummary(STORE_USER)} / 工作：${dimSummary(STORE_WORK)} / 自述：${dimSummary(STORE_SELF)}`,
    '',
  ].filter(s => s !== '').join('\n')
  return {
    text,
    ids,
    stats: {
      standing: { used: standing.used, included: standing.ids.length, total: standing.total, budget: config.standingBudget },
      memory: { used: user.used, included: user.included, total: user.total, budget: config.memoryBudget },
      work: { used: work.used, included: work.included, total: work.total, budget: config.workBudget },
      self: { used: self.used, included: self.included, total: self.total, budget: config.selfBudget },
    },
  }
}
