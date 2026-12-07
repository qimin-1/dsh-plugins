/**
 * laya — the decision gate (design doc §3.5 / §8).
 *
 * Deterministic checks only: expiring certificates, dangling references,
 * broken links, port conflicts, config drift. No model ever judges here —
 * these all have standard answers, and a probabilistic verdict would be sand
 * in the gate.
 *
 * Two faces, one rule set:
 *   auditGraph(graph, delta)   post-hoc: run after every scan, findings feed
 *                              the prompt block and the page status bar
 *   gateChange(graph, changes) pre-hoc: rehearse a planned change (same ops
 *                              as `plan`) and return pass/warn/block before
 *                              anything is executed
 *
 * Action levels follow §8.2: block / warn / record. A gate that blocks
 * everything gets switched off, so the levels exist from day one.
 */
import { simulate } from './simulate.js'
import { situationFor } from './questions.js'

export const GATE_LEVELS = ['block', 'warn', 'record']

const LEVEL_ORDER = { block: 3, warn: 2, record: 1, pass: 0 }

export const DEFAULT_GATE_CONFIG = {
  /** Certificates enter the warn level at this many days left. */
  certWarnDays: 21,
  /** …and the block level at this many. */
  certBlockDays: 7,
  /** A diff with more changed items than this is flagged as drift. */
  driftThreshold: 12,
  /** A graph older than this many hours is flagged stale before a verdict. */
  staleHours: 24,
  /** The gate is advisory in v1; `false` silences it entirely. */
  enabled: true,
}

export function gateOptions(config = {}) {
  const g = config && typeof config === 'object' ? config : {}
  return {
    enabled: g.enabled !== false,
    certWarnDays: Number(g.certWarnDays) || DEFAULT_GATE_CONFIG.certWarnDays,
    certBlockDays: Number(g.certBlockDays) || DEFAULT_GATE_CONFIG.certBlockDays,
    driftThreshold: Number(g.driftThreshold) || DEFAULT_GATE_CONFIG.driftThreshold,
    staleHours: Number(g.staleHours) || DEFAULT_GATE_CONFIG.staleHours,
  }
}

/**
 * Graph freshness (design doc: the graph "never goes stale silently").
 *
 * A verdict is only as good as the snapshot it was computed on. `freshness`
 * turns the last scan time into an age and a stale flag, so the gate can advise
 * a re-scan before the agent trusts a pass/warn/block on an old graph. Pure.
 */
export function freshness(scannedAt, now = Date.now(), staleHours = DEFAULT_GATE_CONFIG.staleHours) {
  const at = Number(scannedAt) || 0
  const ageMs = at > 0 ? Math.max(0, now - at) : null
  const thresholdMs = Math.max(1, Number(staleHours) || DEFAULT_GATE_CONFIG.staleHours) * 3600_000
  const stale = ageMs !== null && ageMs > thresholdMs
  return {
    scannedAt: at,
    ageMs,
    ageHours: ageMs === null ? null : ageMs / 3600_000,
    staleHours: Number(staleHours) || DEFAULT_GATE_CONFIG.staleHours,
    stale,
    // No scan yet is its own state: not "fresh", not "stale" — unknown.
    known: at > 0,
  }
}

function finding(level, rule, message, nodeId = '') {
  return { level, rule, message, nodeId }
}

function verdictOf(findings) {
  let verdict = 'pass'
  for (const f of findings) {
    if (LEVEL_ORDER[f.level] > LEVEL_ORDER[verdict]) verdict = f.level
  }
  return verdict
}

/**
 * Post-scan audit. Pure: graph (+ optional diff) in, findings out.
 * Broken-link warnings already computed by the scanner are carried through as
 * warn findings so the gate is the single place the prompt and the page ask
 * "is anything wrong right now".
 */
