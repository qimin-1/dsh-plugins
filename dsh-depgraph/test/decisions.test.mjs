import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  parseDecisions, matchPrecedent, conventions, nodesWithDecisions,
  isIrreversible, situationKey, DecisionStore,
} from '../lib/decisions.js'

const rows = (...specs) => specs.map(([node, situation, choice], i) => ({ at: 1000 + i, node, situation, choice }))

test('parseDecisions skips torn or non-object lines instead of failing', () => {
  const text = [
    '{"at":1,"node":"cert:a","situation":"cert-expiring","choice":"renew"}',
    'not json at all',
    '',
    '{"at":2,"node":"","situation":"x","choice":"y"}',
    '{"at":3,"node":"svc:b","situation":"rebind","choice":"move"}',
  ].join('\n')
  const parsed = parseDecisions(text)
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].node, 'cert:a')
  assert.equal(parsed[1].node, 'svc:b')
})

test('matchPrecedent tracks the trailing run of identical choices', () => {
  const data = rows(
    ['cert:a', 'cert-expiring', 'renew'],
    ['cert:a', 'cert-expiring', 'renew'],
    ['cert:a', 'cert-expiring', 'delete'],
    ['cert:a', 'cert-expiring', 'renew'],
    ['cert:a', 'cert-expiring', 'renew'],
  )
  const p = matchPrecedent(data, 'cert:a', 'cert-expiring')
  assert.equal(p.choice, 'renew')
  assert.equal(p.run, 2, 'only the trailing streak counts')
  assert.equal(p.irreversible, false)
})

test('situation matching is exact: a different situation or node never matches', () => {
  const data = rows(['cert:a', 'cert-expiring', 'renew'])
  assert.equal(matchPrecedent(data, 'cert:a', 'rebind-upstream'), null)
  assert.equal(matchPrecedent(data, 'cert:b', 'cert-expiring'), null)
})

test('three identical answers form a convention', () => {
  const data = rows(
    ['svc:relay', 'rebind-upstream', 'move-to-y'],
    ['svc:relay', 'rebind-upstream', 'move-to-y'],
    ['svc:relay', 'rebind-upstream', 'move-to-y'],
  )
  const list = conventions(data, 3)
  assert.equal(list.length, 1)
  assert.equal(list[0].choice, 'move-to-y')
  assert.equal(list[0].run, 3)
})

test('delete/rebuild situations never become conventions, however often answered', () => {
  const data = rows(
    ['svc:relay', '删除上游', 'delete-it'],
    ['svc:relay', '删除上游', 'delete-it'],
    ['svc:relay', '删除上游', 'delete-it'],
    ['svc:relay', '删除上游', 'delete-it'],
  )
  assert.equal(isIrreversible('删除上游'), true)
  assert.equal(conventions(data, 3).length, 0)
  assert.equal(matchPrecedent(data, 'svc:relay', '删除上游').irreversible, true)
})

test('a single different answer resets the run and kills the convention', () => {
  const data = rows(
    ['svc:relay', 'rebind-upstream', 'move-to-y'],
    ['svc:relay', 'rebind-upstream', 'move-to-y'],
    ['svc:relay', 'rebind-upstream', 'move-to-y'],
    ['svc:relay', 'rebind-upstream', 'keep'],
  )
  assert.equal(conventions(data, 3).length, 0)
  assert.equal(matchPrecedent(data, 'svc:relay', 'rebind-upstream').run, 1)
})

test('nodesWithDecisions dedupes node ids', () => {
  const data = rows(
    ['cert:a', 's1', 'x'],
    ['cert:a', 's2', 'y'],
    ['svc:b', 's1', 'z'],
  )
  assert.deepEqual(nodesWithDecisions(data).sort(), ['cert:a', 'svc:b'])
})

test('DecisionStore appends, reports promotion, and builds the convention map', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depgraph-decisions-'))
  try {
    const store = new DecisionStore({ dataDir: dir, runNeeded: 3 })
    const a = store.record({ node: 'cert:a', situation: 'cert-expiring', choice: 'renew' })
    assert.equal(a.promoted, false)
    store.record({ node: 'cert:a', situation: 'cert-expiring', choice: 'renew' })
    const c = store.record({ node: 'cert:a', situation: 'cert-expiring', choice: 'renew' })
    assert.equal(c.promoted, true)
    assert.equal(c.precedent.run, 3)
    const map = store.conventionMap()
    assert.equal(map[situationKey('cert:a', 'cert-expiring')], 'renew')
    const summary = store.summary()
    assert.equal(summary.total, 3)
    assert.equal(summary.conventions.length, 1)
    assert.deepEqual(summary.nodes, ['cert:a'])
    assert.throws(() => store.record({ node: 'x', situation: '', choice: 'y' }), /node \+ situation \+ choice/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
