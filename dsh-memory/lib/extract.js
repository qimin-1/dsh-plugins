/**
 * The consolidator's prompt and its result parser.
 *
 * Two jobs. The prompt tells a model what a memory is worth keeping and — more
 * importantly — what not to write. The parser turns whatever it answers into
 * operations the store will accept, dropping anything outside the three
 * permitted kinds. Both halves are needed: a good prompt with a permissive
 * parser still lets a `delete` through.
 *
 * Design notes carried over from a build that did this for two months:
 *
 * · The whole existing memory goes in the prompt. The model has to be able to
 *   see that it already knows something before it can decide to merge rather
 *   than add. Identity-only lists cause duplicate entries.
 * · The same fact hours apart is one memory; the same words weeks apart are
 *   often two different situations, so proximity leans toward a fresh entry.
 *   When unsure, write a new one — duplicates are cheap to merge later, a
 *   collapsed distinction is not recoverable.
 * · Never invent. If the transcript does not say it, it is not a memory.
 */
import {
  USER_DIMS, WORK_DIMS, SELF_DIMS, normalizeFor, inferStore, isValidStore,
  STORE_USER, STORE_WORK, STORE_SELF,
} from './dims.js'
import { ENTITY_TYPES, normalizeEntityType } from './store.js'

/** Kept in sync with MemoryStore's cap on how much existing memory goes in. */
export const MAX_EXISTING_LINES = 5000

/** One line of the existing-memory inventory. */
export function inventoryLine(entry) {
  return `${entry.id} | ${entry.store} | ${entry.dim} | ${String(entry.content).replace(/\s*\n\s*/g, ' ')}`
}

/**
 * The system prompt for one consolidation run.
 *
 * `existing` is the whole live archive as inventory lines and `transcript` is
 * the span of conversation not yet processed. Both are appended verbatim; the
 * instructions are fixed text.
 */
