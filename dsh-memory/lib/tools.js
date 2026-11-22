/**
 * The `memory` tool — what the agent calls when it wants to look at or change
 * what it remembers.
 *
 * The action list is deliberately short, and the destructive one is bounded:
 * `remove` exists because the user sometimes does say "forget that", but the
 * tool description tells the model not to reach for it unprompted. Guidance in
 * a description is not a hard boundary, which is why the consolidator never
 * gets this tool at all — it works through a separate path whose operation set
 * has no delete in it.
 */
import {
  USER_DIMS, WORK_DIMS, SELF_DIMS,
  STORE_USER, STORE_WORK, STORE_SELF, STORES, CORRECTION_DIM,
} from './dims.js'
import { ENTITY_TYPES } from './store.js'
import { score, renderLine } from './prompt.js'

export const ACTIONS = ['add', 'list', 'search', 'entities', 'update', 'merge', 'remove', 'pin', 'stats']

/**
 * Where an `add` lands when the caller omits `dim`. The consolidator always
 * names one; this is the human-facing fallback, and it must be a dimension that
 * exists in that store — a default of 笔记 in the work store would have been
 * normalised away to 事 and silently changed the caller's meaning.
 */
const DEFAULT_DIM = { [STORE_USER]: '笔记', [STORE_WORK]: '事', [STORE_SELF]: '身份' }

/** Text renderer for a tool result body. */
function text(value) {
  const s = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return [{ type: 'text', text: s }]
}

function line(entry, now) {
  const s = score(entry, now).toFixed(2)
  const pin = entry.pinned ? ' ★' : ''
  return `#${entry.id}${pin} [${entry.store}/${entry.dim}] ${String(entry.content).replace(/\s*\n\s*/g, ' ')}  (score ${s}, recalled ${entry.recalls}×, seen ${entry.exposures}×)`
}

/** One entity card as a line, so a tool result stays scannable. */
function entityLine(e) {
  const attrs = Object.entries(e.attributes || {})
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join('；')
  return `#${e.id} [${e.type}] ${e.name}${attrs ? ` — ${attrs}` : ''}`
}

