/**
 * The consolidator's model choice is a file the panel writes and the service
 * reads minutes later. These tests pin the two properties that make that safe:
 * a choice is either complete or absent (never half a route), and a damaged file
 * is reported instead of being silently treated as "nothing chosen".
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readSettings, writeSettings, settingsFile, cleanId, MAX_FIELD } from '../lib/settings.js'

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-settings-'))

test('nothing chosen yet reads as empty, not as an error', () => {
  const dir = tmpdir()
  assert.deepEqual(readSettings(dir), { provider: '', model: '' })
})

test('a choice round-trips through the file', () => {
  const dir = tmpdir()
  const saved = writeSettings(dir, { provider: 'x', model: 'deepseek-v4.1-flash-1017' })
  assert.equal(saved.ok, true)
  assert.deepEqual(readSettings(dir), { provider: 'x', model: 'deepseek-v4.1-flash-1017' })
  const raw = JSON.parse(fs.readFileSync(settingsFile(dir), 'utf8'))
  assert.equal(raw.provider, 'x')
  assert.equal(typeof raw.updatedAt, 'number')
})

test('the write leaves no temporary file behind', () => {
  const dir = tmpdir()
  writeSettings(dir, { provider: 'p', model: 'm' })
  const leftovers = fs.readdirSync(dir).filter((name) => name.includes('.tmp-'))
  assert.deepEqual(leftovers, [])
})

test('half a route is refused, because it can never be called', () => {
  const dir = tmpdir()
  const onlyProvider = writeSettings(dir, { provider: 'p', model: '' })
  assert.equal(onlyProvider.ok, false)
  assert.match(onlyProvider.error, /together/)
  const onlyModel = writeSettings(dir, { provider: '', model: 'm' })
  assert.equal(onlyModel.ok, false)
  assert.deepEqual(readSettings(dir), { provider: '', model: '' }, 'a refused write changes nothing')
})

test('clearing both fields is a real choice and clears the file', () => {
  const dir = tmpdir()
  writeSettings(dir, { provider: 'p', model: 'm' })
  const cleared = writeSettings(dir, { provider: '', model: '' })
  assert.equal(cleared.ok, true)
  assert.deepEqual(readSettings(dir), { provider: '', model: '' })
})

test('identifiers with whitespace are rejected rather than trimmed into something else', () => {
  const dir = tmpdir()
  assert.equal(cleanId('a b'), null)
  assert.equal(cleanId('a\nb'), null)
  assert.equal(cleanId('   '), '')
  assert.equal(cleanId('x'.repeat(MAX_FIELD + 1)), null)
  const r = writeSettings(dir, { provider: 'a b', model: 'm' })
  assert.equal(r.ok, false)
})

test('a damaged file is reported, not silently treated as empty', () => {
  const dir = tmpdir()
  fs.writeFileSync(settingsFile(dir), '{not json')
  const read = readSettings(dir)
  assert.equal(read.provider, '')
  assert.match(read.error, /JSON/)
  assert.equal(writeSettings(dir, { provider: 'p', model: 'm' }).ok, true, 'a valid write repairs it')
  assert.deepEqual(readSettings(dir), { provider: 'p', model: 'm' })
})