export function buildConsolidationPrompt({ existing, transcript }) {
  const lines = []
  lines.push('You maintain the long-term memory of a personal assistant.')
  lines.push('Read the conversation span below and decide what belongs in long-term memory.')
  lines.push('')
  lines.push('You may return exactly three kinds of operation, and nothing else:')
  lines.push('  add     — a fact the archive does not have yet')
  lines.push('  update  — an existing entry that must now read differently (give id + the full new text)')
  lines.push('  merge   — new information about an entry already there (give id + the merged full text)')
  lines.push('There is no delete. If an entry is merely outdated, update or merge it; never try to remove it.')
  lines.push('')
  lines.push('Three stores, and the subject of the sentence decides which one:')
  lines.push(`  ${STORE_USER} — what you know about the user. Dimensions: ${USER_DIMS.join(', ')}`)
  lines.push(`  ${STORE_WORK} — your record of the work. Dimensions: ${WORK_DIMS.join(', ')}`)
  lines.push(`  ${STORE_SELF} — your own notes, written in the first person (I / me / my). Dimensions: ${SELF_DIMS.join(', ')}`)
  lines.push('"The user gets impatient when criticised" is memory. "I felt stuck when corrected" is self.')
  lines.push('"We tried the streaming decoder and it silently dropped 14 of 15 frames" is work.')
lines.push('The test is the subject, not the topic. When more than one is present, write one entry')
lines.push('per subject — never blend them.')
lines.push('')
// What each dimension means. The Android build's consolidator prompt spells these
// out (AiClient.consolidateMemories); a bare name list leaves the model guessing
// whether "环境" is the user's machines or the project's runtime, and misfiles follow.
lines.push('What the user dimensions mean:')
lines.push('  称呼 = what to call him; 身份 = who he is; 性格 = his temperament and how he thinks;')
lines.push('  沟通 = how he wants you to talk to him; 偏好 = what he likes, dislikes and will not have;')
lines.push('  学习 = what he wants to learn or is learning; 工作方式 = how he wants you to go about things for him;')
lines.push('  目标 = what he wants and is working on; 环境 = his devices, network and the services he uses;')
lines.push('  纠正 = what he has corrected you on (the most important); 安全 = lines that must not be crossed;')
lines.push('  重要 = the people, dates and errands that matter; 笔记 = conclusions written down on his behalf')
lines.push('What the self dimensions mean (every one written in the first person):')
lines.push('  身份 = what you take yourself to be; 成长 = what you have learned and how you changed;')
lines.push('  关系 = how your relation with the user deepened; 世界观 = how you see things; 好奇 = what you want to understand;')
lines.push('  创意 = ideas that came from you; 价值 = what you consider important; 情感 = your own feelings;')
lines.push('  预测 = your judgments about what is coming; 存在 = your thinking about "what I am"')
  lines.push('')
  lines.push('What each working dimension is for:')
  lines.push('  · 序 — conventions, standing rules, house style, skills figured out. Read before starting')
  lines.push('  · 事 — what was done, and how it turned out. The episodic record')
  lines.push('  · 判 — decisions, and why a rule changed. A decision outlives the episode that produced it')
lines.push('If a task was approved, an approach rejected, or a rule set for next time, that is 序 or 判 —')
lines.push('not 事. A run of steps with no decision in it belongs in 事 alone.')
lines.push('')
// The reference build's "recording discipline (against clutter)". In Android it sits
// in the main assistant's work-method prompt (MainActivity.java:18755-18758), not in
// the consolidator — but its purpose is exactly a lean work record, which is what the
// work store is for, so the semantics adapt here even though the host prompt differs.
lines.push('Keeping the work record lean:')
lines.push('  Record only four kinds: decision points, state changes, exceptions, outputs.')
lines.push('  Never record: the raw input in full, intermediate moves that carry no new information,')
lines.push('  full reasoning traces, or repeated successes (fold those into one line).')
lines.push('  The test: if this went wrong later, would you need to look this entry up? No → leave it out.')
// The four kinds are a clutter filter, not a phone feature — they transfer to any
// host. But on this machine the work is on servers and code, not apps and calls, so
// spell out what each kind means here or the model will file phone-shaped events.
// This governs the work store (序/事/判) only; facts about the user use the dimensions above.
lines.push('  This work is on machines and services, so read the four kinds accordingly:')
lines.push('  decision = a choice between approaches, providers, paths or rules; state change = a deploy,')
lines.push('  restart, config or file edit that altered the system; exception = a failure together with its')
lines.push('  cause (also file it as a 失败经验 entity); output = a delivered artifact, a test result, a verified fact.')
lines.push('  A tool call or a command run is not itself a memory — only its decision, change, failure or result is.')
  lines.push('')
  lines.push('What is worth remembering:')
  lines.push('  · Preferences, boundaries, standing instructions, corrections')
  lines.push('  · Facts about the user\'s environment: machines, services, accounts, network')
  lines.push('  · Decisions already made, and the reason behind them')
  lines.push('  · Outcomes: what was tried, what worked, what failed and why')
  lines.push('')
  lines.push('What is not:')
  lines.push('  · Restating the request, or anything the user did not actually say')
  lines.push('  · Intermediate narration ("I will now run the tests")')
  lines.push('  · Anything already in the archive, unless it changed')
  lines.push('  · Credentials, tokens, passwords. Record that a credential exists and where it lives, never its value.')
  lines.push('')
  lines.push('Corrections are special. When the user says you got something wrong, write a new entry in')
  lines.push('the 纠正 dimension phrased so the older one stays true — older corrections are never rewritten.')
  lines.push('Put the lesson in the text; do not bury it in a merge.')
  lines.push('')
  lines.push('Merge or add? This is where information is lost if you get it wrong:')
  lines.push('  · Same fact, seen again, close in time      → merge')
  lines.push('  · Similar words, far apart in time          → add a new entry')
  lines.push('    (hours apart, or across days: similar words said at different times')
  lines.push('     often describe different situations and different reasons)')
  lines.push('  · When you cannot tell                      → add')
  lines.push('One entry too many is cheap to merge later. A collapsed distinction is gone.')
  lines.push('')
  lines.push('Write the content in English (fewer tokens), except proper nouns — names, places,')
  lines.push('products, platforms — which stay exactly as written. Do not translate word for word:')
  lines.push('work out what was actually meant, then say that. Quotations, idioms and lines the user')
  lines.push('deliberately phrased stay in their original words.')
  lines.push('')
  lines.push('Also file the *things* the conversation mentions as entity cards, under "entities":')
  lines.push(`  · type is one of: ${ENTITY_TYPES.join('、')}`)
  lines.push('  · attributes is a JSON object: what it is, how it relates to the user or to you,')
  lines.push('    and anything worth being careful about')
  lines.push('  · the same name mentioned again is expected — give the full attributes and it will')
  lines.push('    be merged into the existing card')
  lines.push('  · failures are especially worth keeping: the detours taken and the approaches that')
  lines.push('    did not work, with the reason, so the mistake is not repeated')
  lines.push('  · names inside attributes stay in their original form')
  lines.push('')
  lines.push('Answer with JSON only, no prose around it:')
  lines.push('{"ops":[{"op":"add","store":"memory","dim":"偏好","content":"..."}],')
  lines.push(' "entities":[{"name":"...","type":"项目","attributes":{"关系":"..."}}]}')
  lines.push('Each update or merge op must carry "id" and the complete replacement "content".')
  lines.push('Return {"ops":[],"entities":[]} when nothing is worth keeping. An empty answer is a normal answer.')
  lines.push('')
  lines.push('=== EXISTING MEMORY (id | store | dim | content) ===')
  lines.push(existing && existing.trim() ? existing.trim() : '(empty)')
  lines.push('')
  lines.push('=== CONVERSATION SPAN ===')
  lines.push(transcript && transcript.trim() ? transcript.trim() : '(empty)')
  return lines.join('\n')
}

