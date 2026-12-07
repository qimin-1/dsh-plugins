/**
 * Change rehearsal.
 *
 * `impact()` answers "who depends on this now". The question before a change is
 * different: "if I do *this*, who gets hurt" — and the answer is the difference
 * between two graphs, not a property of the current one.
 *
 * So: clone the graph, apply the described change to the clone, and compare the
 * affected sets. Nothing on disk is touched; the stored graph stays the truth
 * until a real scan replaces it.
 *
 * Deliberately not a simulator of running software: it moves edges, it does not
 * predict whether a service will still start. Every result is therefore framed
 * as scope ("these break"), never as certainty ("this will work").
 */
import { actionFor } from './impact.js'

const RISK_ORDER = { red: 3, yellow: 2, green: 1, none: 0 }

export const CHANGE_OPS = ['remove', 'add_node', 'repoint', 'link', 'unlink']

const EDGE_DIRECTION = { down: 'in', up: 'out' }

function clone(graph) {
  return {
    ...graph,
    nodes: (graph.nodes || []).map(n => ({ ...n, attrs: { ...(n.attrs || {}) } })),
    edges: (graph.edges || []).map(e => ({ ...e })),
  }
}

function rebuildKeys(graph) {
  for (const e of graph.edges) e.key = `${e.from}|${e.type}|${e.to}`
  const degree = new Map()
  for (const e of graph.edges) {
    degree.set(e.from, (degree.get(e.from) || 0) + 1)
    degree.set(e.to, (degree.get(e.to) || 0) + 1)
  }
  for (const n of graph.nodes) n.degree = degree.get(n.id) || 0
}

/** Hard-only downstream set: the same walk impact() does, reduced to ids. */
export function affectedIds(graph, id, depth = 6) {
  const byId = new Map((graph.nodes || []).map(n => [n.id, n]))
  if (!byId.has(id)) return new Map()
  const inn = new Map()
  for (const e of graph.edges || []) {
    if (!inn.has(e.to)) inn.set(e.to, [])
    inn.get(e.to).push(e)
  }
  const seen = new Map()
  let frontier = [{ id, hard: true, depth: 0, via: [] }]
  while (frontier.length) {
    const next = []
    for (const cur of frontier) {
      if (cur.depth >= depth) continue
      for (const e of inn.get(cur.id) || []) {
        // Same rule as impact(): a cycle never makes the start node its own
        // casualty — removing A does not newly affect A.
        if (e.from === id) continue
        const node = byId.get(e.from)
        if (!node) continue
        const hard = cur.hard && !!e.hard
        const existing = seen.get(e.from)
        if (existing && (existing.hard || !hard)) continue
        if (existing) seen.delete(e.from)
        const entry = {
          id: node.id,
          name: node.name,
          type: node.type,
          hard,
          depth: cur.depth + 1,
          via: [...cur.via, e.key],
          evidence: e.evidence || '',
          action: actionFor(node.type),
        }
        seen.set(node.id, entry)
        next.push({ id: node.id, hard, depth: entry.depth, via: entry.via })
      }
    }
    frontier = next
  }
  return seen
}

function riskOf(entries) {
  let risk = 'none'
  const bump = level => { if (RISK_ORDER[level] > RISK_ORDER[risk]) risk = level }
  for (const n of entries) {
    if (!n.hard) continue
    if (n.type === 'agent' || n.type === 'endpoint') bump('red')
    else if (n.type === 'service' || n.type === 'tunnel' || n.type === 'domain' || n.type === 'port') bump('yellow')
  }
  if (risk === 'none' && entries.length) bump('green')
  return risk
}

