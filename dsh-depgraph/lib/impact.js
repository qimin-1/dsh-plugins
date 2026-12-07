/**
 * Impact engine and diff.
 *
 * impact() answers one question: "if this thing changes, what else has to
 * change with it?" It is a plain BFS over the graph — no inference, no model.
 * The result is always split in two:
 *   hard     reached only through facts (parsed config / kernel / declared)
 *   guessed  at least one hop was a name-or-port guess
 * Mixing the two would either drown the user in noise or hide a real break.
 */
const VOLATILE_ATTRS = new Set([
  'uptime', 'diskPct', 'mtime', 'pid', 'containerId', 'reachable', 'state',
  'expiresInDays', 'models', 'listens', 'domains', 'procs',
])

const ACTION = {
  agent: '改这个 agent 的配置（base_url / 绑定）',
  endpoint: '这个访问地址会失效',
  domain: '域名指向要改（DNS 或 vhost）',
  tunnel: '隧道要重建（frpc 配置）',
  service: '服务要重启 / 重新部署',
  port: '这个端口背后的服务会变（换监听方或改绑定）',
  host: '该主机上的东西都受影响',
  cert: '证书要重新签发',
  keyref: '只是登记位置，运行时无影响',
  relay: '中转站配置要改',
  upstream: '上游要重新绑定',
  note: '人工记录，需自行判断',
}

const RISK_ORDER = { red: 3, yellow: 2, green: 1, none: 0 }

export function actionFor(type) {
  return ACTION[type] || '需自行判断'
}

function adjacency(graph) {
  const out = new Map()
  const inn = new Map()
  for (const e of graph.edges || []) {
    if (!out.has(e.from)) out.set(e.from, [])
    out.get(e.from).push(e)
    if (!inn.has(e.to)) inn.set(e.to, [])
    inn.get(e.to).push(e)
  }
  return { out, inn }
}

/** BFS over one direction; returns nodes with the shortest (and hardest) path. */
function walk(graph, startId, direction, maxDepth) {
  const { out, inn } = adjacency(graph)
  const byId = new Map((graph.nodes || []).map(n => [n.id, n]))
  const seen = new Map()
  let frontier = [{ id: startId, path: [], hard: true, depth: 0 }]
  while (frontier.length) {
    const next = []
    for (const cur of frontier) {
      if (cur.depth >= maxDepth) continue
      const edges = direction === 'up' ? (out.get(cur.id) || []) : (inn.get(cur.id) || [])
      for (const e of edges) {
        const otherId = direction === 'up' ? e.to : e.from
        // A cycle (A→B→A) must not put the start node in its own impact set:
        // "who depends on A" never includes A itself.
        if (otherId === startId) continue
        const node = byId.get(otherId)
        if (!node) continue
        const hard = cur.hard && !!e.hard
        const existing = seen.get(otherId)
        if (existing && (existing.hard || !hard)) continue
        if (existing && !existing.hard && hard) seen.delete(otherId)
        const entry = {
          id: otherId,
          name: node.name,
          type: node.type,
          hard,
          depth: cur.depth + 1,
          action: actionFor(node.type),
          via: [...cur.path, e.key],
          evidence: e.evidence,
        }
        seen.set(otherId, entry)
        next.push({ id: otherId, path: entry.via, hard, depth: entry.depth })
      }
    }
    frontier = next
  }
  return [...seen.values()].sort((a, b) => (a.depth - b.depth) || a.name.localeCompare(b.name))
}

export function impact(graph, id, options = {}) {
  const maxDepth = Math.max(1, Math.min(12, Number(options.depth) || 6))
  const target = (graph.nodes || []).find(n => n.id === id)
  if (!target) return { ok: false, error: `no node with id=${id}` }
  const down = walk(graph, id, 'down', maxDepth)
  const up = walk(graph, id, 'up', maxDepth)

  const hardDown = down.filter(n => n.hard)
  const guessedDown = down.filter(n => !n.hard)
  const hardUp = up.filter(n => n.hard)
  const guessedUp = up.filter(n => !n.hard)

  let risk = 'none'
  const bump = level => {
    if (RISK_ORDER[level] > RISK_ORDER[risk]) risk = level
  }
  for (const n of hardDown) {
    if (n.type === 'agent' || n.type === 'endpoint') bump('red')
    else if (n.type === 'service' || n.type === 'tunnel' || n.type === 'domain') bump('yellow')
  }
  if (risk === 'none' && guessedDown.length) bump('green')

  const summary = hardDown.length
    ? `${target.name}：确定影响 ${hardDown.length} 项${guessedDown.length ? `，可能影响 ${guessedDown.length} 项` : ''}`
    : `${target.name}：没有确定影响${guessedDown.length ? `，可能影响 ${guessedDown.length} 项（仅靠名称/端口推断）` : ''}`

  return {
    ok: true,
    target: { id: target.id, name: target.name, type: target.type, attrs: target.attrs },
    direction: options.direction || 'both',
    down: { hard: hardDown, guessed: guessedDown },
    up: { hard: hardUp, guessed: guessedUp },
    risk,
    summary,
  }
}