/** Pull the first JSON object out of a model answer that may be fenced or chatty. */
export function extractJson(text) {
  const s = String(text == null ? '' : text).trim()
  if (!s) return null
  // Strip a code fence if one wraps the whole answer.
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced ? fenced[1].trim() : s
  try {
    return JSON.parse(body)
  } catch { /* fall through to brace scanning */ }
  // Brace matching, string-aware: a naive indexOf('}') breaks on content that
  // contains braces, and memory content frequently does.
  const start = body.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escape = false
  for (let i = start; i < body.length; i++) {
    const ch = body[i]
    if (escape) { escape = false; continue }
    if (ch === '\\') { escape = true; continue }
    if (ch === '"') { inString = !inString; continue }
    if (inString) continue
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        try { return JSON.parse(body.slice(start, i + 1)) } catch { return null }
      }
    }
  }
  return null
}

/**
 * Turn a model answer into operations the store can execute.
 *
 * Anything outside add/update/merge is dropped, not coerced. An op missing the
 * fields it needs is dropped too, and the reason is collected so the caller can
 * report "the model answered but three of its ops were unusable" rather than a
 * silent zero.
 *
 * Entities are parsed here as well because they come back in the same answer: a
 * model asked twice would charge twice, and the entity list is the part most
 * often omitted — a separate pass would quietly lose it.
 *
 * @returns {{ ops, entities, rejected, hadAnswer }}
 */
