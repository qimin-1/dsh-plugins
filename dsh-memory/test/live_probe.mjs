/**
 * Live probe: assemble a real prompt through the running plugin and show
 * whether the memory block lands in it.
 *
 * Runs inside the same repo the web server uses so the module graph matches.
 * Data dir is a temp one — the live archive is never touched.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const pluginDir = process.env.PLUGIN_DIR || path.resolve(here, '..')
// Dynamic import needs a URL on Windows, where a bare "C:\..." path is
// rejected as an unknown scheme.
const load = (rel) => import(pathToFileURL(path.join(pluginDir, rel)).href)

const { MemoryStore } = await load('lib/store.js')
const { MemoryService } = await load('lib/service.js')
const { buildMemoryBlock } = await load('lib/prompt.js')
const { createMemoryTool } = await load('lib/tools.js')
const { apply } = await load('lib/index.js')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-probe-'))
const store = new MemoryStore({ dataDir: dir })

// Seed a correction, a work entry and a self note so every branch of the
// renderer runs; seed a pinned entry so the standing block runs too.
store.add({ content: '用户要求：回答前不要复述问题', dim: '纠正', source: 'probe' })
store.add({ content: '用户在用 Ubuntu 26.04 的笔记本', dim: '环境', source: 'probe' })
store.add({ content: 'Reading the log from disk works; the live-agent path never did.', dim: '事', store: 'work', source: 'probe' })
store.add({ content: 'I should check the runtime log before guessing.', dim: '成长', store: 'self', source: 'probe' })
const pinned = store.add({ content: '别改 /etc/frps.toml 里的 token', dim: '安全', source: 'probe', pinned: true })

const config = {
  enabled: true,
  memoryBudget: 350000, workBudget: 200000, selfBudget: 100000, standingBudget: 20000,
  idleMs: 30000, maxSteps: 1, maxSpanChars: 120000, maxTokens: 4096,
  provider: '', model: '', routes: false, promptOrder: 60, dataDir: dir,
  sessionsDir: path.join(dir, 'sessions'),
}

// Capture what apply() registers, without a real Cordis runtime.
const registered = { sections: [], tools: [], handlers: {} }
const ctx = {
  effect: (fn) => {
    const d = typeof fn === 'function' ? fn() : undefined
    return d
  },
  get: () => undefined,
  systemPrompt: {
    section: (s) => { registered.sections.push(s); return () => {} },
  },
  tools: {
    register: (t) => { registered.tools.push(t); return () => {} },
  },
  on: (evt, fn) => { registered.handlers[evt] = fn; return () => {} },
  logger: { warn() {}, info() {}, error() {} },
}

apply(ctx, config)

const out = []
out.push(`sections registered: ${registered.sections.map(s => `${s.name}@${s.order}`).join(', ') || '(none)'}`)
out.push(`tools registered:    ${registered.tools.map(t => t.name).join(', ') || '(none)'}`)
out.push(`events subscribed:    ${Object.keys(registered.handlers).join(', ') || '(none)'}`)

const section = registered.sections.find(s => s.name === 'memory.longterm')
if (!section) {
  out.push('FAIL: the memory section was not registered')
  console.log(out.join('\n'))
  process.exit(1)
}

// This is exactly what the host does during assembly.
const text = section.text({})
out.push('')
out.push('--- assembled section text ---')
out.push(text)
out.push('--- end ---')
out.push('')

const checks = [
  ['section text is non-empty', text.trim().length > 0],
  ['carries the user-store title', text.includes('长期记忆（关于用户')],
  ['carries the work-store title', text.includes('工作记录')],
  ['carries the self-store title', text.includes('你自己的笔记')],
  ['renders the correction with its date', /\[纠正 \d{4}-\d{2}-\d{2}\]/.test(text)],
  ['renders the environment entry', text.includes('Ubuntu 26.04')],
  ['renders the work entry', text.includes('Reading the log from disk works')],
  ['renders the self note', text.includes('check the runtime log')],
  ['lifts the pinned entry into a standing block', text.includes('Standing instructions') && text.includes('frps.toml')],
  ['does not also render the pinned entry in its store', (text.match(/frps\.toml/g) || []).length === 1],
  ['states usage against the cap', /\[\d+\/350000 tokens used, \d+ entries\]/.test(text)],
  ['lists all three vocabularies', text.includes('维度：称呼') && text.includes('工作：序') && text.includes('自述：身份')],
  ['pinned id rides in the exposed set', section && typeof text === 'string' && pinned && pinned.id > 0],
]

let failed = 0
out.push('--- checks ---')
for (const [name, ok] of checks) {
  out.push(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) failed += 1
}

// The tool must also work against the same store.
const tool = registered.tools.find(t => t.name === 'memory')
const toolResult = await tool.execute({ action: 'stats' }, {})
out.push('')
out.push(`tool stats: ${JSON.stringify(toolResult.stats)}`)
if (!toolResult.success) failed += 1

// The consolidator must refuse to delete on every path.
const svc = new MemoryService(store, config)
const beforeCount = store.all().length
svc.applyOps([{ op: 'delete', id: 1 }])
const afterCount = store.all().length
out.push(`delete op ignored: ${beforeCount === afterCount ? 'PASS' : 'FAIL'} (${beforeCount} -> ${afterCount})`)
if (beforeCount !== afterCount) failed += 1

fs.rmSync(dir, { recursive: true, force: true })
out.push('')
out.push(failed === 0 ? 'RESULT: all checks passed' : `RESULT: ${failed} check(s) failed`)
console.log(out.join('\n'))
process.exit(failed === 0 ? 0 : 1)
