/**
 * Building real session logs on disk, for tests and probes.
 *
 * The consolidator's only input is a session log, so a test that feeds it a
 * message array would be testing a different program than the one that ships.
 * These helpers write actual `session.v4.jsonl.zstd` files the way the host
 * does — including the part that broke the first reader: **the log is a
 * sequence of zstd frames, one per write**, not a single compressed file.
 *
 * `zstdCompressSync` on each batch and concatenation is exactly what the host
 * produces. Anything that decodes only the first frame will read the first
 * batch and silently stop, which is the failure these fixtures exist to catch.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

/**
 * A session log writer.
 *
 * Each `write()` call appends one zstd frame, so a log built with three calls
 * is a three-frame file — the shape that made `zstdDecompressSync(whole)` return
 * a fraction of the text without raising anything.
 */
export class LogBuilder {
  constructor({ sessionId = 'session-test-1', workspace = 'ws' } = {}) {
    this.sessionId = sessionId
    this.workspace = workspace
    this.frames = []
    this.seq = 0
  }

  /** Append events as one frame. Returns the seq of the last event written. */
  write(events) {
    const lines = []
    for (const evt of Array.isArray(events) ? events : [events]) {
      this.seq += 1
      lines.push(JSON.stringify({ seq: this.seq, time: 1_700_000_000_000 + this.seq * 1000, ...evt }))
    }
    this.frames.push(zlib.zstdCompressSync(Buffer.from(`${lines.join('\n')}\n`, 'utf8')))
    return this.seq
  }

  /** A human turn, in the current event generation. */
  user(text) {
    return this.write({
      type: 'agent/inbox/spliced',
      data: { inserted: [{ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }] },
    })
  }

  /** A harness message, the kind that is 99.9% of a real log's characters. */
  injection(text, kind = 'agent-instructions') {
    return this.write({
      type: 'agent/inbox/spliced',
      data: { inserted: [{ role: 'user', content: [{ type: 'text', text }], source: { kind } }] },
    })
  }

  /** A finished assistant message. */
  assistant(text) {
    return this.write({
      type: 'assistant/message',
      data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
    })
  }

  /** Streamed assistant prose, the older generation. */
  assistantStream(text, { turn = 1, step = 1, close = true } = {}) {
    this.write({ type: 'assistant/chunk', data: { turn, step, chunk: { type: 'text-delta', text } } })
    if (close) this.write({ type: 'assistant/chunk', data: { turn, step, chunk: { type: 'step-end' } } })
  }

  /** Write the frames under `<root>/<workspace>/<sessionId>/`. */
  toDisk(root, { version = 'v4', fileName } = {}) {
    const dir = path.join(root, this.workspace, this.sessionId)
    fs.mkdirSync(dir, { recursive: true })
    const name = fileName || `session.${version}.jsonl.zstd`
    const abs = path.join(dir, name)
    fs.writeFileSync(abs, Buffer.concat(this.frames))
    return { abs, dir, size: fs.statSync(abs).size }
  }
}

/** A temp sessions root, cleaned up by the caller's `mkdtemp`. */
export function sessionsRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-sessions-'))
}
