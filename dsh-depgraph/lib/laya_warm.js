/**
 * Resident laya worker (design doc: "pre-warm while the agent is working").
 *
 * The one-shot classifier pays a checkpoint load on every batch: measured on
 * this laptop at 4.75 s, against ~0.17 s for the inference itself. Keeping the
 * process warm moves that cost out of the request path; the price is ~1.8 GB of
 * resident memory while it is up, which is why the worker shuts itself down
 * after a short idle period and the plugin kills it on unload.
 *
 * What it is not: it is not a cache of answers, and it holds no authority. It
 * only transports a batch to the same script the one-shot path runs -- the
 * guardrails live in hints.js, above both transports.
 *
 * Safety, unchanged from the one-shot path: the interpreter comes from a code
 * constant, the script must be an absolute path to a regular file, the child
 * runs with `shell: false` and a stripped environment, and no configuration
 * value is ever parsed as a command.
 */
import { spawn as realSpawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ALLOWED_PYTHONS, childEnv, checkScriptPath, findPython } from './laya.js'

export const DEFAULT_IDLE_MS = 45_000
export const DEFAULT_READY_TIMEOUT_MS = 90_000

/** Last N characters of stderr are kept for diagnostics; logs are never parsed. */
const STDERR_KEEP = 4000

/**
 * Whether a pid looks like our own classifier.
 *
 * Used only for orphan cleanup: a pid left behind by a crashed plugin is killed
 * **only** when its command line names our script. Anything else is left alone,
 * because a pidfile can be stale and pointing it at an unrelated process is a
 * far worse mistake than leaking 1.8 GB.
 */
export function looksLikeOurs(pid, scriptPath, deps = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  const readFile = deps.readFile || (p => fs.readFileSync(p, 'utf8'))
  try {
    const cmdline = readFile(`/proc/${pid}/cmdline`)
    return cmdline.includes('--serve') && cmdline.includes(String(scriptPath || ''))
  } catch {
    return false
  }
}

export class LayaWorker {
  constructor(options = {}) {
    this.script = options.script || ''
    this.modelRoot = options.modelRoot || ''
    this.timeoutMs = Number(options.timeoutMs) || 60_000
    this.idleMs = Number(options.idleMs) || DEFAULT_IDLE_MS
    this.readyTimeoutMs = Number(options.readyTimeoutMs) || DEFAULT_READY_TIMEOUT_MS
    this.pidFile = options.pidFile || ''
    this.spawnImpl = options.spawn || realSpawn
    // Injectable for tests; production always uses the constants in laya.js.
    this.python = options.python || ''

    this.child = null
    this.ready = null
    // Set only when the ready line arrives. `ready` is the in-flight promise
    // and says nothing about whether the checkpoint finished loading.
    this.readyInfo = null
    this.pending = new Map()
    this.nextId = 1
    this.buffer = ''
    this.stderr = ''
    this.idleTimer = null
    this.readyTimer = null
    this.lastFailure = null
    this.failures = 0
    // After a failed start the worker backs off instead of spawning a doomed
    // python on every tool call: a missing checkpoint must not turn agent
    // activity into a spawn storm.
    this.retryAfter = 0
    this.loadMs = 0
    this.requests = 0
    this.lastUsedAt = 0
  }

  get alive() {
    return !!this.child && this.readyInfo !== null
  }

  state() {
    return {
      alive: this.alive,
      requests: this.requests,
      loadMs: this.loadMs,
      idleMs: this.idleMs,
      lastUsedAt: this.lastUsedAt,
      failures: this.failures,
      lastError: this.lastFailure || '',
      stderrTail: this.stderr.slice(-300),
    }
  }

  /** Resolve the interpreter and script, or explain why not. */
  resolveBinary() {
    const python = this.python || findPython(ALLOWED_PYTHONS)
    if (!python) return { ok: false, reason: 'no allowed python interpreter found' }
    const script = checkScriptPath(this.script)
    if (!script.ok) return { ok: false, reason: script.reason }
    return { ok: true, python, script: script.path || this.script }
  }

