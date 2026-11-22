/**
 * Optional laya classifier for residual relations.
 *
 * The scanner cannot prove every relation: a few edges stay soft because the
 * config names a target the kernel does not confirm. Those edges are the only
 * place a light model belongs (design doc 8.2) -- the deterministic gate never
 * gets a model, because a gate with a probability in it is not a gate.
 *
 * How the model is reached: a child process running the isolated venv, one
 * batch per call. That keeps the weights out of the plugin's own process
 * (2.3 GB resident) and leaves the machine idle when nothing is classified.
 * Every failure path degrades to "no opinion" -- a missing model must never
 * fail a scan.
 *
 * Executable safety: the interpreter is never taken from configuration. It is
 * picked from a fixed list of known locations and must be a real executable
 * file; the script always travels as a plain argument to that interpreter, so
 * no configuration value is ever parsed as a command. The child also gets a
 * stripped environment: no API keys, no proxy settings, no tokens.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Interpreters this plugin is allowed to run, in order of preference.
 *
 * The list is a code constant on purpose. A configurable interpreter path
 * would turn the plugin config into the ability to execute any program on the
 * machine, so the operator's choice is limited to "which of these" and
 * "whether at all".
 */
export const ALLOWED_PYTHONS = [
  '/opt/laya/venv/bin/python',
  '/usr/bin/python3',
  '/usr/bin/python',
]

/** Defaults; only the switch and the thresholds are configurable. */
export const DEFAULT_LAYA_CONFIG = {
  enabled: false,
  modelRoot: '/opt/laya/models',
  timeoutMs: 60000,
  // Below this the model is guessing; the caller may keep it only as a guess.
  acceptConfidence: 0.5,
  maxItems: 200,
  // How long a warm worker may sit unused before it is shut down. Long enough
  // to cover a pause between two questions in one session, short enough that
  // ~1.8 GB does not sit idle for an evening.
  idleMs: 45000,
  // How long a question may wait for its own fresh judgement before it is shown
  // in graph order. Two numbers because the costs differ: a warm worker answers
  // in ~1 s, a cold one loads the checkpoint first (~4.8 s).
  freshBudgetMs: 2500,
  freshColdBudgetMs: 6500,
  // A contradicting answer has to be this confident to replace a cached one.
  // Near 0.5 the model genuinely flips between two calls on the same question.
  stableConfidence: 0.75,
}

export function layaOptions(config = {}) {
  const raw = config.laya || {}
  const o = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: o.enabled === true,
    script: o.script || '',
    modelRoot: o.modelRoot || DEFAULT_LAYA_CONFIG.modelRoot,
    timeoutMs: Number(o.timeoutMs) || DEFAULT_LAYA_CONFIG.timeoutMs,
    acceptConfidence: Number.isFinite(Number(o.acceptConfidence))
      ? Number(o.acceptConfidence)
      : DEFAULT_LAYA_CONFIG.acceptConfidence,
    maxItems: Number(o.maxItems) || DEFAULT_LAYA_CONFIG.maxItems,
    // Resident worker: warm while the agent works, gone after a short idle.
    // Defaults on, because paying 4.8 s per batch is the worse trade on a
    // machine that has the RAM; `warm: false` restores the one-shot path.
    warm: o.warm !== false,
    idleMs: Number(o.idleMs) || DEFAULT_LAYA_CONFIG.idleMs,
    // 'warm' (default): wait only as long as the worker can plausibly answer;
    // 'always': always pay the cold budget; 'never': never block a question.
    freshWhen: ['always', 'never'].includes(o.freshWhen) ? o.freshWhen : 'warm',
    freshBudgetMs: Number(o.freshBudgetMs) || DEFAULT_LAYA_CONFIG.freshBudgetMs,
    freshColdBudgetMs: Number(o.freshColdBudgetMs) || DEFAULT_LAYA_CONFIG.freshColdBudgetMs,
    stableConfidence: Number.isFinite(Number(o.stableConfidence))
      ? Number(o.stableConfidence)
      : DEFAULT_LAYA_CONFIG.stableConfidence,
  }
}

/**
 * The first allowed interpreter that exists and is executable.
 *
 * The list is a code constant in production. Tests pass their own list of
 * absolute paths; the caller cannot smuggle an arbitrary program in through
 * configuration.
 */
