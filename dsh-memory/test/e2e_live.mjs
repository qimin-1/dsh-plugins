/**
 * End-to-end consolidation against a live model.
 *
 * Everything else in the test suite fakes the model. This one does not: it
 * builds a session-shaped agent, points the service at a real provider, and
 * shows whether a conversation actually becomes memory — the one claim a unit
 * test cannot make.
 *
 * Configuration comes from the environment, never from this file:
 *
 *   DSH_MEMORY_E2E_PROVIDER   provider id the host has configured
 *   DSH_MEMORY_E2E_MODEL      model id to call
 *   DSH_MEMORY_E2E_BASE_URL   optional OpenAI-compatible endpoint
 *   DSH_MEMORY_E2E_API_KEY    optional bearer token for that endpoint
 *
 * With no provider/model set it exits 0 with "skipped" and one line saying what
 * to set — a test that silently passes when unconfigured is worse than no test.
 *
 * Data goes to a temp directory. The live archive is never opened.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const pluginDir = process.env.PLUGIN_DIR || path.resolve(here, '..')
const load = (rel) => import(pathToFileURL(path.join(pluginDir, rel)).href)

const provider = process.env.DSH_MEMORY_E2E_PROVIDER || ''
const model = process.env.DSH_MEMORY_E2E_MODEL || ''

if (!provider || !model) {
  console.log('skipped: set DSH_MEMORY_E2E_PROVIDER and DSH_MEMORY_E2E_MODEL to run this')
  process.exit(0)
}

const { MemoryStore } = await load('lib/store.js')
const { MemoryService } = await load('lib/service.js')

/**
 * One model call over the OpenAI-compatible chat endpoint.
 *
 * Hand-rolled rather than routed through the host so this script can run from a
 * shell, where the host's llm service is not available. The request shape is the
 * same one `service.ask` produces in production.
 */
async function callModel(prompt) {
  const base = (process.env.DSH_MEMORY_E2E_BASE_URL || '').replace(/\/+$/, '')
  const key = process.env.DSH_MEMORY_E2E_API_KEY || ''
  if (!base) return null
  // Only http(s), and never a loopback or private address: this script may hold
  // a real key, and a misconfigured base URL must not send it to itself.
  let url
  try {
    url = new URL(`${base}/chat/completions`)
  } catch {
    throw new Error('DSH_MEMORY_E2E_BASE_URL is not a valid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('only http(s) endpoints are allowed')
  const host = url.hostname.toLowerCase()
  const blocked = /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|169\.254\.|\[?::1\]?$|172\.(1[6-9]|2\d|3[01])\.)/
  if (blocked.test(host)) throw new Error(`refusing a loopback or private endpoint: ${host}`)

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 2048,
      temperature: 0,
      stream: false,
    }),
  })
  if (!res.ok) throw new Error(`upstream ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const body = await res.json()
  const text = body && body.choices && body.choices[0] && body.choices[0].message
    ? body.choices[0].message.content
    : ''
  return typeof text === 'string' ? text : null
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-e2e-'))
const store = new MemoryStore({ dataDir: dir })
const config = {
  enabled: true, memoryBudget: 350000, selfBudget: 100000,
  idleMs: 30000, maxSpanChars: 120000, maxTokens: 4096,
  provider, model, routes: false, promptOrder: 60, dataDir: dir,
}
const service = new MemoryService(store, config)

// A short conversation with two things clearly worth keeping and one line that
// is pure narration. A working consolidator keeps the first two and drops it.
const conversation = [
  { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '我的笔记本是 Ubuntu 26.04，主机名 laptopA。' }] },
  { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '记下了。' }] },
  { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '以后回答我问题，先给结论再展开，别铺垫。' }] },
  { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '明白，先说结论。' }] },
  { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '我现在要去吃饭了。' }] },
]

service.agentFor = () => ({ session: { id: 'e2e-session', deriveMessages: () => conversation } })
service.ask = async ({ prompt }) => callModel(prompt)

const result = await service.consolidateSession('e2e-session')

const entries = store.all()
const out = []
out.push(`run:           ${JSON.stringify({ ok: result.ok, hadAnswer: result.hadAnswer, applied: result.applied, messages: result.messages })}`)
out.push(`answer head:   ${String(result.answerHead || '').slice(0, 200).replace(/\n/g, ' ')}`)
out.push('')
out.push(`entries written: ${entries.length}`)
for (const e of entries) out.push(`  [${e.store}/${e.dim}] ${e.content}`)
out.push('')
out.push(`cursor:        ${JSON.stringify(store.cursors())}`)

const text = entries.map((e) => e.content).join(' ')
const checks = [
  ['the run produced a usable answer', result.hadAnswer === true],
  ['at least one memory was written', entries.length >= 1],
  ['the environment fact was kept', /ubuntu|laptopA/i.test(text)],
  ['the style preference was kept', /结论|铺垫/.test(text)],
  ['no harness plumbing leaked into a memory', !/<system-reminder|<notesKb_pages/.test(text)],
  ['the cursor advanced past what was read', Number(store.cursors()['e2e-session'] || 0) === conversation.length],
  ['the run report is on disk', fs.existsSync(path.join(dir, 'last-run.json'))],
]

let failed = 0
out.push('--- checks ---')
for (const [label, ok] of checks) {
  out.push(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) failed += 1
}

fs.rmSync(dir, { recursive: true, force: true })
out.push('')
out.push(failed === 0 ? 'RESULT: all checks passed' : `RESULT: ${failed} check(s) failed`)
console.log(out.join('\n'))
process.exit(failed === 0 ? 0 : 1)
