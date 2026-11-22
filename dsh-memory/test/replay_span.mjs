/**
 * Replay a real session log through the plugin's own transcript builder.
 *
 * Takes the decompressed session `.jsonl.zstd` on stdin and prints what the
 * consolidator would have seen: how many messages, how many characters of
 * conversation, and whether the span came out empty. Used to tell apart the two
 * ways a run can advance the cursor without writing a memory — "the span was
 * all plumbing" versus "the model was asked and said nothing worth keeping".
 *
 * No network, no writes, no data directory: read-only over stdin.
 *
 *   zstdcat session.v4.jsonl.zstd | node test/replay_span.mjs
 */
import { transcriptFrom, textOf, isHarnessInjection } from '../lib/extract.js'

const MESSAGE_TYPES = new Set(['system/message', 'user/message', 'assistant/message'])
/** The five message-producing event types the surface can hold. */
const SURFACE_TYPES = new Set([...MESSAGE_TYPES, 'tool/call', 'tool/result'])

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

const raw = await readStdin()
const lines = raw.split('\n').filter((l) => l.trim())

const events = []
for (const line of lines) {
  try {
    events.push(JSON.parse(line))
  } catch {
    // A truncated tail is normal for a log that is still being appended.
  }
}

// Surface order is log order, and the surface only holds message-producing
// events that carry a surfaceOp marker.
const surface = events
  .filter((e) => SURFACE_TYPES.has(e.type) && e.surfaceOp)
  .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))

// The derived history keeps only the roles the model sees. Provenance travels
// on `source`, so the plugin's own filter can tell the person from the harness.
const messages = []
for (const event of surface) {
  const data = event.data
  if (!data || !data.role) continue
  messages.push({ role: data.role, content: data.content, source: data.source })
}

const transcript = transcriptFrom(messages)

const byRole = {}
for (const m of messages) byRole[m.role] = (byRole[m.role] ?? 0) + 1

const withText = messages.filter((m) => textOf(m)).length

/**
 * What the harness contributed versus what the person and the model said.
 *
 * Counted from the declared source rather than from text patterns so the split
 * is the same one `transcriptFrom` makes.
 */
let injectionChars = 0
let injectionCount = 0
let humanChars = 0
let humanCount = 0
for (const m of messages) {
  const text = textOf(m)
  if (!text) continue
  if (m.role === 'user' && isHarnessInjection(m)) {
    injectionChars += text.length
    injectionCount += 1
  } else {
    humanChars += text.length
    humanCount += 1
  }
}
const total = injectionChars + humanChars

console.log(`events parsed:        ${events.length}`)
console.log(`surface messages:     ${messages.length}  ${JSON.stringify(byRole)}`)
console.log(`messages with text:   ${withText}`)
console.log(`transcript chars:     ${transcript.length}`)
console.log(`transcript empty:     ${transcript.trim() ? 'NO' : 'YES'}`)
console.log('')
console.log(`harness injections:   ${injectionCount} msg / ${injectionChars} chars  (dropped)`)
console.log(`human or model text:  ${humanCount} msg / ${humanChars} chars  (sent)`)
console.log(`injection share:      ${total ? ((100 * injectionChars) / total).toFixed(1) : '0'}%`)
console.log('')
if (transcript) {
  const head = transcript.slice(0, 300).replace(/\n/g, ' ⏎ ')
  const tail = transcript.slice(-300).replace(/\n/g, ' ⏎ ')
  console.log(`head: ${head}`)
  console.log('…')
  console.log(`tail: ${tail}`)
} else {
  console.log('(nothing the consolidator would read)')
}