  /**
   * Kill a worker left behind by a previous run, then forget the pidfile.
   *
   * Called once per plugin load. Deliberately conservative: only a pid whose
   * command line names this exact script is touched.
   */
  reapOrphan() {
    if (!this.pidFile) return { reaped: false }
    let pid = 0
    try {
      pid = Number(fs.readFileSync(this.pidFile, 'utf8').trim())
    } catch {
      return { reaped: false }
    }
    const reaped = looksLikeOurs(pid, this.script)
    if (reaped) {
      try { process.kill(pid, 'SIGTERM') } catch { /* already gone */ }
    }
    this.clearPidFile()
    return { reaped, pid }
  }

  writePidFile(pid) {
    if (!this.pidFile) return
    try {
      fs.mkdirSync(path.dirname(this.pidFile), { recursive: true })
      fs.writeFileSync(this.pidFile, String(pid))
    } catch { /* a missing pidfile only costs an orphan check */ }
  }

  clearPidFile() {
    if (!this.pidFile) return
    try { fs.unlinkSync(this.pidFile) } catch { /* already gone */ }
  }

  /** Start the process and wait for its ready line. Idempotent. */
  warm() {
    if (this.alive) return Promise.resolve({ ok: true, reused: true })
    if (this.ready) return this.ready

    const binary = this.resolveBinary()
    if (!binary.ok) return Promise.resolve({ ok: false, reason: binary.reason })
    if (this.retryAfter > Date.now()) {
      return Promise.resolve({ ok: false, reason: `backing off after ${this.failures} failed start(s): ${this.lastFailure || 'unknown'}`, backingOff: true })
    }

    const env = childEnv({ modelRoot: this.modelRoot })
    if (this.modelRoot) env.LAYA_MODEL_ROOT = this.modelRoot

    this.ready = new Promise(resolve => {
      let settled = false
      const finish = value => {
        if (settled) return
        settled = true
        this.readyTimer && clearTimeout(this.readyTimer)
        this.readyTimer = null
        if (!value.ok) {
          this.ready = null
          // 15 s, 30 s, 45 s… capped at 5 min. Enough that a missing model
          // costs one attempt instead of one attempt per tool call.
          const backoff = Math.min(5 * 60_000, 15_000 * Math.max(1, this.failures))
          this.retryAfter = Date.now() + backoff
        }
        resolve(value)
      }

      let child
      try {
        child = this.spawnImpl(binary.python, ['-I', binary.script, '--serve'], {
          shell: false,
          stdio: ['pipe', 'pipe', 'pipe'],
          env,
        })
      } catch (error) {
        this.lastFailure = `spawn failed: ${error.message}`
        this.failures += 1
        finish({ ok: false, reason: this.lastFailure })
        return
      }

      this.child = child
      this.buffer = ''
      this.stderr = ''
      this.writePidFile(child.pid)

      this.readyTimer = setTimeout(() => {
        this.lastFailure = `worker did not become ready in ${this.readyTimeoutMs}ms`
        this.failures += 1
        this.kill('ready timeout')
        finish({ ok: false, reason: this.lastFailure })
      }, this.readyTimeoutMs)
      if (this.readyTimer.unref) this.readyTimer.unref()

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => this.onData(chunk, finish))
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', chunk => {
        this.stderr = (this.stderr + chunk).slice(-STDERR_KEEP)
      })
      child.on('error', error => {
        this.lastFailure = `process error: ${error.message}`
        this.failures += 1
        this.failAll(this.lastFailure)
        finish({ ok: false, reason: this.lastFailure })
      })
      child.on('close', code => {
        const wasReady = this.readyInfo !== null
        this.child = null
        this.readyInfo = null
        this.clearPidFile()
        this.clearIdle()
        this.failAll(`worker exited (code ${code})`)
        if (wasReady) this.ready = null
        // A close before ready means the load never finished; the ready timer
        // or the caller's own timeout reports it.
      })

