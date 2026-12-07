/**
 * Contract tests for the star chart's pure half.
 *
 * The constellation view is the panel's new landing surface, borrowed from the
 * dependency sandbox's 3D graph. Its rendering is a canvas loop that cannot be
 * asserted in node — but the decisions underneath it can: which memories link to
 * which entities (the mention rule), where the cloud sits (a deterministic,
 * finite, centred layout), and how a world point becomes a pixel (the camera math
 * the render loop and the hit-test must agree on). Those are exposed as
 * `exports.__graph` and tested here, the same way the palette is tested rather
 * than eyeballed.
 *
 * The cosmic palette is checked too, against a different bar from the DOM chips:
 * a node is a graphical object on near-black, so WCAG 1.4.11 asks for 3:1, not the
 * 4.5:1 small text needs. The canvas is dark on both host themes by design.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const pluginDir = path.resolve(here, '..')
const clientFile = path.join(pluginDir, 'lib', 'client.js')

let loadCount = 0
async function loadGraph() {
  let captured = null
  globalThis.window = { __ModuleLoader__: { load(spec) { captured = spec } } }
  loadCount += 1
  await import(`${pathToFileURL(clientFile).href}?g=${loadCount}`)
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [undefined, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (v) => ({ current: v }),
  }
  const exports = captured.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected require(${JSON.stringify(name)})`)
  })
  assert.ok(exports.__graph, 'the graph math must be exposed for tests')
  return exports.__graph
}

/* ------------------------------ WCAG helpers ------------------------------ */

function luminance(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  assert.ok(m, `not a 6-digit hex colour: ${hex}`)
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
/** A graphical object on the canvas needs 3:1 (WCAG 1.4.11), not 4.5:1. */
const AA_GRAPHIC = 3

/* -------------------------------- fixtures -------------------------------- */

const entries = [
  { id: 1, store: 'memory', dim: '环境', content: '用户的笔记本是 laptopA，跑 Ubuntu 26.04。', score: 2, recalls: 3, pinned: false, archived: false },
  { id: 2, store: 'work', dim: '事', content: '在 relayA 上部署了 frps，端口 48656。', score: 1, recalls: 0, pinned: false, archived: false },
  { id: 3, store: 'self', dim: '身份', content: '我是用户的长期记忆助手。', score: 0.5, recalls: 0, pinned: true, archived: false },
  { id: 4, store: 'memory', dim: '笔记', content: '一条归档的旧笔记，提到 laptopA。', score: 0, recalls: 0, pinned: false, archived: true },
]
const entities = [
  { id: 10, name: 'laptopA', type: '地点', useCount: 5, attributes: { os: 'Ubuntu 26.04' } },
  { id: 11, name: 'relayA', type: '项目', useCount: 2, attributes: { port: 48656 } },
  { id: 12, name: 'frps', type: '技术', useCount: 1, attributes: {} },
  { id: 13, name: 'X', type: '结论', useCount: 0, attributes: {} }, // too short to link
]

/* ------------------------------ buildMemoryGraph -------------------------- */

test('an empty corpus builds an empty graph, not a throw', async () => {
  const g = await loadGraph()
  assert.deepEqual(g.buildMemoryGraph([], []), { nodes: [], edges: [] })
  assert.deepEqual(g.buildMemoryGraph(null, undefined), { nodes: [], edges: [] })
})

test('every memory and entity becomes a node with its kind, cluster and colour', async () => {
  const g = await loadGraph()
  const { nodes } = g.buildMemoryGraph(entries, entities)
  assert.equal(nodes.length, entries.length + entities.length)
  const m1 = nodes.find((n) => n.id === 'm1')
  assert.equal(m1.kind, 'memory')
  assert.equal(m1.cluster, 'memory')
  assert.equal(m1.color, g.GRAPH.store.memory)
  assert.equal(m1.ref, entries[0])
  const e10 = nodes.find((n) => n.id === 'e10')
  assert.equal(e10.kind, 'entity')
  assert.equal(e10.cluster, 'entity:地点')
  assert.equal(e10.color, g.GRAPH.entity.地点)
  // pinned / archived ride along so the renderer can gold-ring / dim them.
  assert.equal(nodes.find((n) => n.id === 'm3').pinned, true)
  assert.equal(nodes.find((n) => n.id === 'm4').archived, true)
})

test('a memory links to each entity it mentions by name, and degrees count both ends', async () => {
  const g = await loadGraph()
  const { nodes, edges } = g.buildMemoryGraph(entries, entities)
  // entry 1 mentions laptopA; entry 2 mentions relayA and frps; entry 4 mentions laptopA.
  const keys = edges.map((e) => e.key).sort()
  assert.deepEqual(keys, ['m1->e10', 'm2->e11', 'm2->e12', 'm4->e10'].sort())
  const deg = (id) => nodes.find((n) => n.id === id).degree
  assert.equal(deg('m2'), 2) // relayA + frps
  assert.equal(deg('e10'), 2) // mentioned by m1 and m4
  assert.equal(deg('e12'), 1)
  assert.equal(deg('m3'), 0) // mentions nothing linkable
})

test('a name shorter than two characters never links, but its card still appears', async () => {
  const g = await loadGraph()
  const { nodes, edges } = g.buildMemoryGraph(
    [{ id: 1, store: 'memory', dim: '笔记', content: 'X X X' }],
    [{ id: 9, name: 'X', type: '结论' }],
  )
  assert.equal(nodes.length, 2)
  assert.deepEqual(edges, [], 'a one-character name would match half the corpus')
})

test('mention matching is case-insensitive and produces no duplicate edges', async () => {
  const g = await loadGraph()
  const { edges } = g.buildMemoryGraph(
    [{ id: 1, store: 'work', dim: '事', content: 'LAN105 laptopA Lan105' }],
    [{ id: 10, name: 'laptopA', type: '地点' }],
  )
  assert.equal(edges.length, 1, 'three mentions, one edge')
  assert.equal(edges[0].key, 'm1->e10')
})

test('nodes with no id are skipped rather than crashing the build', async () => {
  const g = await loadGraph()
  const { nodes } = g.buildMemoryGraph([null, { content: 'x' }, { id: 5, store: 'memory', dim: '笔记', content: 'ok' }], [undefined])
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].id, 'm5')
})

