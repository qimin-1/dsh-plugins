/**
 * The three dimension ladders, and the rules that keep every entry inside them.
 *
 * Why dimensions at all: without them the consolidator writes prose and the
 * injected block becomes an undifferentiated wall. With them, the block is
 * grouped and the agent can tell a correction ("never do X") from a note
 * ("researched Y on Tuesday") at a glance.
 *
 * The 纠正 (corrections) dimension is deliberately special: the prompt tells
 * the consolidator to record each correction as its own entry with a date and
 * never rewrite an older one. A correction that silently mutates is worse than
 * no correction at all — the agent would keep the lesson but lose when and why
 * it was learned.
 *
 * ## Why three stores and not two
 *
 * The first version had "about the user" and "about myself", which leaves the
 * agent's actual working life homeless: what it tried, what came of it, and
 * which decision changed a rule. Those are not private feelings (自述) and not
 * facts about the user — a build that ran this way for months called them
 * 序/事/判 and injected all three into every request, because an agent that
 * cannot recall "we already tried that and it failed" repeats the failure.
 *
 * So: `memory` = about the user, `work` = about the work, `self` = about itself.
 */

/** What is known about the user. */
export const USER_DIMS = [
  '称呼', '身份', '性格', '沟通', '偏好', '学习', '工作方式',
  '目标', '环境', '纠正', '安全', '重要', '笔记',
]

/**
 * The agent's working record — facts about the work, not about feelings.
 *
 * 序 is first because it is read before starting: conventions, standing rules,
 * skills that were figured out. 事 is the episodic log. 判 is the decisions and
 * the history of why a rule changed — distinct from 事 because a decision can
 * outlive the episode that produced it.
 */
export const WORK_DIMS = ['序', '事', '判']

/** What the agent wrote down about itself, in the first person. */
export const SELF_DIMS = [
  '身份', '成长', '关系', '世界观', '好奇',
  '创意', '价值', '情感', '预测', '存在',
]

export const STORE_USER = 'memory'
export const STORE_WORK = 'work'
export const STORE_SELF = 'self'
export const STORES = [STORE_USER, STORE_WORK, STORE_SELF]

/** The dimension that must never be overwritten, only appended to. */
export const CORRECTION_DIM = '纠正'

const USER_SET = new Set(USER_DIMS)
const WORK_SET = new Set(WORK_DIMS)
const SELF_SET = new Set(SELF_DIMS)

/**
 * Fold an arbitrary label into one of the thirteen.
 *
 * The consolidator is an LLM: it invents labels. A label outside the list is
 * not an error worth failing a run over, but letting it through would grow the
 * vocabulary until grouping stops meaning anything. Unknown labels land in
 * 笔记, which is exactly what "some conclusion worth keeping" is.
 */
export function normalizeUser(cat) {
  if (cat == null) return '笔记'
  const c = String(cat).trim()
  if (USER_SET.has(c)) return c
  if (c === '画像') return '性格'
  if (c === '工作') return '工作方式'
  if (c === '经验' || c === '其他' || c === '') return '笔记'
  return '笔记'
}

/** Fold an arbitrary label into one of the three working dimensions. */
export function normalizeWork(cat) {
  if (cat == null) return '事'
  const c = String(cat).trim()
  if (WORK_SET.has(c)) return c
  // The labels a model reaches for when it means one of the three but does not
  // use the character. Mapping them keeps a good entry out of the wrong bucket.
  if (c === '规则' || c === '约定' || c === '规范' || c === '技能' || c === '偏好') return '序'
  if (c === '决定' || c === '判断' || c === '决策' || c === '结论') return '判'
  if (c === '经验' || c === '失败' || c === '过程') return '事'
  return '事'
}

/** Fold an arbitrary label into one of the ten. */
export function normalizeSelf(cat) {
  if (cat == null) return '身份'
  const c = String(cat).trim()
  if (SELF_SET.has(c)) return c
  return '身份'
}

/** Pick the normalizer that matches the target store. */
export function normalizeFor(store, cat) {
  if (store === STORE_SELF) return normalizeSelf(cat)
  if (store === STORE_WORK) return normalizeWork(cat)
  return normalizeUser(cat)
}

/**
 * Decide which store an entry belongs to when the model did not say.
 *
 * The rule is the subject of the sentence, not the topic: "the user gets
 * impatient when criticised" is a fact about the user; "I felt stuck when
 * corrected" is the agent's own note. The old Android build learned this the
 * hard way — a swallowed `store` defaulted everything to the user store and
 * the "your own notes" block stayed permanently empty.
 *
 * Only English and Chinese first-person markers are recognised. Anything else
 * stays with the user store, because a fact filed as "about me" is recoverable
 * by reading it, while a user fact filed as the agent's private note is not
 * surfaced to the agent as a fact at all.
 *
 * Nothing is inferred into `work`: 事 and 判 are claims about what happened,
 * which a first-person pronoun cannot distinguish from a feeling. The prompt
 * asks for the store explicitly, so silence is not evidence.
 */
export function inferStore(content) {
  const s = String(content || '').trim()
  if (!s) return STORE_USER
  // A sentence that opens in the first person is the agent talking about itself.
  if (/^(i|i'm|i've|i'd|i'll|me|my|mine|myself)\b/i.test(s)) return STORE_SELF
  if (/^我(?!们)/.test(s)) return STORE_SELF
  return STORE_USER
}

/** Whether a store name is one we accept. Unknown stores are rejected, not coerced. */
export function isValidStore(store) {
  return store === STORE_USER || store === STORE_WORK || store === STORE_SELF
}

/** The chip label used in the injected block when a dimension repeats across stores. */
export function dimLabel(store, dim) {
  if (store === STORE_SELF) return `自述·${dim}`
  if (store === STORE_WORK) return `工·${dim}`
  return dim
}