/** A one-paragraph, agent-facing rendering of impact(). */
export function formatImpact(result) {
  if (!result?.ok) return `impact 失败：${result?.error || '未知错误'}`
  const lines = [result.summary, `风险：${result.risk}`]
  if (result.down.hard.length) {
    lines.push('确定会受影响（配置/内核事实）：')
    for (const n of result.down.hard) lines.push(`  - [${n.type}] ${n.name} → ${n.action}`)
  }
  if (result.down.guessed.length) {
    lines.push('可能受影响（名称/端口推断，需人工确认）：')
    for (const n of result.down.guessed) lines.push(`  - [${n.type}] ${n.name}`)
  }
  if (result.up.hard.length) {
    lines.push('它自己依赖：')
    for (const n of result.up.hard) lines.push(`  - [${n.type}] ${n.name}`)
  }
  return lines.join('\n')
}

/* --------------------------------- diff --------------------------------- */

function comparableAttrs(attrs = {}) {
  const out = {}
  for (const [k, v] of Object.entries(attrs)) {
    if (VOLATILE_ATTRS.has(k)) continue
    out[k] = v
  }
  return out
}

function attrDiff(a = {}, b = {}) {
  const left = comparableAttrs(a)
  const right = comparableAttrs(b)
  const changes = []
  for (const k of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const before = JSON.stringify(left[k] ?? null)
    const after = JSON.stringify(right[k] ?? null)
    if (before !== after) changes.push({ key: k, before: left[k] ?? null, after: right[k] ?? null })
  }
  return changes
}

export function diff(prev, next) {
  if (!prev) return { first: true, added: [], removed: [], changed: [], edgesAdded: [], edgesRemoved: [] }
  const prevByKey = new Map((prev.nodes || []).map(n => [n.stableKey || n.id, n]))
  const nextByKey = new Map((next.nodes || []).map(n => [n.stableKey || n.id, n]))
  const added = []
  const removed = []
  const changed = []
  for (const [key, node] of nextByKey) {
    const before = prevByKey.get(key)
    if (!before) { added.push({ id: node.id, name: node.name, type: node.type }); continue }
    const changes = attrDiff(before.attrs, node.attrs)
    if (changes.length) changed.push({ id: node.id, name: node.name, type: node.type, changes })
  }
  for (const [key, node] of prevByKey) {
    if (!nextByKey.has(key)) removed.push({ id: node.id, name: node.name, type: node.type })
  }
  const prevEdges = new Set((prev.edges || []).map(e => e.key))
  const nextEdges = new Set((next.edges || []).map(e => e.key))
  const edgesAdded = (next.edges || []).filter(e => !prevEdges.has(e.key)).map(e => ({ key: e.key, type: e.type, hard: e.hard }))
  const edgesRemoved = (prev.edges || []).filter(e => !nextEdges.has(e.key)).map(e => ({ key: e.key, type: e.type, hard: e.hard }))
  return {
    first: false,
    added,
    removed,
    changed,
    edgesAdded,
    edgesRemoved,
    total: added.length + removed.length + changed.length + edgesAdded.length + edgesRemoved.length,
  }
}

export function formatDiff(result) {
  if (!result) return '（还没有可对比的上一次扫描）'
  if (result.first) return '首次扫描，没有历史可比。'
  if (!result.total) return '与上次扫描相比没有变化。'
  const lines = [`变化 ${result.total} 项`]
  if (result.added.length) lines.push(`新增：${result.added.map(n => n.name).join('、')}`)
  if (result.removed.length) lines.push(`消失：${result.removed.map(n => n.name).join('、')}`)
  if (result.changed.length) lines.push(`变更：${result.changed.map(n => `${n.name}(${n.changes.map(c => c.key).join(',')})`).join('、')}`)
  if (result.edgesAdded.length) lines.push(`新关系：${result.edgesAdded.length} 条`)
  if (result.edgesRemoved.length) lines.push(`断掉的关系：${result.edgesRemoved.length} 条`)
  return lines.join('\n')
}