/* -------------------------------- layoutGraph ----------------------------- */

test('the layout is deterministic: the same sky every boot', async () => {
  const g = await loadGraph()
  const { nodes, edges } = g.buildMemoryGraph(entries, entities)
  const a = g.layoutGraph(nodes, edges, { iterations: 40 })
  const b = g.layoutGraph(nodes, edges, { iterations: 40 })
  for (const n of nodes) {
    assert.deepEqual(a.pos.get(n.id), b.pos.get(n.id), `position drifted for ${n.id}`)
  }
  assert.equal(a.cloudR, b.cloudR)
})

test('every position is finite and the cloud is centred on the origin', async () => {
  const g = await loadGraph()
  const { nodes, edges } = g.buildMemoryGraph(entries, entities)
  const { pos, cloudR } = g.layoutGraph(nodes, edges, { iterations: 60 })
  assert.ok(cloudR > 0)
  let cx = 0, cy = 0, cz = 0
  for (const n of nodes) {
    const p = pos.get(n.id)
    assert.ok(p, `no position for ${n.id}`)
    for (const v of [p.x, p.y, p.z]) assert.ok(Number.isFinite(v), `non-finite coordinate: ${v}`)
    cx += p.x; cy += p.y; cz += p.z
  }
  cx /= nodes.length; cy /= nodes.length; cz /= nodes.length
  assert.ok(Math.abs(cx) < 1 && Math.abs(cy) < 1 && Math.abs(cz) < 1, `cloud not centred: ${cx},${cy},${cz}`)
})

test('distinct clusters settle in distinct places, so the nebulae read apart', async () => {
  const g = await loadGraph()
  // three stores, several nodes each, no edges to fold them together.
  const ns = []
  for (const store of ['memory', 'work', 'self']) {
    for (let i = 0; i < 6; i++) ns.push({ id: `${store}${i}`, cluster: store, kind: 'memory' })
  }
  const { pos } = g.layoutGraph(ns, [], { iterations: 80 })
  const centre = (store) => {
    const ps = ns.filter((n) => n.cluster === store).map((n) => pos.get(n.id))
    return {
      x: ps.reduce((s, p) => s + p.x, 0) / ps.length,
      y: ps.reduce((s, p) => s + p.y, 0) / ps.length,
      z: ps.reduce((s, p) => s + p.z, 0) / ps.length,
    }
  }
  const c = { memory: centre('memory'), work: centre('work'), self: centre('self') }
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
  assert.ok(dist(c.memory, c.work) > 20, 'memory and work clusters overlap')
  assert.ok(dist(c.memory, c.self) > 20, 'memory and self clusters overlap')
  assert.ok(dist(c.work, c.self) > 20, 'work and self clusters overlap')
})