/** Apply one change to the clone. Returns a note, or throws with a reason. */
function applyOne(graph, change) {
  const byId = new Map(graph.nodes.map(n => [n.id, n]))
  const op = String(change?.op || '').trim()

  if (op === 'remove') {
    const id = String(change.id || '')
    if (!byId.has(id)) throw new Error(`图里没有 ${id}`)
    const dropped = graph.edges.filter(e => e.from === id || e.to === id)
    graph.nodes = graph.nodes.filter(n => n.id !== id)
    graph.edges = graph.edges.filter(e => e.from !== id && e.to !== id)
    // effect: everything that used to reach it now reaches nothing
    return { op, id, effect: 'break', note: `移除 ${byId.get(id).name}，同时断开 ${dropped.length} 条关系`, touched: [id] }
  }

  if (op === 'add_node') {
    const type = String(change.type || 'service')
    const name = String(change.name || '').trim()
    const id = String(change.id || '').trim() || `${type}:${name}`
    if (!id || byId.has(id)) throw new Error(`节点 id 缺失或已存在：${id}`)
    graph.nodes.push({
      id,
      type,
      name: name || id,
      host: String(change.host || ''),
      source: 'plan',
      stableKey: id,
      attrs: { ...(change.attrs || {}), planned: true },
      degree: 0,
    })
    return { op, id, effect: 'add', note: `新增 ${type} ${name || id}`, touched: [id] }
  }

  if (op === 'repoint') {
    const id = String(change.id || '')
    const to = String(change.to || '')
    if (!byId.has(id)) throw new Error(`图里没有 ${id}`)
    if (!byId.has(to)) throw new Error(`图里没有目标 ${to}`)
    const types = new Set(Array.isArray(change.types) && change.types.length ? change.types : ['routes_to', 'proxies_to', 'resolves_to', 'binds'])
    const before = graph.edges.filter(e => e.from === id && types.has(e.type))
    graph.edges = graph.edges.filter(e => !(e.from === id && types.has(e.type)))
    const type = before[0]?.type || 'routes_to'
    graph.edges.push({ key: '', from: id, to, type, hard: change.hard !== false, evidence: `预演：改指向 ${byId.get(to).name}` })
    return {
      op,
      id,
      to,
      effect: 'move',
      note: `${byId.get(id).name} 从 ${before.length} 个目标改指向 ${byId.get(to).name}`,
      touched: [id],
      rewired: before.map(e => e.key),
    }
  }

  if (op === 'link') {
    const from = String(change.from || '')
    const to = String(change.to || '')
    if (!byId.has(from) || !byId.has(to)) throw new Error(`图里没有 ${!byId.has(from) ? from : to}`)
    const type = String(change.type || 'depends_on')
    if (graph.edges.some(e => e.from === from && e.to === to && e.type === type)) throw new Error('这条关系已经存在')
    graph.edges.push({ key: '', from, to, type, hard: change.hard !== false, evidence: '预演：新增关系' })
    return { op, from, to, effect: 'add', note: `新增关系 ${byId.get(from).name} → ${byId.get(to).name}（${type}）`, touched: [to] }
  }

  if (op === 'unlink') {
    const from = String(change.from || '')
    const to = String(change.to || '')
    const type = String(change.type || '')
    const hit = graph.edges.filter(e => e.from === from && e.to === to && (!type || e.type === type))
    if (!hit.length) throw new Error('没有这条关系')
    graph.edges = graph.edges.filter(e => !hit.includes(e))
    // Cutting a link shrinks the *target's* blast radius: the things that used
    // to be exposed by it are the ones that stop caring.
    return { op, from, to, effect: 'free', note: `断开 ${hit.length} 条关系`, touched: [to], removed: hit.map(e => e.key) }
  }

  throw new Error(`不认识的操作：${op || '(空)'}（可用：${CHANGE_OPS.join(' / ')}）`)
}

/**
 * Deterministic verify/rollback guidance for one applied change (design doc
 * §9.4: every deed reports how to roll it back and how it was verified). These
 * are suggestions keyed by op, not promises — the plugin never executes, so it
 * tells the agent what to check and how to undo, and the agent does the doing.
 *
 * `verify` is structured in the doc's three layers (§9.4.4 / v2 §12.2): 状态
 * (config/process/port right), 链路 (the forwarding/binding actually works),
 * 目标 (the effect the user wanted actually happened). Verifying only the first
 * layer and reporting "success" is the self-deception the doc warns about.
 */
export function guidanceFor(note) {
  const op = note?.op
  const id = note?.id || note?.from || ''
  switch (op) {
    case 'remove':
      return {
        rollback: `若 ${id} 仍在机器上，action=scan 会自动把它扫回来；若是在声明层删的，去声明层加回`,
        verify: `状态：action=scan 后 query id=${id} 应查不到、下游无断链；链路：原依赖 ${id} 的调用方改走替代或停用后仍通；目标：下线/清理的效果达成且无残留报错`,
      }
    case 'add_node':
      return {
        rollback: `预演不落盘；正式新增后若要撤销，从声明层移除 ${id}`,
        verify: `状态：action=scan 后 query id=${id} 应能查到（真实存在而非仅计划）；链路：新实体的接入/转发真的通；目标：新增它要达成的效果实现`,
      }
    case 'repoint':
      return {
        rollback: `把 ${id} 改回原目标（原关系键：${(note.rewired || []).join(', ') || '无'}）`,
        verify: `状态：action=scan 后 query id=${id} 确认指向 ${note.to || '新目标'}；链路：实际请求经新目标转发/解析通；目标：切换后业务效果与预期一致`,
      }
    case 'link':
      return {
        rollback: `unlink from=${note.from} to=${note.to} 接回前的状态`,
        verify: `状态：query id=${note.to} 确认新增关系存在、action=scan 复核；链路：沿新关系真的能到达/调用；目标：建这条关系要达成的效果实现`,
      }
    case 'unlink':
      return {
        rollback: `link from=${note.from} to=${note.to} 把关系接回`,
        verify: `状态：action=scan 后确认关系已断；链路：原下游不再经 ${note.to} 且自身仍通；目标：断开要达成的隔离/减负效果实现`,
      }
    default:
      return { rollback: '（未知操作，需人工判断）', verify: '状态：action=scan 复核；链路/目标：按改动意图人工确认' }
  }
}