export function auditGraph(graph, delta = null, config = {}, declared = null) {
  const cfg = gateOptions(config)
  const findings = []
  if (!cfg.enabled || !graph) {
    return { ok: true, verdict: 'pass', findings, counts: { block: 0, warn: 0, record: 0 } }
  }

  const nodes = graph.nodes || []
  const ids = new Set(nodes.map(n => n.id))

  // 1. certificates about to expire — the classic silent bomb
  for (const n of nodes) {
    if (n.type !== 'cert') continue
    const days = n.attrs?.expiresInDays
    if (typeof days !== 'number') continue
    if (days <= cfg.certBlockDays) {
      findings.push(finding('block', 'cert-expiring', `证书 ${n.name} 只剩 ${days} 天，随时会断`, n.id))
    } else if (days <= cfg.certWarnDays) {
      findings.push(finding('warn', 'cert-expiring', `证书 ${n.name} 剩 ${days} 天（阈值 ${cfg.certWarnDays}）`, n.id))
    }
  }

  // 2. dangling references — an edge whose endpoint does not exist. Scanned
  // edges cannot dangle (they are built from the node set), so a hit here is
  // always a hand-written declared edge pointing at something that never was.
  for (const e of graph.edges || []) {
    if (!ids.has(e.from) || !ids.has(e.to)) {
      findings.push(finding('warn', 'dangling-ref', `声明的关系 ${e.from} → ${e.to} 指向不存在的实体`, e.from))
    }
  }

  // 2b. dangling DECLARED references, checked at the source. buildGraph's
  // addEdge drops a declared edge whose endpoint is not a node, so such an edge
  // never reaches graph.edges and the loop above cannot see it in the real
  // pipeline (it only fired in a test that pushed a dangling edge by hand). The
  // declared layer is where a hand-written reference to a missing entity lives;
  // check it directly so the rule — and the dangling_ref event — is actually
  // reachable. Dedup against any identical finding already raised above.
  const seenDangling = new Set(findings.filter(f => f.rule === 'dangling-ref').map(f => f.message))
  for (const e of declared?.edges || []) {
    if (!e?.from || !e?.to) continue
    if (ids.has(e.from) && ids.has(e.to)) continue
    const message = `声明的关系 ${e.from} → ${e.to} 指向不存在的实体`
    if (seenDangling.has(message)) continue
    seenDangling.add(message)
    findings.push(finding('warn', 'dangling-ref', message, e.from))
  }

  // 3. port conflicts on one host: a port NODE cannot duplicate (its id encodes
  // host+port), but two services can both claim the same numeric port in
  // attrs.ports — one of them will fail to bind. attrs.ports are numbers
  // (graph.js attachPort), so group by host node and compare the numbers.
  const claimants = new Map()
  for (const n of nodes) {
    if (n.type !== 'service' && n.type !== 'tunnel') continue
    const host = n.host || ''
    for (const p of n.attrs?.ports || []) {
      const port = Number(p)
      if (!Number.isFinite(port) || port <= 0) continue
      const key = `${host}|${port}`
      if (!claimants.has(key)) claimants.set(key, [])
      claimants.get(key).push(n.name)
    }
  }
  for (const [key, names] of claimants) {
    const uniq = [...new Set(names)]
    if (uniq.length < 2) continue
    const sep = key.lastIndexOf('|')
    const host = key.slice(0, sep)
    const port = key.slice(sep + 1)
    findings.push(finding('record', 'port-conflict', `主机 ${host || '(本机)'} 的端口 ${port} 被 ${uniq.length} 个服务同时声称监听：${uniq.join('、')}`, ''))
  }

  // 4. broken links the scanner already proved (断链：…)
  for (const w of graph.stats?.warnings || []) {
    findings.push(finding('warn', 'broken-link', w, ''))
  }

  // 5. config drift since the previous scan — a diff is normal after a
  // deliberate change, so this is record-level unless hard relations broke.
  if (delta && !delta.first) {
    const hardRemoved = (delta.edgesRemoved || []).filter(e => e.hard).length
    if (hardRemoved > 0) {
      findings.push(finding('warn', 'drift', `上次扫描以来断了 ${hardRemoved} 条硬关系（配置被改过或东西被删了）`, ''))
    }
    const total = delta.total || 0
    if (total > cfg.driftThreshold) {
      findings.push(finding('record', 'drift', `一次扫描间变了 ${total} 项，超过漂移阈值 ${cfg.driftThreshold}`, ''))
    }
  }

  const counts = { block: 0, warn: 0, record: 0 }
  for (const f of findings) counts[f.level] += 1
  return { ok: true, verdict: verdictOf(findings), findings, counts }
}