export function findPython(allowed = ALLOWED_PYTHONS) {
  for (const exe of allowed) {
    try {
      fs.accessSync(exe, fs.constants.X_OK)
      if (fs.statSync(exe).isFile()) return exe
    } catch {
      // try the next one
    }
  }
  return ''
}

/** Is a usable interpreter there at all? Cheap check, no process started. */
export function layaAvailable(options = {}) {
  return !!findPython(options.allowedPythons || ALLOWED_PYTHONS)
}

/**
 * Guard the script path.
 *
 * The script must be an absolute path to a regular file. It is handed to the
 * interpreter as an argument, never as a command, so the only thing worth
 * checking is that it is a file and not a directory or a device.
 */
export function checkScriptPath(scriptPath) {
  if (!scriptPath || typeof scriptPath !== 'string') {
    return { ok: false, reason: 'script is not set' }
  }
  if (!path.isAbsolute(scriptPath)) {
    return { ok: false, reason: `script must be an absolute path: ${scriptPath}` }
  }
  let stat
  try {
    stat = fs.statSync(scriptPath)
  } catch {
    return { ok: false, reason: `script does not exist: ${scriptPath}` }
  }
  if (!stat.isFile()) {
    return { ok: false, reason: `script is not a regular file: ${scriptPath}` }
  }
  return { ok: true, reason: '' }
}

/**
 * The child's environment.
 *
 * The point is to hand the model a process that carries none of the operator's
 * credentials: no API keys, no proxy settings, no session tokens. What does
 * have to survive is what an interpreter needs to start at all -- on Windows
 * that includes SYSTEMROOT and PATHEXT, on Linux nothing beyond HOME.
 */
export function childEnv(options = {}) {
  const o = { ...DEFAULT_LAYA_CONFIG, ...options }
  const base = {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME || process.env.USERPROFILE || '',
    LAYA_MODEL_ROOT: o.modelRoot,
    OMP_NUM_THREADS: '3',
    MKL_NUM_THREADS: '3',
    // Keep the model off the GPU: it is a batch tool, not a training job.
    CUDA_VISIBLE_DEVICES: '',
  }
  if (process.platform === 'win32') {
    base.PATH = process.env.PATH || base.PATH
    base.SYSTEMROOT = process.env.SYSTEMROOT || ''
    base.COMSPEC = process.env.COMSPEC || ''
    base.PATHEXT = process.env.PATHEXT || ''
    base.TEMP = process.env.TEMP || ''
    base.TMP = process.env.TMP || ''
    base.SystemDrive = process.env.SystemDrive || ''
  }
  return base
}

/**
 * Run the classifier over a batch of items.
 *
 * @param {Array<{id:string,text:string}>} items
 * @param {object} options
 * @returns {Promise<{ok:boolean, reason:string, model:string, results:Array}>}
 */