/**
 * A deterministic checklist order for the casualties: hard facts before guesses,
 * user-facing breaks (agent/endpoint) before infra, nearer before deeper. The
 * agent handles every hard item before finishing; this just says in what order.
 */
export function handlingOrder(newlyAffected) {
  const rank = t => ((t === 'agent' || t === 'endpoint') ? 0
    : (t === 'service' || t === 'tunnel' || t === 'domain' || t === 'port') ? 1 : 2)
  return [...(newlyAffected || [])]
    .sort((a, b) => (Number(b.hard) - Number(a.hard)) || (rank(a.type) - rank(b.type)) || (a.depth - b.depth) || a.name.localeCompare(b.name))
    .map((n, i) => ({ order: i + 1, id: n.id, name: n.name, type: n.type, hard: !!n.hard, depth: n.depth, action: n.action }))
}

/**
 * Rehearse a list of changes against the current graph.
 *
 * @param {object} graph - the stored graph; never mutated
 * @param {Array<object>} changes - [{op, ...}] see CHANGE_OPS
 * @param {object} options - {depth}
 */
export function simulate(graph, changes, options = {}) {
  if (!graph || !(graph.nodes || []).length) return { ok: false, error: '图谱还没建立，先扫描一次' }
  const list = Array.isArray(changes) ? changes : (changes ? [changes] : [])
  if (!list.length) return { ok: false, error: '没有描述任何改动' }

  const before = graph
  const after = clone(graph)
  const applied = []
  const rejected = []
  const touched = new Set()

  for (const change of list) {
    try {
      const note = applyOne(after, change)
      applied.push(note)
      for (const id of note.touched || []) touched.add(id)
    } catch (error) {
      rejected.push({ op: String(change?.op || ''), reason: error instanceof Error ? error.message : String(error) })
    }
  }
  if (!applied.length) {
    return { ok: false, error: `没有一条改动能应用：${rejected.map(r => r.reason).join('；')}`, rejected }
  }
  rebuildKeys(after)

  const depth = options.depth
  const newlyAffected = []
  const noLongerAffected = []
  const stillAffected = []
  const seenNew = new Set()
  const seenFreed = new Set()

  const pushNew = (entry, from) => {
    if (seenNew.has(entry.id)) return
    seenNew.add(entry.id)
    newlyAffected.push({ ...entry, from })
  }
  const pushFreed = (entry, from) => {
    if (seenFreed.has(entry.id)) return
    seenFreed.add(entry.id)
    noLongerAffected.push({ ...entry, from })
  }

  // The classification depends on what the change *does*, not on the shape of
  // the difference:
  //   break  something went away  → its former dependents are the casualties
  //   free   a relation was cut   → dependents that are gone are the relief
  //   move   a target changed     → both sides count
  //   add    a relation appeared  → everything newly reachable is the exposure
  for (const note of applied) {
    const id = (note.touched || [])[0]
    if (!id) continue
    const was = affectedIds(before, id, depth)
    const now = affectedIds(after, id, depth)
    const effect = note.effect || 'add'

    if (effect === 'break') {
      for (const entry of was.values()) pushNew(entry, id)
      continue
    }
    if (effect === 'free') {
      for (const [nid, entry] of was) if (!now.has(nid)) pushFreed(entry, id)
      continue
    }
    for (const [nid, entry] of now) {
      if (was.has(nid)) { if (entry.hard) stillAffected.push({ ...entry, from: id }); continue }
      pushNew(entry, id)
    }
    for (const [nid, entry] of was) if (!now.has(nid)) pushFreed(entry, id)
  }

  // Structural check on the resulting graph: a hard edge must not point at a
  // node that no longer exists. `remove` takes its own edges with it, so this
  // stays quiet there - the casualties of a removal are the dependents, and
  // those are already in newlyAffected. What this catches is a plan that is
  // internally inconsistent (add a link to something the plan deletes).
  const afterIds = new Set(after.nodes.map(n => n.id))
  const breaks = []
  for (const e of after.edges) {
    if (!e.hard) continue
    const missing = []
    if (!afterIds.has(e.from)) missing.push(e.from)
    if (!afterIds.has(e.to)) missing.push(e.to)
    if (missing.length) breaks.push({ key: e.key, type: e.type, missing })
  }

  const risk = riskOf(newlyAffected)
  const hardNew = newlyAffected.filter(n => n.hard)
  const summary = `预演 ${applied.length} 项改动：确定新增影响 ${hardNew.length} 项`
    + `${newlyAffected.length - hardNew.length ? `，可能影响 ${newlyAffected.length - hardNew.length} 项` : ''}`
    + `${breaks.length ? `，${breaks.length} 条硬关系会断开` : ''}`

  const orderedNew = newlyAffected.sort((a, b) => (a.depth - b.depth) || a.name.localeCompare(b.name))
  // Resource touch-set (butler design §9.5): the logical node ids a real
  // executor would lock. writes = the entities the change directly modifies;
  // reads = the downstream casualties a verifier must re-check. Two tasks whose
  // writes intersect must serialize; read-only diagnosis can run in parallel.
  const writes = [...new Set(applied.flatMap(a => a.touched || []))]
  const reads = [...new Set(orderedNew.map(n => n.id))]
  return {
    ok: true,
    summary,
    risk,
    applied,
    rejected,
    newlyAffected: orderedNew,
    noLongerAffected: noLongerAffected.sort((a, b) => a.name.localeCompare(b.name)),
    stillAffected: stillAffected.slice(0, 40),
    breaks,
    // Per-step verify/rollback suggestions and a deterministic handling order,
    // so the agent gets a ready-made checklist instead of improvising one.
    steps: applied.map(a => ({ op: a.op, note: a.note, touched: a.touched || [], ...guidanceFor(a) })),
    handlingOrder: handlingOrder(orderedNew),
    touches: { writes, reads },
    edgesBefore: before.edges.length,
    edgesAfter: after.edges.length,
    nodesBefore: before.nodes.length,
    nodesAfter: after.nodes.length,
  }
}

