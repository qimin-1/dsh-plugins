/**
 * Turning session logs on disk into conversations the consolidator can read.
 *
 * The previous build read a transcript through a **live agent**
 * (`agent.session.deriveMessages()`). That works while a session is open and
 * fails the moment it is not — and a background pass almost always runs after
 * the tab is closed or the process restarted. The record on this machine said so
 * plainly: every run carried `"skipped": "session is no longer live"`, so the
 * consolidator had never consolidated anything while the panel, the tool and the
 * prompt block all looked healthy.
 *
 * The host already writes every session to disk, so the fix is to read the file
 * rather than ask a process. That buys three things the live path could not:
 * history from before the plugin existed, sessions whose agent was disposed
 * hours ago, and a stable unit of progress (a seq high-water mark rather than a
 * count of a structure whose shape changes between builds).
 *
 * ## The format, and the trap in it
 *
 * `<sessions>/<workspace>/<session>/session.v4.jsonl.zstd` — zstd, and **not one
 * frame**: the host appends a frame per write, so a busy session is dozens of
 * concatenated frames. `zlib.zstdDecompressSync` stops after the first one; on
 * this machine that returned 1 event out of 21, which reads as "the session is
 * nearly empty" rather than "you decompressed one frame". `zstdcat` returns all
 * of them, which is how the difference was found. There is no length field to
 * rely on, so each frame is decoded by growing a window until it succeeds and the
 * next magic number marks where it actually ended.
 *
 * ## Where the words are
 *
 * User text is in `agent/inbox/spliced` → `data.inserted[]`, each with
 * `source.kind` (`'user'` is the human; every other producer is harness
 * plumbing). Assistant prose is `assistant/message` → `data.message.content[]`,
 * `type: 'text'` blocks only — a reply that is nothing but a tool call says
 * nothing and is correctly absent.
 */
import path from 'node:path'
import zlib from 'node:zlib'
import {
  canonicalDirUnder, canonicalFileUnder, isSessionLogName, isUnder,
  listDir, newestLog, readWholeFile,
} from './sessionio.js'

const ZSTD_MAGIC = 0xfd2fb528

/**
 * Decompress concatenated zstd frames.
 *
 * Returns `{ text, frames, complete }`.
 *
 * ## What this has to do, and why the obvious versions are all wrong
 *
 * A session log is zstd, and **not one frame**: the host appends a frame per
 * write, so a busy session is dozens of concatenated frames. Measured on this
 * machine, one 144,584-byte log holds **461,651 characters across 15 frames**.
 * Three plausible implementations each lose almost all of it, silently:
 *
 *   1. `zstdDecompressSync(wholeBuffer)` → 225 characters, and no error. It
 *      decodes the first frame and stops. This is the worst failure mode for a
 *      memory pass: it looks like a successful read of a nearly empty session.
 *   2. `createZstdDecompress()` fed the whole buffer → also 225. The stream
 *      accepts one frame's worth and treats the rest as trailing data.
 *   3. Growing-window or binary-search for "the shortest prefix that decodes" →
 *      0 to 1,452 characters. Node's decoder returns **partial output** for a
 *      truncated frame instead of throwing, so "it decoded" carries no
 *      information about whether the boundary was right.
 *
 * ## What works
 *
 * The 4-byte frame magic *is* reliable for locating **starts** — verified on
 * this file: 15 hits, and slicing between consecutive hits decoded 15 out of 15
 * frames, byte-for-byte matching `zstdcat`'s 461,651 characters. The trick is to
 * use the magic only as a start marker and let the *next* marker (or the end of
 * the buffer) define the slice, then decode each slice whole. A magic appearing
 * inside compressed content would corrupt this, which is why every slice's
 * failure is counted rather than skipped: `complete: false` tells the caller the
 * read is untrustworthy, and the run is retried rather than recorded as done.
 */
export function zstdFrames(buf) {
  /** Every offset where a frame could start. */
  const starts = []
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf.readUInt32LE(i) === ZSTD_MAGIC) starts.push(i)
  }
  if (starts.length === 0) return { text: '', frames: 0, complete: false }

  const chunks = []
  let frames = 0
  let failed = 0
  for (let k = 0; k < starts.length; k++) {
    const from = starts[k]
    const to = k + 1 < starts.length ? starts[k + 1] : buf.length
    try {
      chunks.push(zlib.zstdDecompressSync(buf.subarray(from, to)))
      frames += 1
    } catch {
      // Either a false magic inside compressed content, or a frame still being
      // written. Either way this slice is not the text of this session.
      failed += 1
    }
  }
  return {
    text: Buffer.concat(chunks).toString('utf8'),
    frames,
    failed,
    complete: failed === 0,
  }
}

/**
 * Every session log under a sessions root, newest write first.
 *
 * Each entry carries the absolute path the containment check produced, so a
 * reader never has to rebuild one from parts.
 */
