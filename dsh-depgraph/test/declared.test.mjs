import test from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeDeclared } from '../lib/http.js'

/**
 * The declared layer is the one place a human types free text straight into the
 * graph, so it is also the one place a key can be pasted by accident. The UI
 * promises "服务端会拒绝" — these tests are that promise.
 */

test('a value that looks like a key is refused, not stored', () => {
  assert.throws(
    () => sanitizeDeclared({ entities: [{ id: 'relay:relayB', name: 'sk-test-placeholder' }] }),
    /看起来是密钥/,
  )
  assert.throws(
    () => sanitizeDeclared({ entities: [{ id: 'relay:relayB', name: 'A'.repeat(40) }] }),
    /看起来是密钥/,
  )
  assert.throws(
    () => sanitizeDeclared({ edges: [{ from: 'a', to: 'b', note: 'ghp_test_placeholder' }] }),
    /看起来是密钥/,
  )
})

test('an ordinary name, id or note passes through untouched', () => {
  const out = sanitizeDeclared({
    entities: [{ id: 'relay:relayA', type: 'relay', name: 'relayA 中转', host: 'host:laptopA', note: '全部隧道的出口' }],
    edges: [{ from: 'tunnel:laptopA/frpc#dsh', to: 'relay:relayA', type: 'tunnels_via', note: 'frp 服务端' }],
  })
  assert.deepEqual(out.entities[0], {
    id: 'relay:relayA', type: 'relay', name: 'relayA 中转', host: 'host:laptopA', note: '全部隧道的出口',
  })
  assert.equal(out.edges[0].type, 'tunnels_via')
  assert.equal(out.edges[0].note, 'frp 服务端')
})

test('a url is not mistaken for a key', () => {
  const out = sanitizeDeclared({ entities: [{ id: 'note:ds', name: 'https://ds.example.com/some/long/path/v1' }] })
  assert.equal(out.entities.length, 1)
})

test('rows with neither id nor name are dropped, and a missing id is derived from the name', () => {
  const out = sanitizeDeclared({
    entities: [
      { id: '', name: '' },
      { type: 'relay', name: '没有写 id 的中转' },
    ],
  })
  assert.equal(out.entities.length, 1)
  assert.equal(out.entities[0].id, 'relay:没有写 id 的中转')
  assert.equal(out.entities[0].name, '没有写 id 的中转')
})

test('an unknown type falls back to note instead of entering the graph', () => {
  const out = sanitizeDeclared({ entities: [{ id: 'x:1', type: 'spaceship', name: 'x' }] })
  assert.equal(out.entities[0].type, 'note')
})

test('an edge needs both ends; one missing end is dropped quietly', () => {
  const out = sanitizeDeclared({
    edges: [
      { from: 'a:1', to: '' },
      { from: '', to: 'b:2' },
      { from: 'a:1', to: 'b:2' },
    ],
  })
  assert.equal(out.edges.length, 1)
  assert.equal(out.edges[0].type, 'depends_on', 'the default relation is spelled out, not left undefined')
})

test('long text is cut rather than rejected, so a paste cannot bloat the state file', () => {
  // prose, not an unbroken run: a 160+ character blob of key characters is
  // refused as a key on purpose (see the first test)
  const out = sanitizeDeclared({ entities: [{ id: 'note:long', name: '这条隧道是给客服用的，别删。'.repeat(20) }] })
  assert.equal(out.entities[0].name.length, 160)
})

test('the declared layer is capped so one save cannot flood the graph', () => {
  const entities = Array.from({ length: 520 }, (_, i) => ({ id: `note:n${i}`, name: `n${i}` }))
  const edges = Array.from({ length: 1100 }, (_, i) => ({ from: 'a:1', to: `note:n${i}` }))
  const out = sanitizeDeclared({ entities, edges })
  assert.equal(out.entities.length, 500)
  assert.equal(out.edges.length, 1000)
})

test('a body that is not an object yields an empty layer instead of throwing', () => {
  assert.deepEqual(sanitizeDeclared(undefined), { entities: [], edges: [], note: '' })
  assert.deepEqual(sanitizeDeclared({ entities: 'nope', edges: null }), { entities: [], edges: [], note: '' })
})