test('empty and single-node graphs lay out without throwing', async () => {
  const g = await loadGraph()
  const empty = g.layoutGraph([], [])
  assert.equal(empty.pos.size, 0)
  assert.ok(empty.cloudR > 0)
  const one = g.layoutGraph([{ id: 'a', cluster: 'memory' }], [])
  const p = one.pos.get('a')
  assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))
})

test('a large graph still produces finite positions (the real corpus shape)', async () => {
  const g = await loadGraph()
  const ns = []
  const es = []
  for (let i = 0; i < 200; i++) ns.push({ id: `m${i}`, cluster: ['memory', 'work', 'self'][i % 3], kind: 'memory' })
  for (let i = 0; i < 130; i++) ns.push({ id: `e${i}`, cluster: `entity:t${i % 7}`, kind: 'entity' })
  for (let i = 0; i < 200; i++) es.push({ from: `m${i}`, to: `e${i % 130}`, key: `m${i}->e${i % 130}` })
  const { pos } = g.layoutGraph(ns, es, { iterations: 30 })
  assert.equal(pos.size, ns.length)
  for (const p of pos.values()) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))
  }
})

/* -------------------------------- projectPoint ---------------------------- */

test('the origin projects to the screen centre at the camera distance', async () => {
  const g = await loadGraph()
  const cam = { yaw: 0, pitch: 0, zoom: 1, dist: 1000, w: 800, h: 600, offsetY: 0 }
  const q = g.projectPoint({ x: 0, y: 0, z: 0 }, cam)
  assert.ok(q)
  assert.equal(q.x, 400)
  assert.equal(q.y, 300)
  assert.equal(q.depth, 1000)
})

test('a point behind the camera is culled, not drawn inside-out', async () => {
  const g = await loadGraph()
  const cam = { yaw: 0, pitch: 0, zoom: 1, dist: 100, w: 800, h: 600, offsetY: 0 }
  // z = -200 puts zc = -100 < 40 → behind the near plane.
  assert.equal(g.projectPoint({ x: 0, y: 0, z: -200 }, cam), null)
})

test('nearer points project larger and sort in front of farther ones', async () => {
  const g = await loadGraph()
  const cam = { yaw: 0, pitch: 0, zoom: 1, dist: 1000, w: 800, h: 600, offsetY: 0 }
  const near = g.projectPoint({ x: 50, y: 0, z: -200 }, cam) // zc 800
  const far = g.projectPoint({ x: 50, y: 0, z: 200 }, cam) // zc 1200
  assert.ok(near.s > far.s, 'nearer should scale larger')
  assert.ok(near.depth < far.depth, 'nearer should have smaller depth')
  assert.ok(Math.abs(near.x - 400) > Math.abs(far.x - 400), 'nearer spreads further from centre')
})

test('zoom scales the projection and offsetY shifts it', async () => {
  const g = await loadGraph()
  const base = { yaw: 0, pitch: 0, zoom: 1, dist: 1000, w: 800, h: 600, offsetY: 0 }
  const p = { x: 100, y: 0, z: 0 }
  const z1 = g.projectPoint(p, base)
  const z2 = g.projectPoint(p, { ...base, zoom: 2 })
  assert.ok(Math.abs(z2.x - 400) > Math.abs(z1.x - 400), 'zooming in spreads the point further')
  const shifted = g.projectPoint({ x: 0, y: 0, z: 0 }, { ...base, offsetY: 30 })
  assert.equal(shifted.y, 330)
})

/* --------------------------------- helpers -------------------------------- */

test('hexA turns a hex plus alpha into an rgba string', async () => {
  const g = await loadGraph()
  assert.equal(g.hexA('#38bdf8', 0.5), 'rgba(56,189,248,0.5)')
  assert.equal(g.hexA('#000000', 2), 'rgba(0,0,0,1)', 'alpha is clamped to 1')
  assert.equal(g.hexA('#ffffff', -1), 'rgba(255,255,255,0)', 'alpha is clamped to 0')
})

