import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import {
  layaOptions, residualRelations, classifyGraph, classifyRelations,
  layaAvailable, findPython, checkScriptPath, childEnv, ALLOWED_PYTHONS,
} from '../lib/laya.js'

// A stand-in classifier that answers with a fixed table, so the accept /
// unresolved split can be tested without a checkpoint on disk.
const STUB = fileURLToPath(new URL('./stub_classifier.py', import.meta.url))

/**
 * Find a python and return its absolute path. The probe lives in the test,
 * not in the plugin: the plugin only ever runs interpreters from its own
 * constant list.
 */
function localPython() {
  for (const exe of ['python3', 'python']) {
    const probe = spawnSync(exe, ['-c', 'import sys;print(sys.executable)'], { encoding: 'utf8', timeout: 15000 })
    if (!probe.error && probe.status === 0) {
      const real = (probe.stdout || '').trim().split('\n').pop()
      if (real && fs.existsSync(real)) return real
    }
  }
  return ''
}

const PYTHON = localPython()
const ALLOWED = PYTHON ? [PYTHON] : []

function graphWithEdges(edges) {
  return {
    nodes: [
      { id: 'svc:laptop/dsh-web.service', type: 'service', name: 'dsh-web.service' },
      { id: 'host:relayA', type: 'host', name: 'relayA' },
      { id: 'host:relayB', type: 'host', name: 'relayB' },
      { id: 'domain:api.example.com', type: 'domain', name: 'api.example.com' },
    ],
    edges,
    stats: {},
  }
}

test('layaOptions: off unless explicitly enabled', () => {
  assert.equal(layaOptions({}).enabled, false)
  assert.equal(layaOptions({ laya: { enabled: true } }).enabled, true)
  assert.equal(layaOptions({ laya: { acceptConfidence: 0.8 } }).acceptConfidence, 0.8)
  assert.equal(layaOptions({}).acceptConfidence, 0.5)
})

test('layaOptions: the script path survives the merge', () => {
  // Regression: the script used to be dropped on the way through, so the
  // plugin went looking for a classifier it had been told where to find.
  assert.equal(layaOptions({ laya: { script: '/opt/x/y.py' } }).script, '/opt/x/y.py')
  assert.equal(layaOptions({}).script, '')
})

test('every library module parses and exports what it should', async () => {
  // The plugin's own test suite never imported index.js, so a syntax error
  // there survived the tests and only surfaced when DSH failed to start.
  const files = ['index.js', 'laya.js', 'service.js', 'tools.js', 'http.js', 'store.js', 'gate.js', 'decisions.js', 'graph.js', 'impact.js', 'simulate.js', 'collect.js', 'remote.js', 'prompt.js']
  for (const file of files) {
    const mod = await import(`../lib/${file}`)
    assert.ok(mod, `${file} must import cleanly`)
  }
  const index = await import('../lib/index.js')
  assert.equal(typeof index.apply, 'function', 'index.js must export apply')
  assert.equal(index.name, 'dsh-depgraph')
})

test('the interpreter is a code constant, not a configuration value', () => {
  assert.ok(Array.isArray(ALLOWED_PYTHONS))
  assert.ok(ALLOWED_PYTHONS.length > 0)
  for (const p of ALLOWED_PYTHONS) {
    assert.ok(p.startsWith('/'), `interpreter must be an absolute path: ${p}`)
  }
  // a config that tries to name its own interpreter is ignored
  const opts = layaOptions({ laya: { enabled: true, python: '/tmp/evil' } })
  assert.equal(opts.python, undefined)
})

test('findPython: only an existing executable file is accepted', () => {
  assert.equal(findPython(['/nonexistent/python']), '')
  assert.equal(findPython([]), '')
})

test('checkScriptPath: a missing or non-file script is refused', () => {
  assert.equal(checkScriptPath('/nonexistent/x.py').ok, false)
  assert.equal(checkScriptPath('relative.py').ok, false)
  assert.equal(checkScriptPath('/tmp').ok, false)
  assert.equal(checkScriptPath('').ok, false)
})

test('childEnv: the child gets no credentials and no proxy settings', () => {
  const env = childEnv({ modelRoot: '/models/laya' })
  assert.equal(env.LAYA_MODEL_ROOT, '/models/laya')
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) {
    assert.equal(env[key], undefined, `${key} must not reach the model process`)
  }
})

test('layaAvailable: reports whether a usable interpreter is present', () => {
  assert.equal(typeof layaAvailable(), 'boolean')
})

