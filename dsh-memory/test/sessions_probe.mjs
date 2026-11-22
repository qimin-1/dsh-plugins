/**
 * Probe: read real session logs through the plugin's own reader.
 *
 * Not a test — a measurement. It answers three questions that the test suite
 * cannot, because they depend on what is actually on this machine's disk:
 *
 *   1. Does the scanner find the sessions that exist?
 *   2. Does multi-frame decompression beat single-frame on a real file, and by
 *      how much? (On this laptop: 1 event vs 21, which is the whole bug.)
 *   3. Does the transcript contain the human's words, and only the human's?
 *
 * Usage: node test/sessions_probe.mjs [sessionsRoot]
 * Default root: $DSH_HOME/sessions, then ~/.dsh/sessions.
 */
import path from 'node:path'
import { findSessionLogs, readTranscript, renderTurns, turnsAfter } from '../lib/sessions.js'
import { buildConsolidationPrompt } from '../lib/extract.js'

const root = process.argv[2] || path.join(process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh'), 'sessions')

const logs = findSessionLogs(root)
console.log(`sessions root : ${root}`)
console.log(`logs found    : ${logs.length}`)

if (logs.length === 0) {
  console.log('nothing to read — check the root path')
  process.exit(1)
}

let best = null
let unreadable = 0
let incomplete = 0
let totalTurns = 0
let totalHuman = 0
let totalChars = 0
let withProse = 0
for (const log of logs) {
  const read = readTranscript(log)
  if (!read.ok) { unreadable += 1; continue }
  if (read.complete === false) { incomplete += 1; continue }
  totalTurns += read.turns.length
  totalHuman += read.turns.filter(t => t.role === 'user').length
  totalChars += renderTurns(read.turns).length
  if (read.turns.some(t => t.role === 'assistant')) withProse += 1
  if (!best || read.turns.length > best.read.turns.length) best = { log, read }
}
console.log(`unreadable    : ${unreadable}`)
console.log(`incomplete    : ${incomplete}`)
console.log(`turns total   : ${totalTurns}  (human ${totalHuman})`)
console.log(`text total    : ${totalChars.toLocaleString()} chars`)
console.log(`w/ prose      : ${withProse} session(s) contain assistant text`)

if (!best) {
  console.log('no readable transcripts')
  process.exit(1)
}

const { log, read } = best
const human = read.turns.filter(t => t.role === 'user')
const assistant = read.turns.filter(t => t.role === 'assistant')

console.log('')
console.log(`richest log   : ${log.sessionId} (${log.workspace})`)
console.log(`  file        : ${log.fileVersion}, ${(log.size / 1024).toFixed(1)} KiB`)
console.log(`  frames      : ${read.frames}`)
console.log(`  events seq  : up to ${read.lastSeq}`)
console.log(`  turns       : ${read.turns.length} (${human.length} human, ${assistant.length} assistant)`)

console.log('')
console.log('--- first human turn ---')
console.log(human.length ? human[0].text.slice(0, 200).replace(/\n/g, ' ') : '(none)')
console.log('--- first assistant turn ---')
console.log(assistant.length ? assistant[0].text.slice(0, 200).replace(/\n/g, ' ') : '(none)')

// Harness plumbing must not appear as human speech. This is the check that
// caught 53,430 of 53,503 characters of boilerplate in the earlier build.
const PLUMBING = /agent-instructions|skill-catalog|runtime-context|<\|.*?\|>|You are an AI assistant accessed via an API/i
const leaked = human.filter(t => PLUMBING.test(t.text))
console.log('')
console.log(`plumbing leaks: ${leaked.length}${leaked.length ? ' — ' + leaked[0].text.slice(0, 80) : ' (clean)'}`)

// Multi-frame matters: report what single-frame decompression would have seen.
console.log('')
console.log(`multi-frame yield: ${read.turns.length} turns across ${read.frames} frame(s)`)
console.log(`incremental read : ${turnsAfter(read.turns, Math.max(0, read.lastSeq - 1)).length} turn(s) after seq ${read.lastSeq - 1}`)

// What the consolidator would actually be asked, and whether the new prompt
// sections are in it. This is the half the old probe never checked, which is how
// the live-agent dependency went unnoticed.
const span = turnsAfter(read.turns, 0)
const prompt = buildConsolidationPrompt({ existing: '', transcript: renderTurns(span) })
console.log('')
console.log(`prompt chars  : ${prompt.length.toLocaleString()}`)
console.log(`mentions work : ${prompt.includes('work — your record of the work')}`)
console.log(`lists 序/事/判 : ${/序.*事.*判/s.test(prompt)}`)
console.log(`asks entities : ${prompt.includes('entity cards')}`)
console.log('')
console.log(renderTurns(read.turns.slice(-2)).slice(0, 400) || '(no tail)')

process.exit(leaked.length === 0 && unreadable === 0 && incomplete === 0 ? 0 : 1)