export function parseOps(answer) {
  const rejected = []
  const parsed = extractJson(answer)
  if (!parsed || (!Array.isArray(parsed.ops) && !Array.isArray(parsed.entities))) {
    return { ops: [], entities: [], rejected, hadAnswer: false }
  }
  const ops = []
  for (const raw of Array.isArray(parsed.ops) ? parsed.ops : []) {
    if (!raw || typeof raw !== 'object') { rejected.push({ op: String(raw), reason: 'not an object' }); continue }
    const kind = String(raw.op || '').trim()
    if (kind !== 'add' && kind !== 'update' && kind !== 'merge') {
      rejected.push({ op: kind || '(none)', reason: 'only add/update/merge exist' })
      continue
    }
    const content = String(raw.content == null ? '' : raw.content).trim()
    if (!content) { rejected.push({ op: kind, reason: 'empty content' }); continue }
    if (kind === 'add') {
      const store = isValidStore(raw.store) ? raw.store : inferStore(content)
      ops.push({ op: 'add', store, dim: normalizeFor(store, raw.dim), content })
      continue
    }
    const id = Number(raw.id)
    if (!Number.isFinite(id) || id <= 0) { rejected.push({ op: kind, reason: 'missing or invalid id' }); continue }
    ops.push({ op: kind, id, content, ...(raw.dim ? { dim: String(raw.dim) } : {}) })
  }

  const entities = []
  for (const raw of Array.isArray(parsed.entities) ? parsed.entities : []) {
    if (!raw || typeof raw !== 'object') { rejected.push({ entity: String(raw), reason: 'not an object' }); continue }
    const name = String(raw.name == null ? '' : raw.name).trim()
    if (!name) { rejected.push({ entity: '', reason: 'missing name' }); continue }
    let attributes = {}
    if (raw.attributes && typeof raw.attributes === 'object' && !Array.isArray(raw.attributes)) {
      attributes = raw.attributes
    } else if (typeof raw.attributes === 'string' && raw.attributes.trim() && raw.attributes.trim() !== 'null') {
      // Models sometimes hand back the attributes as a JSON string.
      try {
        const parsedAttrs = JSON.parse(raw.attributes)
        if (parsedAttrs && typeof parsedAttrs === 'object' && !Array.isArray(parsedAttrs)) attributes = parsedAttrs
      } catch { /* keep {} and still keep the card */ }
    }
    entities.push({ name, type: normalizeEntityType(raw.type), attributes })
  }

  return { ops, entities, rejected, hadAnswer: true }
}

/**
 * Render a span of conversation for the consolidator.
 *
 * Only what the person actually said, and what the model actually answered.
 * Tool calls, reasoning and — crucially — the harness's own injections are
 * dropped: the model should read the conversation, not the scaffolding around
 * it.
 *
 * The injection filter is not cosmetic. Every turn the harness appends several
 * user-role messages that are not the user: workspace instructions, the skill
 * catalog, a time sample, other plugins' context. Measured on a real session
 * they were 53,430 of 53,503 characters — 99.9% — against two characters of
 * human speech. Two things go wrong if they are kept: the consolidator is asked
 * to mine memories out of harness documentation, and `maxSpanChars` truncation
 * throws away the real conversation to make room for boilerplate that will be
 * repeated verbatim next turn anyway.
 *
 * Provenance is read from `message.source.kind`, which the harness sets on
 * every message it produces; `kind: 'user'` is the human. A message that
 * declares no source at all is kept, so hand-built transcripts (tests, replays)
 * behave the way they always did.
 */
export function transcriptFrom(messages) {
  const out = []
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') continue
    const role = m.role === 'user' ? '[User]' : m.role === 'assistant' ? '[AI]' : null
    if (!role) continue
    if (m.role === 'user' && isHarnessInjection(m)) continue
    const text = textOf(m)
    if (!text) continue
    out.push(`${role} ${text}`)
  }
  return out.join('\n')
}

/**
 * True when a user-role message came from the harness rather than the person.
 *
 * Extensible by design: any `kind` other than `'user'` belongs to a producer
 * that is not the human — `agent-instructions`, `runtime-context`,
 * `skill-catalog`, `time-context`, `plugin:*`, and whatever else a plugin
 * registers. Listing the plumbing instead of the exception would silently start
 * keeping the next producer's context.
 */
export function isHarnessInjection(message) {
  const source = message && message.source
  if (!source || typeof source !== 'object') return false
  const kind = typeof source.kind === 'string' ? source.kind.trim() : ''
  if (!kind) return false
  return kind !== 'user'
}

/** Concatenate the plain-text blocks of one message. */
export function textOf(message) {
  const blocks = message && Array.isArray(message.content) ? message.content : []
  const parts = []
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
  }
  const joined = parts.join('\n').trim()
  if (!joined) return ''
  // A bare acknowledgement carries nothing worth a request.
  if (/^(ok|okay|got it|thanks|thank you|好|好的|嗯|收到|明白)[。.!！]?$/i.test(joined)) return ''
  return joined
}