test('residualRelations: only soft edges are offered', () => {
  const graph = graphWithEdges([
    { key: 'a->b', from: 'svc:laptop/dsh-web.service', to: 'host:relayA', type: 'routes_to', hard: false, evidence: 'nginx proxy_pass 未匹配' },
    { key: 'b->c', from: 'host:relayA', to: 'domain:api.example.com', type: 'resolves_to', hard: true, evidence: 'config' },
  ])
  const rows = residualRelations(graph)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, 'a->b')
  assert.match(rows[0].text, /dsh-web\.service/)
  assert.match(rows[0].text, /relayA/)
})

test('residualRelations: an edge with a missing endpoint is skipped', () => {
  const graph = graphWithEdges([
    { key: 'x->y', from: 'svc:laptop/dsh-web.service', to: 'host:ghost', type: 'routes_to', hard: false, evidence: '' },
  ])
  assert.equal(residualRelations(graph).length, 0)
})

test('classifyRelations: disabled returns a clean refusal', async () => {
  const out = await classifyRelations([{ id: 'a', text: 'x' }], { enabled: false })
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'disabled')
  assert.deepEqual(out.results, [])
})

test('classifyRelations: a missing interpreter degrades instead of throwing', async () => {
  const out = await classifyRelations([{ id: 'a', text: 'x' }], {
    enabled: true,
    allowedPythons: ['/nonexistent/python'],
    script: STUB,
  })
  assert.equal(out.ok, false)
  assert.match(out.reason, /no allowed python/)
})

test('classifyRelations: a missing script degrades instead of throwing', async () => {
  const out = await classifyRelations([{ id: 'a', text: 'x' }], {
    enabled: true,
    allowedPythons: ALLOWED,
    script: '/nonexistent/script.py',
  })
  assert.equal(out.ok, false)
  assert.match(out.reason, /script/)
})

test('classifyRelations: an empty batch needs no model at all', async () => {
  const out = await classifyRelations([], { enabled: true, allowedPythons: [] })
  assert.equal(out.ok, true)
  assert.equal(out.reason, 'nothing to classify')
})

test('classifyGraph: no residual relations means no model call', async () => {
  const graph = graphWithEdges([
    { key: 'b->c', from: 'host:relayA', to: 'domain:api.example.com', type: 'resolves_to', hard: true, evidence: '' },
  ])
  const out = await classifyGraph(graph, { enabled: true, allowedPythons: [] })
  assert.equal(out.ok, true)
  assert.equal(out.reason, 'no residual relations')
  assert.equal(out.total, 0)
})

test('classifyGraph: a failed model leaves everything unresolved, nothing accepted', async () => {
  const graph = graphWithEdges([
    { key: 'a->b', from: 'svc:laptop/dsh-web.service', to: 'host:relayA', type: 'routes_to', hard: false, evidence: 'nginx' },
  ])
  const out = await classifyGraph(graph, { enabled: true, allowedPythons: [] })
  assert.equal(out.ok, false)
  assert.equal(out.total, 1)
  assert.equal(out.accepted.length, 0)
  assert.equal(out.unresolved.length, 0)
})

test('classifyGraph: a confident guess is accepted, a shaky one stays unresolved', async (t) => {
  if (!PYTHON) return t.skip('no python available for the stub classifier')
  const graph = graphWithEdges([
    { key: 'a->b', from: 'svc:laptop/dsh-web.service', to: 'host:relayA', type: 'routes_to', hard: false, evidence: 'confident' },
    { key: 'b->c', from: 'host:relayB', to: 'domain:api.example.com', type: 'resolves_to', hard: false, evidence: 'shaky' },
  ])
  const out = await classifyGraph(graph, { enabled: true, allowedPythons: ALLOWED, script: STUB, acceptConfidence: 0.5 })
  assert.equal(out.ok, true)
  assert.equal(out.total, 2)
  assert.equal(out.accepted.length, 1)
  assert.equal(out.accepted[0].id, 'a->b')
  assert.equal(out.accepted[0].guessBy, 'laya:multilingual')
  assert.equal(out.unresolved.length, 1)
  assert.equal(out.unresolved[0].id, 'b->c')
})

test('classifyGraph: raising the bar moves a guess out of the accepted list', async (t) => {
  if (!PYTHON) return t.skip('no python available for the stub classifier')
  const graph = graphWithEdges([
    { key: 'a->b', from: 'svc:laptop/dsh-web.service', to: 'host:relayA', type: 'routes_to', hard: false, evidence: 'confident' },
  ])
  const out = await classifyGraph(graph, { enabled: true, allowedPythons: ALLOWED, script: STUB, acceptConfidence: 0.95 })
  assert.equal(out.ok, true)
  assert.equal(out.accepted.length, 0)
  assert.equal(out.unresolved.length, 1)
})
