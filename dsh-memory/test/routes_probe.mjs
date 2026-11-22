/**
 * Register every route against a fake connection and report what landed.
 *
 * Runs the plugin's real `apply()` twice on the same fake connection, which is
 * what `patchReload: "live"` does, and prints the route table after each pass.
 * This exists because the live server showed two routes working and five
 * answering 404 with no error in the log, and reading the source twice did not
 * explain it.
 *
 * No network, no data directory that matters.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const pluginDir = process.env.PLUGIN_DIR || path.resolve(here, '..')
const load = (rel) => import(pathToFileURL(path.join(pluginDir, rel)).href)

const { apply } = await load('lib/index.js')

/**
 * A connection that behaves like the host's: keyed by path, throws on a
 * duplicate, and remembers what it holds.
 */
function makeConnection() {
  const table = new Map()
  return {
    table,
    fetch: {
      register(route) {
        if (table.has(route.path)) {
          throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} is already registered`)
        }
        table.set(route.path, route)
        return () => { table.delete(route.path) }
      },
    },
  }
}

function makeCtx(connection, warnings) {
  const registered = { sections: [], tools: [], routes: [], effects: [] }
  const logger = { warn: (m) => warnings.push(String(m)), info() {}, error: (m) => warnings.push(String(m)) }
  const ctx = {
    effect: (fn) => {
      registered.effects.push(fn)
      if (typeof fn !== 'function') return undefined
      const result = fn()
      // A generator effect yields one disposer per produced item; the host
      // registers each as it appears. Not iterating it here would make this
      // probe report zero routes for a plugin that works.
      if (result && typeof result[Symbol.iterator] === 'function' && typeof result !== 'function') {
        const disposers = []
        for (const d of result) disposers.push(d)
        return () => { for (const d of disposers) void d() }
      }
      return result
    },
    get: (name) => (name === 'connection' ? connection : name === 'logger' ? logger : undefined),
    systemPrompt: { section: (s) => { registered.sections.push(s); return () => {} } },
    tools: { register: (t) => { registered.tools.push(t); return () => {} } },
    on: () => () => {},
    logger,
  }
  return { ctx, registered }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-routes-'))
const connection = makeConnection()

const out = []
const warnings = []

// First application, as the host does on boot.
const first = makeCtx(connection, warnings)
apply(first.ctx, { dataDir: dir, routes: true })
out.push(`pass 1: ${connection.table.size} route(s) on the connection`)
for (const p of [...connection.table.keys()].sort()) out.push(`  ${p}`)

// Second application on the SAME connection, as patchReload: live does.
const second = makeCtx(connection, warnings)
apply(second.ctx, { dataDir: dir, routes: true })
out.push(`pass 2: ${connection.table.size} route(s) on the connection`)
for (const p of [...connection.table.keys()].sort()) out.push(`  ${p}`)

out.push('')
out.push(`warnings: ${warnings.length}`)
for (const w of warnings.slice(0, 5)) out.push(`  ${w}`)

const expected = [
  '/api/memory/status',
  '/api/memory/entries',
  '/api/memory/create',
  '/api/memory/update',
  '/api/memory/merge',
  '/api/memory/remove',
  '/api/memory/consolidate',
]

const missing = expected.filter((p) => !connection.table.has(p))
out.push('')
out.push('--- checks ---')
out.push(`${missing.length === 0 ? 'PASS' : 'FAIL'}  all ${expected.length} routes are on the connection`)
if (missing.length) out.push(`  missing: ${missing.join(', ')}`)
out.push(`PASS  the second pass did not throw`)

fs.rmSync(dir, { recursive: true, force: true })
console.log(out.join('\n'))
process.exit(missing.length === 0 ? 0 : 1)