export function createMemoryTool(service) {
  return {
    name: 'memory',
    description:
      'Read and maintain long-term memory. Three stores, split by whose fact it is: `memory` is what you '
      + `know about the user (dimensions: ${USER_DIMS.join(' / ')}); \`work\` is your record of the work `
      + `(dimensions: ${WORK_DIMS.join(' / ')} — 序 conventions and standing rules, 事 what was done and how it `
      + `turned out, 判 decisions and why a rule changed); \`self\` is your own notes in the first person `
      + `(dimensions: ${SELF_DIMS.join(' / ')}). All three are injected into every request in full, so you do `
      + 'not need to read them before answering — they are already there. '
      + 'Entity cards are NOT injected: they are written by the background pass and can only be read. '
      + 'add = record a durable fact the archive does not have. list = show entries. search = substring match. '
      + 'entities = look up entity cards by name/type/attribute (use this before claiming you do not know '
      + 'what a machine, project or past mistake is — a card probably exists). '
      + 'update = rewrite an entry in place (a 纠正 entry cannot be rewritten; add a new correction instead). '
      + 'merge = fold text into an existing entry. pin = keep it at the top of the block, read as an instruction. '
      + 'remove = delete for real, ONLY when the user explicitly asked to forget something. '
      + 'Do not add memories on your own initiative: a background pass already reads finished conversations '
      + 'and records what matters, so adding the same fact again just duplicates it.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
        id: { type: 'integer', description: 'add: unused. list/search: optional filter. update/merge/remove/pin: the entry id. entities: the card id.' },
        store: { type: 'string', enum: STORES, description: 'For add/list/search: which store.' },
        dim: { type: 'string', description: `For add: the dimension. memory uses ${USER_DIMS.join('/')}; work uses ${WORK_DIMS.join('/')}; self uses ${SELF_DIMS.join('/')}. Defaults to 笔记 / 事 / 身份.` },
        content: { type: 'string', description: 'For add/update/merge: the text. Write facts as short standalone sentences.' },
        q: { type: 'string', description: 'For search/entities: substring to look for (entries: content; entities: name and attribute values).' },
        type: { type: 'string', enum: ENTITY_TYPES, description: 'For entities: only cards of this type.' },
        limit: { type: 'integer', description: 'For list/search/entities: max rows, default 30, max 200.' },
        pinned: { type: 'boolean', description: 'For pin: true to pin, false to unpin. Default true.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => text(value),
    },
    async execute(args) {
      const a = args && typeof args === 'object' ? args : {}
      const action = String(a.action || '').trim()
      const now = Date.now()

      if (action === 'add') {
        const content = String(a.content || '').trim()
        if (!content) return { success: false, error: 'content is required for add' }
        const store = a.store || STORE_USER
        const entry = service.store.add({
          content,
          dim: a.dim || DEFAULT_DIM[store],
          store,
          pinned: a.pinned === true,
          source: 'tool',
        })
        if (!entry) return { success: false, error: 'content is empty after trimming' }
        return { success: true, added: entry, note: 'stored; it will ride in every request from now on' }
      }

      if (action === 'entities') {
        const limit = Math.min(200, Math.max(1, Number(a.limit) || 30))
        const q = String(a.q || '').trim().toLowerCase()
        let rows = typeof service.store.entities === 'function' ? service.store.entities() : []
        if (a.type) rows = rows.filter(e => e.type === a.type)
        if (q) {
          rows = rows.filter(e => {
            if (String(e.name).toLowerCase().includes(q)) return true
            return Object.entries(e.attributes || {}).some(([k, v]) =>
              String(k).toLowerCase().includes(q) || String(v).toLowerCase().includes(q))
          })
        }
        rows = rows
          .sort((x, y) => {
            const ux = Number.isFinite(x.useCount) ? x.useCount : 0
            const uy = Number.isFinite(y.useCount) ? y.useCount : 0
            if (ux !== uy) return uy - ux
            return (y.updatedAt || 0) - (x.updatedAt || 0)
          })
          .slice(0, limit)
        for (const e of rows) {
          try { service.store.touchEntity?.(e.id) } catch { /* measurement only */ }
        }
        return {
          success: true,
          count: rows.length,
          total: typeof service.store.entityStats === 'function'
            ? service.store.entityStats()
            : { total: 0, byType: {} },
          entities: rows.map(e => ({
            id: e.id, name: e.name, type: e.type, attributes: e.attributes,
            useCount: e.useCount, updatedAt: e.updatedAt,
          })),
          rendered: rows.map(entityLine),
          note: 'entity cards are not injected into the prompt; this lookup is the only way to see them',
        }
      }

      if (action === 'list' || action === 'search') {
        const limit = Math.min(200, Math.max(1, Number(a.limit) || 30))
        const q = action === 'search' ? String(a.q || '').trim().toLowerCase() : ''
        let rows = service.store.all().filter(e => !e.archived)
        if (a.store) rows = rows.filter(e => e.store === a.store)
        if (q) rows = rows.filter(e => e.content.toLowerCase().includes(q))
        rows = rows
          .sort((x, y) => {
            if (x.pinned !== y.pinned) return x.pinned ? -1 : 1
            return score(y, now) - score(x, now)
          })
          .slice(0, limit)
        // A tool lookup is the only real "recall" this plugin can observe: the
        // agent went and asked. Injection alone is not use, which is why
        // exposures exist as a separate, non-scoring counter.
        if (rows.length > 0) {
          try { service.store.noteRecall(rows.map(e => e.id)) } catch { /* measurement only */ }
        }
        return {
          success: true,
          count: rows.length,
          total: service.store.stats(),
          entries: rows.map(e => ({
            id: e.id, store: e.store, dim: e.dim, pinned: e.pinned,
            content: e.content, recalls: e.recalls, exposures: e.exposures,
            createdAt: e.createdAt, lastRecalledAt: e.lastRecalledAt,
          })),
          rendered: rows.map(e => line(e, now)),
        }
      }

      if (action === 'update') {
        const r = service.store.update(a.id, a.content, a.dim)
        return r.ok ? { success: true, entry: r.entry, before: r.before } : { success: false, error: r.error }
      }

      if (action === 'merge') {
        const r = service.store.merge(a.id, a.content)
        if (!r.ok) return { success: false, error: r.error }
        return r.unchanged
          ? { success: true, unchanged: true, entry: r.entry, note: 'that text was already in the entry' }
          : { success: true, entry: r.entry }
      }

      if (action === 'remove') {
        const r = service.store.remove(a.id)
        return r.ok
          ? { success: true, removed: r.entry, note: 'deleted for real; this cannot be undone' }
          : { success: false, error: r.error }
      }

      if (action === 'pin') {
        const r = service.store.setPinned(a.id, a.pinned !== false)
        return r.ok ? { success: true, entry: r.entry } : { success: false, error: r.error }
      }

      if (action === 'stats') {
        return {
          success: true,
          stats: service.store.stats(),
          entities: service.store.entityStats ? service.store.entityStats() : { total: 0, byType: {} },
          budgets: {
            memory: service.config.memoryBudget,
            work: service.config.workBudget,
            self: service.config.selfBudget,
            standing: service.config.standingBudget,
          },
          lastConsolidation: service.lastRun(),
        }
      }

      return { success: false, error: `unknown action: ${action} (expected ${ACTIONS.join('/')})` }
    },
  }
}

/** Exported for the HTTP layer, so the panel and the tool agree on formatting. */
export { line as formatEntryLine, CORRECTION_DIM }