test('hashStr is stable and stays in [0,1)', async () => {
  const g = await loadGraph()
  for (const s of ['m1', 'e10', 'entity:地点', 'm1#y', '']) {
    const a = g.hashStr(s)
    assert.equal(a, g.hashStr(s))
    assert.ok(a >= 0 && a < 1, `out of range: ${a}`)
  }
  assert.notEqual(g.hashStr('m1'), g.hashStr('m1#y'))
})

test('mulberry is a deterministic PRNG in [0,1)', async () => {
  const g = await loadGraph()
  const a = g.mulberry(20261121)
  const b = g.mulberry(20261121)
  for (let i = 0; i < 50; i++) {
    const v = a()
    assert.equal(v, b())
    assert.ok(v >= 0 && v < 1)
  }
})

test('memoryLabel collapses whitespace, truncates long text, and names the empty', async () => {
  const g = await loadGraph()
  assert.equal(g.memoryLabel('  a\n b  c '), 'a b c')
  assert.equal(g.memoryLabel(''), '（空）')
  const long = 'x'.repeat(40)
  const label = g.memoryLabel(long)
  assert.ok(label.length <= 20)
  assert.ok(label.endsWith('…'))
})

test('clamp holds a value inside its bounds', async () => {
  const g = await loadGraph()
  assert.equal(g.clamp(5, 0, 3), 3)
  assert.equal(g.clamp(-1, 0, 3), 0)
  assert.equal(g.clamp(2, 0, 3), 2)
})

/* ------------------------------ cosmic palette ---------------------------- */

test('every active node colour is a visible graphical object on the dark canvas', async () => {
  const g = await loadGraph()
  const bg = g.GRAPH.bg1 // #060a16, the mid-stop the nodes mostly sit on
  const failures = []
  for (const [store, color] of Object.entries(g.GRAPH.store)) {
    const r = contrast(color, bg)
    if (r < AA_GRAPHIC) failures.push(`store ${store} ${color}: ${r.toFixed(2)}:1`)
  }
  for (const [type, color] of Object.entries(g.GRAPH.entity)) {
    const r = contrast(color, bg)
    if (r < AA_GRAPHIC) failures.push(`entity ${type} ${color}: ${r.toFixed(2)}:1`)
  }
  // the label and core ink must read on the same background.
  const labelHex = '#e2ebfa'
  assert.ok(contrast(labelHex, bg) >= AA_GRAPHIC, 'node label ink too faint')
  assert.deepEqual(failures, [], `below ${AA_GRAPHIC}:1 on ${bg} — ${failures.join(', ')}`)
})

test('store and entity colour helpers fall back rather than return undefined', async () => {
  const g = await loadGraph()
  assert.equal(g.graphStoreColor('memory'), g.GRAPH.store.memory)
  assert.equal(g.graphStoreColor('nonsense'), g.GRAPH.store.memory)
  assert.equal(g.graphEntityColor('技术'), g.GRAPH.entity.技术)
  assert.equal(g.graphEntityColor('nonsense'), g.GRAPH.entityFallback)
})

test('the cosmic palette covers every store and entity type the panel knows', async () => {
  // Load once more to reach __palette next to __graph: the canvas palette must
  // cover the same vocabulary the DOM chips do, or a store/type draws undefined.
  let captured = null
  globalThis.window = { __ModuleLoader__: { load(spec) { captured = spec } } }
  loadCount += 1
  await import(`${pathToFileURL(clientFile).href}?g=${loadCount}`)
  const React = {
    createElement: () => ({}), useState: () => [undefined, () => {}], useEffect: () => {},
    useCallback: (f) => f, useMemo: (f) => f(), useRef: (v) => ({ current: v }),
  }
  const exports = captured.factory((n) => {
    if (n === 'react') return React
    throw new Error(`unexpected require(${n})`)
  })
  const { GRAPH } = exports.__graph
  const { STORE_META, ENTITY_TYPES } = exports.__palette
  for (const key of Object.keys(STORE_META)) assert.ok(GRAPH.store[key], `no canvas colour for store ${key}`)
  for (const t of ENTITY_TYPES) assert.ok(GRAPH.entity[t], `no canvas colour for entity ${t}`)
})