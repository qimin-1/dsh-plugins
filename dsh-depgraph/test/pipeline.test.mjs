import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DepgraphStore } from '../lib/store.js'
import { DepgraphService } from '../lib/service.js'
import { createDepgraphTool } from '../lib/tools.js'
import { buildStatusBlock } from '../lib/prompt.js'

/**
 * End-to-end smoke test. It runs a real (read-only) scan of whatever machine the
 * suite is on and pushes the result through store → graph → tool → prompt. The
 * only assertions are structural: this must never throw, must always persist a
 * graph, and must never write a secret into the data files.
 */
test('scan → persist → tool → prompt, without leaking secrets', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-'))
  try {
    const store = new DepgraphStore({ dataDir: dir })
    const service = new DepgraphService(store, { probeRemotes: false })
    const result = await service.scan()

    assert.equal(result.ok, true, result.error)
    assert.ok(result.graph.nodes.length >= 1, 'at least the host node')
    assert.ok(result.graph.stats.nodes > 0)
    assert.ok(fs.existsSync(path.join(dir, 'graph.json')))
    assert.ok(fs.existsSync(path.join(dir, 'state.json')))
    assert.ok(store.meta().lastScanAt > 0)
    assert.ok(store.meta().scanCount >= 1)

    // the persisted graph must be JSON-clean and secret-free
    const onDisk = fs.readFileSync(path.join(dir, 'graph.json'), 'utf8')
    assert.doesNotThrow(() => JSON.parse(onDisk))
    assert.ok(!/BEGIN [A-Z ]*PRIVATE KEY/.test(onDisk), 'no private key material')
    assert.ok(!/\bsk-[A-Za-z0-9_-]{20,}/.test(onDisk), 'no api tokens')

    const tool = createDepgraphTool(service, {})
    const hostId = result.graph.hostId
    const query = await tool.execute({ action: 'query', type: 'host' })
    assert.equal(query.success, true)
    assert.ok(query.nodes.length >= 1)

    const impactOut = await tool.execute({ action: 'impact', id: hostId })
    assert.equal(impactOut.success, true)
    assert.ok(['red', 'yellow', 'green', 'none'].includes(impactOut.risk))
    assert.ok(Array.isArray(impactOut.hard_effects))
    assert.ok(Array.isArray(impactOut.guessed_effects))
    assert.ok(impactOut.rendered.includes('风险'))

    const diffOut = await tool.execute({ action: 'diff' })
    assert.equal(diffOut.success, true)

    const rescan = await tool.execute({ action: 'scan' })
    assert.equal(rescan.success, true)
    assert.equal(store.meta().scanCount, 2)

    const block = buildStatusBlock(store, { maxWarnings: 4, maxIsolated: 4 })
    assert.ok(block.includes('Dependency sandbox'))
    assert.ok(block.includes('hard'))
    assert.ok(block.includes('depgraph'))
    assert.ok(block.length < 3000, 'the injected block must stay small')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the prompt block tells the agent to scan when the graph is missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-empty-'))
  try {
    const store = new DepgraphStore({ dataDir: dir })
    const block = buildStatusBlock(store, {})
    assert.ok(block.includes('not built yet'))
    assert.ok(block.includes('depgraph'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the host summary counts the fleet, and only the fleet', () => {
  // The host list keeps every machine ever written down. The ones that neither
  // answer nor are declared are not part of the fleet: they get no node, so they
  // must not turn up as a count of down machines either.
  const graph = {
    nodes: [],
    edges: [],
    stats: {
      nodes: 6,
      edges: 0,
      hard: 0,
      guessed: 0,
      byType: { host: 6 },
      hosts: 6,
      remoteScanned: 4,
      online: ['vmB', 'relayA', 'relayB', 'phone'],
      offline: [],
      intermittentOffline: ['desktop'],
      warnings: [],
      isolated: [],
    },
  }
  const store = { graph: () => graph, meta: () => ({ lastScanAt: Date.now() }) }
  const block = buildStatusBlock(store, {})
  assert.match(block, /Hosts: 6/)
  assert.doesNotMatch(block, /连不上/, 'no leftover from the host list is reported as an outage')
  assert.match(block, /会关机 1（desktop）/, 'a scheduled-off machine gets its own line, not the fault list')
})

test('the host summary still reports a machine that is in the graph and down', () => {
  const graph = {
    nodes: [],
    edges: [],
    stats: {
      nodes: 6, edges: 11, hard: 9, guessed: 2, byType: { host: 6 }, hosts: 6, remoteScanned: 3,
      online: ['relayA', 'vmB', 'phone', 'relayOld'],
      offline: ['relayB'],
      intermittentOffline: [],
      warnings: [],
      isolated: [],
    },
  }
  const store = { graph: () => graph, meta: () => ({ lastScanAt: Date.now() }) }
  const block = buildStatusBlock(store, {})
  assert.match(block, /连不上 1（relayB）/)
  assert.match(block, /连上但没扫 1/, 'one machine answered but did not fit the budget')
})

