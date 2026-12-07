/**
 * Overview projection (design doc §3D: 概览 / 全量 two granularities).
 *
 * The full graph draws every service, port, certificate and key — accurate, but
 * on a fleet of five hosts and seventy services it is a thicket. The overview
 * answers a different question: "which machines talk to which, and how heavily".
 *
 * buildOverview(graph) collapses the full graph to one node per host and one
 * weighted edge per host-pair. It is a pure projection: nothing is written, the
 * stored graph stays the truth, and switching back to full is just re-drawing
 * the original nodes. Leaf nodes are bucketed by their `host` attribute; a host
 * node buckets to itself. Nodes with no host land in a single "(未归属)" bucket
 * so nothing silently disappears.
 *
 * A bucket keeps the real host node's id when one exists, so clicking a host in
 * overview still resolves to a real entity for impact()/the detail card. Buckets
 * with no host node get a synthetic `ovhost:` id.
 */

const UNASSIGNED = '(未归属)'

export function buildOverview(graph) {
  const nodes = graph?.nodes || []
  const edges = graph?.edges || []
  const byId = new Map(nodes.map(n => [n.id, n]))

  // A host can be referenced by name OR by id: leaf nodes carry the host's id
  // in `host` (e.g. "host:relayA"), while the host node's name is "relayA".
  // Resolve both to one canonical bucket, or a host and its own services land
  // in two separate nodes (the duplicate-host bug seen on the real fleet).
  const hostNodeByName = new Map()
  const hostByRef = new Map()
  for (const n of nodes) {
    if (n.type !== 'host') continue
    const name = n.name || n.id
    hostNodeByName.set(name, n)
    hostByRef.set(n.id, name)
    hostByRef.set(name, name)
  }

  const canonicalHost = ref => hostByRef.get(ref) || ref
  const bucketKey = n => (n.type === 'host' ? (n.name || n.id) : canonicalHost(n.host || UNASSIGNED))
  const bucketId = key => {
    const hn = hostNodeByName.get(key)
    return hn ? hn.id : `ovhost:${key}`
  }

  const counts = new Map()
  const typeSets = new Map()
  for (const n of nodes) {
    const k = bucketKey(n)
    counts.set(k, (counts.get(k) || 0) + 1)
    if (!typeSets.has(k)) typeSets.set(k, new Set())
    typeSets.get(k).add(n.type)
  }

  const outNodes = []
  for (const [k, count] of counts) {
    const hn = hostNodeByName.get(k)
    const id = bucketId(k)
    outNodes.push({
      id,
      type: 'host',
      name: k,
      host: k === UNASSIGNED ? '' : k,
      source: 'overview',
      stableKey: id,
      // Carry the host's real status so an unreachable machine still draws dim,
      // and the count so the page can label "main · 42".
      attrs: {
        ...(hn?.attrs || {}),
        overviewCount: count,
        overviewTypes: [...(typeSets.get(k) || [])],
        status: hn?.attrs?.status || (k === UNASSIGNED ? 'known' : 'known'),
      },
      degree: 0,
    })
  }

  // Aggregate every leaf edge to its host-pair; intra-host edges collapse away.
  const agg = new Map()
  for (const e of edges) {
    const fn = byId.get(e.from)
    const tn = byId.get(e.to)
    if (!fn || !tn) continue
    const a = bucketId(bucketKey(fn))
    const b = bucketId(bucketKey(tn))
    if (a === b) continue
    const key = `${a}|backbone|${b}`
    if (!agg.has(key)) agg.set(key, { key, from: a, to: b, type: 'backbone', hard: false, weight: 0 })
    const g = agg.get(key)
    g.weight += 1
    g.hard = g.hard || !!e.hard
  }
  const outEdges = [...agg.values()].map(g => ({ ...g, evidence: `${g.weight} 条底层关系` }))

  const deg = new Map()
  for (const e of outEdges) {
    deg.set(e.from, (deg.get(e.from) || 0) + 1)
    deg.set(e.to, (deg.get(e.to) || 0) + 1)
  }
  for (const n of outNodes) n.degree = deg.get(n.id) || 0
  outNodes.sort((a, b) => (b.attrs.overviewCount - a.attrs.overviewCount) || a.name.localeCompare(b.name))

  return {
    nodes: outNodes,
    edges: outEdges,
    stats: {
      nodes: outNodes.length,
      edges: outEdges.length,
      hosts: outNodes.length,
      grouped: nodes.length,
      hard: outEdges.filter(e => e.hard).length,
      guessed: outEdges.filter(e => !e.hard).length,
      byType: { host: outNodes.length },
      isolated: outNodes.filter(n => n.degree === 0).map(n => n.id),
      warnings: [],
    },
  }
}