export function classifyRelations(items, options = {}) {
  const o = { ...DEFAULT_LAYA_CONFIG, ...options }
  const list = (items || []).slice(0, o.maxItems)

  if (!o.enabled) {
    return Promise.resolve({ ok: false, reason: 'disabled', model: '', results: [] })
  }
  if (!list.length) {
    return Promise.resolve({ ok: true, reason: 'nothing to classify', model: '', results: [] })
  }
  const python = findPython(o.allowedPythons || ALLOWED_PYTHONS)
  if (!python) {
    return Promise.resolve({ ok: false, reason: 'no allowed python interpreter found', model: '', results: [] })
  }
  const script = checkScriptPath(o.script)
  if (!script.ok) {
    return Promise.resolve({ ok: false, reason: script.reason, model: '', results: [] })
  }

  return new Promise(resolve => {
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      resolve(value)
    }

    let child
    try {
      // Argument list, no shell: the interpreter receives the script path as
      // a plain argument, so no value can be parsed as shell syntax.
      child = spawn(python, ['-I', o.script], {
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: childEnv(o),
      })
    } catch (error) {
      finish({ ok: false, reason: 'spawn failed: ' + error.message, model: '', results: [] })
      return
    }

    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
      finish({ ok: false, reason: 'timeout after ' + o.timeoutMs + 'ms', model: '', results: [] })
    }, o.timeoutMs)

    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', error => {
      clearTimeout(timer)
      finish({ ok: false, reason: 'process error: ' + error.message, model: '', results: [] })
    })
    child.on('close', code => {
      clearTimeout(timer)
      let parsed = null
      try {
        parsed = JSON.parse(out)
      } catch {
        const tail = (err || out).trim().split('\n').slice(-2).join(' | ')
        finish({ ok: false, reason: 'unparsable output (exit ' + code + '): ' + tail.slice(0, 200), model: '', results: [] })
        return
      }
      if (!parsed || parsed.ok !== true) {
        finish({ ok: false, reason: (parsed && parsed.error) || 'classifier failed', model: '', results: [] })
        return
      }
      const results = (parsed.results || []).map(r => ({
        id: r.id,
        choice: r.choice || '',
        confidence: Number(r.confidence) || 0,
        probability: Number(r.probability) || 0,
        accepted: (Number(r.confidence) || 0) >= o.acceptConfidence && !!r.choice,
        abstained: !!r.abstained,
        reason: r.reason || '',
      }))
      finish({
        ok: true,
        reason: 'ok',
        model: parsed.model || '',
        loadMs: Number(parsed.load_ms) || 0,
        results,
      })
    })

    try {
      child.stdin.write(JSON.stringify(list))
      child.stdin.end()
    } catch (error) {
      clearTimeout(timer)
      finish({ ok: false, reason: 'write failed: ' + error.message, model: '', results: [] })
    }
  })
}

/**
 * Pull the residual (soft) relations out of a graph and turn them into the
 * text the classifier sees.
 *
 * Only edges the scanner could not prove are offered: a hard edge is a fact
 * and needs no second opinion.
 *
 * The text carries the two node names and what kind of thing each one is.
 * The scanner's own wording ("the hostname cannot be confirmed here") is not
 * included: it describes the scan, not the relation, and it tells a model
 * nothing.
 *
 * @param {object} graph
 * @returns {Array<{id:string,text:string,edge:object}>}
 */
export function residualRelations(graph) {
  const nodes = new Map((graph?.nodes || []).map(n => [n.id, n]))
  const out = []
  for (const edge of graph?.edges || []) {
    if (edge.hard) continue
    const from = nodes.get(edge.from)
    const to = nodes.get(edge.to)
    if (!from || !to) continue
    out.push({
      id: edge.key || `${edge.from}->${edge.to}`,
      text: [
        `${from.name || from.id} (${from.type})`,
        `${edge.type || 'related to'}`,
        `${to.name || to.id} (${to.type})`,
      ].join(' '),
      edge,
    })
  }
  return out
}

/**
 * Classify the residual relations of a graph.
 *
 * The verdict is deliberately conservative: a relation only gets an accepted
 * classification when the model was confident. Everything else is reported as
 * unresolved so a human or the agent can look at it, and nothing is written
 * into the graph as a fact.
 */
export async function classifyGraph(graph, options = {}) {
  const o = { ...DEFAULT_LAYA_CONFIG, ...options }
  const relations = residualRelations(graph)
  if (!relations.length) {
    return { ok: true, reason: 'no residual relations', model: '', total: 0, accepted: [], unresolved: [] }
  }
  const run = await classifyRelations(
    relations.map(r => ({ id: r.id, text: r.text, type: r.edge.type || '' })),
    o,
  )
  if (!run.ok) {
    return { ok: false, reason: run.reason, model: '', total: relations.length, accepted: [], unresolved: [] }
  }
  const byId = new Map(relations.map(r => [r.id, r]))
  const accepted = []
  const unresolved = []
  for (const r of run.results) {
    const relation = byId.get(r.id)
    if (!relation) continue
    const row = {
      id: r.id,
      from: relation.edge.from,
      to: relation.edge.to,
      type: relation.edge.type || 'related_to',
      evidence: relation.edge.evidence || '',
      guess: r.choice || '',
      confidence: r.confidence,
      probability: r.probability,
      guessBy: 'laya:multilingual',
    }
    if (r.accepted) accepted.push(row)
    else unresolved.push(row)
  }
  return {
    ok: true,
    reason: 'ok',
    model: run.model,
    loadMs: run.loadMs,
    total: relations.length,
    accepted,
    unresolved,
  }
}
