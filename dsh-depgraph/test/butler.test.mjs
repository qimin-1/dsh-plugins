import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readButler } from '../lib/butler.js'

function tempDb(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'butler-'))
  const file = join(dir, 'orchestrator.sqlite')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE ticket (id TEXT PRIMARY KEY, value TEXT); CREATE TABLE decision (id TEXT PRIMARY KEY, thread TEXT, value TEXT);')
  const ins = db.prepare('INSERT INTO ticket (id, value) VALUES (?, ?)')
  for (const [id, value] of rows.tickets || []) ins.run(id, JSON.stringify(value))
  const insD = db.prepare('INSERT INTO decision (id, thread, value) VALUES (?, ?, ?)')
  for (const [id, thread, value] of rows.decisions || []) insD.run(id, thread, JSON.stringify(value))
  db.close()
  return { dir, file }
}

test('readButler returns tickets (open first) and decisions from the orchestrator store', () => {
  const { dir, file } = tempDb({
    tickets: [
      ['t-ended', { title: 'ended one', state: 'ended', stage: 'idle', summary: 'done', updatedAt: '2026-11-23T10:00:00Z' }],
      ['t-open', { title: 'open one', state: 'open', stage: 'working', summary: 'diagnosing', updatedAt: '2026-11-23T09:00:00Z' }],
    ],
    decisions: [['d1', 'depgraph:cert:x', { kind: 'accept', at: '2026-11-23T09:00:00Z', ticketId: 't-open' }]],
  })
  const out = readButler(file)
  assert.equal(out.available, true)
  assert.equal(out.counts.tickets, 2)
  assert.equal(out.counts.open, 1)
  assert.equal(out.tickets[0].id, 't-open', 'open tickets sort first')
  assert.equal(out.tickets[0].summary, 'diagnosing')
  assert.equal(out.decisions[0].kind, 'accept')
  rmSync(dir, { recursive: true, force: true })
})

test('readButler degrades gracefully when the butler store is missing', () => {
  const out = readButler(join(tmpdir(), 'butler-definitely-missing-' + Date.now() + '.sqlite'))
  assert.equal(out.available, false)
  assert.equal(out.reason, 'butler-not-installed')
  assert.deepEqual(out.tickets, [])
})

test('readButler skips malformed rows without throwing', () => {
  const { dir, file } = tempDb({ tickets: [['bad', { title: 'ok', state: 'open' }]] })
  const db = new DatabaseSync(file)
  db.prepare('INSERT INTO ticket (id, value) VALUES (?, ?)').run('torn', '{not json')
  db.close()
  const out = readButler(file)
  assert.equal(out.available, true)
  assert.equal(out.tickets.length, 1)
  rmSync(dir, { recursive: true, force: true })
})