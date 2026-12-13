/**
 * Session-scope filter for host-wide prompt sections.
 *
 * `dsh-memory`, `dsh-perception` and `dsh-depgraph` each contribute a global
 * system-prompt section. That is right for the operator's own conversations and
 * wrong for a Bot: a Bot is a persona with a narrowly scoped job, and the whole
 * point of a Bot room is that members see the room, not the operator's machine.
 *
 * Measured before this filter (x79, a fresh teamkit room, 2026-12-12): one
 * `system/message` was **420,594 characters** over 31 blocks, of which
 * `memory.longterm` alone was 390,234 (92.7%) — the operator's pinned standing
 * instructions plus every `[事]` ever consolidated from every unrelated session.
 * Bots inherited it on every wake, output the operator's "predicted next step"
 * footer, and blew a 128k window before their own task began.
 *
 * The rule is deliberately structural, not name-based on one plugin: a session
 * belongs to a Bot when its id or any ancestor's id starts with `teamkit-`.
 * TeamKit rooms use `teamkit-<room>`; standalone Bots use `teamkit-<name>` too;
 * the supervisor uses `teamkit-supervisor`. Subagent children carry
 * `parentSession`, so a child of a room is a Bot as well even when its own id is
 * a UUID.
 */

/** Prefix every teamkit session id starts with. */
export const BOT_SESSION_PREFIX = 'teamkit-'

const norm = (value) => String(value == null ? '' : value).trim()

/**
 * Whether a session id might belong to a Bot, judged by the id alone.
 * A room id is `<prefix><room>`; nothing else in this deployment uses it.
 */
export function looksLikeBotSession(sessionId) {
  return norm(sessionId).startsWith(BOT_SESSION_PREFIX)
}

/**
 * Whether the session receiving an assembly is a Bot session, walking the
 * parent chain so a child of a room is covered.
 *
 * `resolve` supplies a header for one session id (`session.header` or a store
 * lookup). It is optional: without it only the id itself is judged, which is
 * the common case and never throws.
 */
export function isBotSession(session, resolve = null, maxDepth = 8) {
  if (!session) return false
  let id = norm(session.id || (session.header && session.header.id))
  if (!id) return false
  if (looksLikeBotSession(id)) return true
  // The live Session exposes `header.parentSession` directly; a child of a room
  // is a bot session even though its own id is a UUID. This is the path a real
  // assembly takes, and it needs no store lookup.
  const directParent = norm(session.header && session.header.parentSession)
  if (directParent && looksLikeBotSession(directParent)) return true
  if (typeof resolve !== 'function') return false
  // Start from the session's own header. A bare `{ id }` (a projection, a test
  // fixture, an assembly context) has no header, so its own record supplies the
  // first parent link; without this the chain never started.
  let header = session.header || null
  if (!header) {
    try { header = resolve(id) } catch { return false }
  } else if (directParent) {
    // The direct parent already failed the prefix test; the rest of the chain
    // still needs a record for that parent.
    try { header = resolve(directParent) } catch { return false }
  }
  for (let depth = 0; depth < maxDepth; depth += 1) {
    const parent = norm(header && header.parentSession)
    if (!parent) return false
    if (looksLikeBotSession(parent)) return true
    try { header = resolve(parent) } catch { return false }
    if (!header) return false
  }
  return false
}

/**
 * Build a `text` provider for `ctx.systemPrompt.section` that is silent for Bot
 * sessions and unchanged for every other session.
 *
 * - `body()` produces the real block; it is called only when the section is
 *   actually served, so nothing is computed for a Bot turn.
 * - `botBody()` optionally replaces the block for a Bot that was explicitly
 *   granted host awareness (`injectIntoBots`), which keeps that decision in one
 *   place instead of forking each plugin's prompt builder.
 */
export function scopedPromptText(options) {
  const body = typeof options.body === 'function' ? options.body : () => ''
  const injectIntoBots = options.injectIntoBots === true
  const botBody = typeof options.botBody === 'function' ? options.botBody : body
  const resolve = typeof options.resolve === 'function' ? options.resolve : null
  return (context) => {
    const session = context && context.session
    if (!session) return body()
    if (!isBotSession(session, resolve)) return body()
    return injectIntoBots ? botBody(context) : ''
  }
}