/** Agent-facing rendering. */
export function formatPlan(result) {
  if (!result?.ok) return `预演失败：${result?.error || '未知错误'}`
  const lines = [result.summary, `风险：${result.risk}`]
  for (const a of result.applied) lines.push(`· ${a.note}`)
  if (result.breaks.length) {
    lines.push('会断开的硬关系：')
    for (const b of result.breaks.slice(0, 10)) lines.push(`  - ${b.type}: ${b.missing.join(' / ')} 不存在了`)
  }
  const hard = result.newlyAffected.filter(n => n.hard)
  if (hard.length) {
    lines.push('会新受影响（配置/内核事实）：')
    for (const n of hard) lines.push(`  - [${n.type}] ${n.name} → ${n.action}`)
  }
  const soft = result.newlyAffected.filter(n => !n.hard)
  if (soft.length) {
    lines.push('可能受影响（推断关系，需人工确认）：')
    for (const n of soft) lines.push(`  - [${n.type}] ${n.name}`)
  }
  if (result.noLongerAffected.length) {
    lines.push(`不再受影响：${result.noLongerAffected.map(n => n.name).slice(0, 8).join('、')}`)
  }
  if (result.rejected.length) {
    lines.push('没应用的改动：')
    for (const r of result.rejected) lines.push(`  - ${r.op}: ${r.reason}`)
  }
  if (result.handlingOrder && result.handlingOrder.length) {
    lines.push('处理顺序（硬事实优先、用户可见优先、由近及远）：')
    for (const o of result.handlingOrder.slice(0, 12)) {
      lines.push(`  ${o.order}. [${o.type}] ${o.name}${o.hard ? '' : '（推断）'} → ${o.action}`)
    }
  }
  if (result.steps && result.steps.length) {
    lines.push('每步验证 / 回滚：')
    for (const s of result.steps) {
      lines.push(`  · ${s.note}`)
      lines.push(`    验证：${s.verify}`)
      lines.push(`    回滚：${s.rollback}`)
    }
  }
  lines.push('这只是范围预测：它算的是关系会怎么变，不代表服务一定能起来。')
  return lines.join('\n')
}

export { EDGE_DIRECTION }