      child.stdin.on('error', () => { /* EPIPE after a crash is expected */ })
    })

    return this.ready
  }

  onData(chunk, onReady) {
    this.buffer += chunk
    let index
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (!line) continue
      let parsed
      try {
        parsed = JSON.parse(line)
      } catch {
        // Not protocol: the library sometimes prints on stdout before fd 1 is
        // redirected. Logged, never treated as an answer.
        this.stderr = (this.stderr + `\n[stdout] ${line}`).slice(-STDERR_KEEP)
        continue
      }
      if (parsed && typeof parsed.ready === 'boolean') {
        if (parsed.ready) {
          this.loadMs = Number(parsed.load_ms) || 0
          this.readyInfo = { model: parsed.model || '', loadMs: this.loadMs }
          this.failures = 0
          this.retryAfter = 0
          this.touch()
          onReady({ ok: true, model: parsed.model || '', loadMs: this.loadMs })
        } else {
          this.lastFailure = parsed.error || 'worker refused to start'
          this.failures += 1
          onReady({ ok: false, reason: this.lastFailure })
        }
        continue
      }
      const entry = this.pending.get(parsed && parsed.id)
      if (!entry) continue
      this.pending.delete(parsed.id)
      clearTimeout(entry.timer)
      entry.resolve(parsed)
    }
  }

  failAll(reason) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.resolve({ ok: false, error: reason, results: [] })
    }
    this.pending.clear()
  }

  clearIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  /** Push the idle deadline out. Called on every use and on agent activity. */
  touch() {
    this.lastUsedAt = Date.now()
    if (!this.alive) return
    this.clearIdle()
    const idleMs = this.idleMs
    if (!(idleMs > 0)) return
    this.idleTimer = setTimeout(() => this.kill('idle'), idleMs)
    if (this.idleTimer.unref) this.idleTimer.unref()
  }

  kill(reason = 'killed') {
    this.clearIdle()
    const child = this.child
    this.child = null
    this.ready = null
    this.readyInfo = null
    this.clearPidFile()
    this.failAll(`worker stopped (${reason})`)
    if (!child) return
    try { child.stdin.end() } catch { /* already closed */ }
    try { child.kill('SIGTERM') } catch { /* already gone */ }
  }

  /** Run one batch. Warms first, then sends one request line. */
  async run(items) {
    const started = await this.warm()
    if (!started.ok) return { ok: false, reason: started.reason, model: '', results: [] }
    if (!this.child) return { ok: false, reason: 'worker went away', model: '', results: [] }

    const id = String(this.nextId++)
    this.requests += 1
    this.touch()

    const batch = Array.isArray(items) ? items : []
    const answer = await new Promise(resolve => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        // A stuck request means the worker is unusable: stop it, so the next
        // call starts from a clean checkpoint instead of queueing forever.
        this.kill('request timeout')
        resolve({ ok: false, error: `request timed out after ${this.timeoutMs}ms`, results: [] })
      }, this.timeoutMs)
      if (timer.unref) timer.unref()
      this.pending.set(id, { resolve, timer })
      try {
        this.child.stdin.write(JSON.stringify({ id, items: batch }) + '\n')
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        resolve({ ok: false, error: `write failed: ${error.message}`, results: [] })
      }
    })

    this.touch()
    this.lastFailure = answer.ok ? '' : String(answer.error || 'request failed')
    if (!answer.ok) this.failures += 1
    return {
      ok: answer.ok === true,
      reason: answer.ok ? 'ok' : this.lastFailure,
      model: answer.model || '',
      results: answer.results || [],
      loadMs: this.loadMs,
      totalMs: Number(answer.total_ms) || 0,
    }
  }

  dispose() {
    this.kill('dispose')
  }
}
