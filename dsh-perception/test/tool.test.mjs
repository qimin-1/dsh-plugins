import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PerceptionStore } from '../lib/store.js'
import { createPerceptionTool } from '../lib/tools.js'

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-perception-tool-'))
  const store = new PerceptionStore({ dataDir: dir })
  const tool = createPerceptionTool(store, {})
  return { store, tool }
}

test('tool exposes seven actions and tree/read/add/update', async () => {
  const { tool } = setup()
  assert.deepEqual(tool.parameters.properties.action.enum, ['tree', 'read', 'add', 'update', 'delete', 'archive', 'restore'])
  const tree = await tool.execute({ action: 'tree' })
  assert.equal(tree.success, true)
  assert.match(tree.tree, /_framework/)

  const add = await tool.execute({ action: 'add', parent: 0, title: 'apps', content: '' })
  assert.equal(add.success, true)
  assert.ok(add.filing_standard && add.filing_standard.includes('Universal Framework'))

  const child = await tool.execute({ action: 'add', parent: add.id, title: 'WX', content: '- type: object' })
  assert.equal(child.success, true)

  const read = await tool.execute({ action: 'read', id: child.id })
  assert.equal(read.success, true)
  assert.equal(read.type, 'object')

  const upd = await tool.execute({ action: 'update', id: child.id, content: '- type: state\n- current: 1' })
  assert.equal(upd.success, true)
  assert.equal((await tool.execute({ action: 'read', id: child.id })).type, 'state')
})

test('tool delete archives and restore returns nodes', async () => {
  const { tool } = setup()
  const add = await tool.execute({ action: 'add', parent: 0, title: 'persons', content: '' })
  await tool.execute({ action: 'add', parent: add.id, title: 'Morgan', content: '' })
  const del = await tool.execute({ action: 'delete', id: add.id })
  assert.equal(del.deleted_nodes, 2)
  const list = await tool.execute({ action: 'archive' })
  assert.equal(list.total, 1)
  const restore = await tool.execute({ action: 'restore', archive_id: del.archive_id })
  assert.equal(restore.restored_nodes, 2)
})

test('tool rejects framework edits', async () => {
  const { tool, store } = setup()
  const fid = store.frameworkId()
  const upd = await tool.execute({ action: 'update', id: fid, title: 'x' })
  assert.equal(upd.success, false)
  const del = await tool.execute({ action: 'delete', id: fid })
  assert.equal(del.success, false)
})

test('top-level add names the neutral domain hints and attaches the v3 standard', async () => {
  const { tool } = setup()
  const add = await tool.execute({ action: 'add', parent: 0, title: 'hosts', content: '' })
  assert.equal(add.success, true)
  assert.match(add.filing_standard_note, /hosts \/ services \/ projects/)
  assert.match(add.filing_standard_note, /scaffolding, not a closed set/)
  assert.match(add.filing_standard, /v3\.0/)
  assert.match(tool.description, /Never write a password, token or private key/)
  assert.match(tool.description, /never create a node just because an example shows one/)
})