/**
 * Pre-execution gate for a planned change: rehearse it on a copy of the graph
 * (via simulate) and translate the outcome into a verdict.
 *
 *   block  the rehearsal breaks hard dependencies or reaches agents/endpoints
 *   warn   services/tunnels/domains need reconfiguration
 *   pass   nothing downstream is hurt
 *
 * `conventions`, when supplied, is a map of `${node}|${situation}` → choice
 * from decisions.js, so the verdict can say which affected nodes already have
 * an established habit the user let the system follow.
 */
export function gateChange(graph, changes, options = {}) {
  const cfg = gateOptions(options.config)
  if (!cfg.enabled) return { ok: true, verdict: 'pass', findings: [], rehearsal: null }
  const result = simulate(graph, changes, { depth: options.depth })
  if (!result.ok) {
    return {
      ok: false,
      verdict: 'block',
      findings: [finding('block', 'rehearsal-failed', result.error || '预演失败', '')],
      rehearsal: null,
    }
  }
  const findings = []
  // Freshness guard: a verdict on an old snapshot is advisory at best. Falls
  // back to the graph's own scanAt when the caller passes no explicit time.
  const fresh = freshness(options.scannedAt ?? graph?.scanAt, options.now, cfg.staleHours)
  if (fresh.stale) {
    findings.push(finding('record', 'stale-graph', `图谱已 ${Math.round(fresh.ageHours)} 小时未扫描（阈值 ${cfg.staleHours}h）：判定基于旧快照，建议先 action=scan 再信任此结论`, ''))
  }
  const risk = result.risk
  if (risk === 'red' || result.breaks.length) {
    findings.push(finding('block', 'impact', `预演会断链或打到智能体/接入点：${result.summary}`, ''))
  } else if (risk === 'yellow') {
    findings.push(finding('warn', 'impact', `预演需要重配下游：${result.summary}`, ''))
  }
  for (const b of (result.breaks || []).slice(0, 8)) {
    findings.push(finding('block', 'break', b, ''))
  }
  const conventions = options.conventions || {}
  // The choice ledger keys conventions by `${node}|${situation}`, where the
  // situation is the change type (questions.js situationFor) — the same string
  // `ask` records under. Using a generic key here meant a convention was never
  // recognised at the gate; match the real key so "already a habit" is live.
  const situation = situationFor(changes)
  const coveredByConvention = []
  for (const n of result.newlyAffected || []) {
    const key = `${n.id}|${situation}`
    if (conventions[key]) coveredByConvention.push({ node: n.id, name: n.name, choice: conventions[key] })
  }
  // The verdict is about change safety: block / warn / pass. Record-level
  // findings (e.g. stale-graph) are advisory — they are reported in findings[]
  // and via `stale`, but they do not flip a safe change's verdict.
  const top = verdictOf(findings)
  const verdict = top === 'block' ? 'block' : top === 'warn' ? 'warn' : (risk === 'green' ? 'warn' : 'pass')
  return {
    ok: true,
    verdict,
    findings,
    risk,
    summary: result.summary,
    newlyAffected: result.newlyAffected,
    coveredByConvention,
    stale: fresh.stale,
    graphAgeMs: fresh.ageMs,
    freshness: fresh,
    touches: result.touches,
    rehearsal: { applied: result.applied.map(a => a.note), rejected: result.rejected },
  }
}

/**
 * The §9.4 report: every executed change is reported with four fixed items —
 * what was done, what it was based on, how to roll it back, and the
 * verification result. The regret pill comes with the deed.
 */
export function renderReport({ what = '', basis = '', rollback = '', verify = '', rollbackVerified = false } = {}) {
  // The regret pill is only honest if it says whether the rollback was actually
  // tried. A stated-but-unverified rollback is marked as such, so "怎么回滚"
  // never reads as a guarantee it has not earned (design doc §9.4).
  const rollbackTag = rollback ? (rollbackVerified ? '（已预验证可回滚）' : '（回滚未验证）') : ''
  return [
    '【变更汇报】',
    `1. 做了什么：${what || '（未填写）'}`,
    `2. 依据什么：${basis || '（未填写）'}`,
    `3. 怎么回滚：${rollback || '（未填写）'}${rollbackTag}`,
    `4. 验证结果：${verify || '（未填写）'}`,
  ].join('\n')
}