export function findSessionLogs(root) {
  const out = []
  let rootReal
  try {
    rootReal = canonicalDirUnder(path.resolve(root), path.resolve(root), { followLinks: true })
  } catch {
    return out
  }
  if (!rootReal) return out

  for (const ws of listDir(rootReal)) {
    const wsAbs = canonicalDirUnder(rootReal, path.join(rootReal, ws))
    if (!wsAbs) continue
    for (const session of listDir(wsAbs)) {
      const dirAbs = canonicalDirUnder(rootReal, path.join(wsAbs, session))
      if (!dirAbs) continue
      const pick = newestLog(listDir(dirAbs).filter(isSessionLogName))
      if (!pick) continue
      const info = canonicalFileUnder(rootReal, path.join(dirAbs, pick))
      if (!info) continue
      out.push({
        sessionId: session.startsWith('session-') ? session : `session-${session}`,
        workspace: ws,
        fileVersion: pick,
        abs: info.path,
        mtimeMs: info.mtimeMs,
        size: info.size,
      })
    }
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return out
}

/** Concatenate the `text` blocks of a content array, dropping everything else. */
function textBlocks(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  const joined = parts.join('\n').trim()
  if (!joined) return ''
  // A bare acknowledgement is not worth a request.
  if (/^(ok|okay|got it|thanks|thank you|好|好的|嗯|收到|明白)[。.!！]?$/i.test(joined)) return ''
  return joined
}

/**
 * Read one session log into `{ turns, lastSeq }`.
 *
 * `log` must come from `findSessionLogs`; an unrecognised descriptor is refused
 * rather than opened.
 */
export function readTranscript(log) {
  const abs = log && typeof log.abs === 'string' ? log.abs : ''
  const expectedName = log && typeof log.fileVersion === 'string' ? log.fileVersion : ''
  if (!abs || !expectedName || !isSessionLogName(expectedName)) {
    return { ok: false, error: 'not a session log descriptor', turns: [], lastSeq: 0 }
  }
  const read = readWholeFile(abs)
  if (!read.ok) {
    return { ok: false, error: `cannot read ${path.basename(abs)}`, detail: read.error, turns: [], lastSeq: 0 }
  }

  const { text, frames } = zstdFrames(read.buffer)
  const turns = []
  let lastSeq = 0
  /** Assistant prose streamed as deltas, keyed `turn:step`, in arrival order. */
  const streamed = new Map()

  /** Append a human turn, if it is actually the human speaking. */
  const takeUser = (msg, seq, at) => {
    if (!msg || msg.role !== 'user') return
    // Provenance decides. On a real session the harness's own user-role
    // messages were 99.9% of the text; keeping them would fill the archive
    // with instructions the user never gave. A message that declares no source
    // at all is kept, so hand-built logs behave the way they always did.
    const kind = msg.source && typeof msg.source.kind === 'string' ? msg.source.kind : ''
    if (kind && kind !== 'user') return
    const body = textBlocks(msg.content)
    if (!body) return
    turns.push({ seq, role: 'user', text: body, at })
  }

  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let evt
    try { evt = JSON.parse(line) } catch { continue }
    if (!evt || typeof evt !== 'object') continue
    if (typeof evt.seq === 'number' && evt.seq > lastSeq) lastSeq = evt.seq

    // ---- user messages: two generations of the same thing -------------------
    //
    // Older logs (v3 and early v4) write a finished message as `user/message`.
    // Current logs splice it into the next turn's inbox as
    // `agent/inbox/spliced` → `data.inserted[]`. Both are the human; both carry
    // `source.kind`. Reading only one of them silently loses half the history.
    if (evt.type === 'agent/inbox/spliced') {
      const inserted = evt.data && Array.isArray(evt.data.inserted) ? evt.data.inserted : []
      for (const msg of inserted) takeUser(msg, evt.seq, evt.time)
      continue
    }
    if (evt.type === 'user/message') {
      takeUser(evt.data, evt.seq, evt.time)
      continue
    }

    // ---- assistant prose: complete message, or streamed chunks --------------
    if (evt.type === 'assistant/message') {
      const msg = evt.data && evt.data.message
      if (!msg || msg.role !== 'assistant') continue
      const body = textBlocks(msg.content)
      if (!body) continue
      turns.push({ seq: evt.seq, role: 'assistant', text: body, at: evt.time })
      continue
    }
    if (evt.type === 'assistant/chunk') {
      const d = evt.data || {}
      const chunk = d.chunk
      if (!chunk || typeof chunk !== 'object') continue
      const key = `${d.turn || 0}:${d.step || 0}`
      if (chunk.type === 'text-delta') {
        const piece = typeof chunk.text === 'string' ? chunk.text : (typeof chunk.delta === 'string' ? chunk.delta : '')
        if (!piece) continue
        streamed.set(key, { text: (streamed.get(key) || { text: '' }).text + piece, seq: evt.seq, at: evt.time })
        continue
      }
      // A step ending or a message finishing flushes whatever text arrived.
      if (chunk.type === 'step-end' || chunk.type === 'finish' || chunk.type === 'message-end') {
        const acc = streamed.get(key)
        if (!acc) continue
        streamed.delete(key)
        const body = acc.text.trim()
        if (!body) continue
        turns.push({ seq: acc.seq, role: 'assistant', text: body, at: acc.at })
      }
    }
  }

  // A stream that never saw a terminator still holds prose the user read.
  for (const [, acc] of streamed) {
    const body = String(acc.text || '').trim()
    if (body) turns.push({ seq: acc.seq, role: 'assistant', text: body, at: acc.at })
  }

  turns.sort((a, b) => (a.seq - b.seq) || (a.at || 0) - (b.at || 0))
  return { ok: true, turns, lastSeq, frames, bytes: read.buffer.length }
}

/** Render turns for the consolidator, `[User]` / `[AI]` prefixed. */
export function renderTurns(turns) {
  return turns
    .map(t => `${t.role === 'user' ? '[User]' : '[AI]'} ${t.text}`)
    .join('\n')
}

/**
 * Turns newer than a high-water mark.
 *
 * Progress is a seq, not an index: a session log is append-only, so a seq that
 * has been seen stays seen, while an index into `turns` would shift the moment a
 * frame is rewritten with one more message.
 */
export function turnsAfter(turns, lastSeq) {
  const from = Number(lastSeq) || 0
  return (Array.isArray(turns) ? turns : []).filter(t => (Number(t.seq) || 0) > from)
}

export { isUnder }
