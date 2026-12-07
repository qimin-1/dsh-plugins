/**
 * The injected status block.
 *
 * This is the "hard rule" half of the design: a section that sits in the system
 * prompt every round, so the agent does not have to remember the sandbox exists.
 * It is deliberately small — counts, the last diff, the breaks, and the rule.
 */
function ago(ts, now = Date.now()) {
  if (!ts) return '从未'
  const min = Math.round((now - ts) / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} 小时前`
  return `${Math.round(h / 24)} 天前`
}

export function buildStatusBlock(store, config = {}) {
  const graph = store.graph()
  const meta = store.meta()
  if (!graph) {
    return [
      '【Dependency sandbox】graph not built yet.',
      'Before changing a port, tunnel, relay/upstream, domain, certificate or agent binding, call depgraph(action="scan") once to build it, then depgraph(action="impact", id=…) before you touch anything.',
    ].join('\n')
  }
  const stats = graph.stats || {}
  const byType = stats.byType || {}
  const typeLine = Object.entries(byType)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${v}`)
    .join(', ')
  const lines = [
    '【Dependency sandbox】facts scanned from the real machine, never hand-maintained.',
    `Last scan: ${ago(meta.lastScanAt)} · nodes ${stats.nodes || 0} · relations ${stats.edges || 0} (hard ${stats.hard || 0} / guessed ${stats.guessed || 0})`,
    `Types: ${typeLine || '(empty)'}`,
  ]

  // Freshness: the graph must never go stale silently. A verdict computed on an
  // old snapshot is advisory, so say so before the agent trusts impact/gate.
  const staleHours = Number(config.gate?.staleHours) || 24
  if (meta.lastScanAt) {
    const ageH = (Date.now() - meta.lastScanAt) / 3600_000
    if (ageH > staleHours) {
      lines.push(`⚠ 图谱已 ${Math.round(ageH)} 小时未扫描（阈值 ${staleHours}h）：影响/闸门判定基于旧快照，改动前先 depgraph(action="scan")。`)
    }
  }

  if ((stats.hosts || 0) > 1) {
    // The counts describe the fleet as drawn, so a host-list leftover that never
    // earned a node is not counted here either: it is a record, not an outage.
    // `online` is still what the scan budget is measured against.
    const online = stats.online || []
    const offline = stats.offline || []
    const sleepy = stats.intermittentOffline || []
    const scanned = Number(stats.remoteScanned) || 0
    const overBudget = Math.max(0, online.length - scanned)
    const parts = [`Hosts: ${stats.hosts}`, `scanned remotely ${scanned}`]
    if (overBudget) parts.push(`连上但没扫 ${overBudget}`)
    if (offline.length) {
      parts.push(`连不上 ${offline.length}（${offline.slice(0, 6).join(', ')}${offline.length > 6 ? ` …+${offline.length - 6}` : ''}）`)
    }
    // Not a fault list: these are machines that are off on purpose.
    if (sleepy.length) parts.push(`会关机 ${sleepy.length}（${sleepy.slice(0, 4).join(', ')}）`)
    lines.push(parts.join(' · '))
  }

  const warnings = (stats.warnings || []).slice(0, Number(config.maxWarnings) || 4)
  if (warnings.length) {
    lines.push('Breaks:')
    for (const w of warnings) lines.push(`  - ${w}`)
  }

  // laya: the last scan's deterministic audit, verdict first. Records are kept
  // out of the prompt (they would only add noise); blocks and warnings are not.
  const audit = meta.lastAudit
  if (audit && Array.isArray(audit.findings) && audit.findings.length) {
    const loud = audit.findings.filter(f => f.level === 'block' || f.level === 'warn').slice(0, 4)
    if (loud.length) {
      lines.push(`laya 审计（${audit.verdict}）：`)
      for (const f of loud) lines.push(`  - [${f.level}] ${f.message}`)
    }
  }

  // Structured event feed (butler design §9.1): the machine-readable candidates
  // an orchestrator could turn into work. Surfaced as counts + the revision the
  // agent is reasoning on; observe mode, never an order to execute.
  try {
    const evts = store.events ? store.events() : []
    if (evts.length) {
      const crit = evts.filter(e => e.severity === 'critical').length
      const warn = evts.filter(e => e.severity === 'warning').length
      lines.push(`事件源（observe，候选不自动执行）：共 ${evts.length} 条${crit ? ` · 严重 ${crit}` : ''}${warn ? ` · 警告 ${warn}` : ''}；详情 depgraph(action="events")。图谱 revision=${graph.revision || meta.revision || '未知'}`)
    }
  } catch { /* the feed is optional; a torn file must not break the prompt */ }

  // Choice memory: only the conventions matter in the prompt — they are the
  // decisions the user already let the system repeat without asking.
  try {
    const conventions = store.conventions ? store.conventions() : []
    if (conventions.length) {
      lines.push(`惯例（已授权可重复执行，仅限可回滚；删除/重建永远先问）：`)
      for (const c of conventions.slice(0, 4)) lines.push(`  - ${c.node} · ${c.situation} → ${c.choice}（连续 ${c.run} 次）`)
    }
    // Demoted conventions: a bad outcome suspended them, so they must NOT be
    // followed silently — the agent re-confirms until a good result restores them.
    const suspended = store.suspended ? store.suspended() : []
    if (suspended.length) {
      lines.push(`已降级惯例 ${suspended.length} 条（照办出过坏结果，暂停自动照办，需重新确认）：`)
      for (const c of suspended.slice(0, 3)) lines.push(`  - ${c.node} · ${c.situation} → ${c.choice}`)
    }
  } catch { /* the ledger is optional; a torn file must not break the prompt */ }

  const isolated = (stats.isolated || []).slice(0, Number(config.maxIsolated) || 4)
  if (isolated.length) {
    lines.push(`Isolated (no relations, likely missing a declared link): ${isolated.join(', ')}${(stats.isolated || []).length > isolated.length ? ` …(+${stats.isolated.length - isolated.length})` : ''}`)
  }

  lines.push(
    'HARD RULE: any change touching a port, tunnel, relay/upstream, domain, certificate or agent binding starts with ' +
    'depgraph(action="impact", id=<entity>) — handle every item in hard_effects, confirm guessed_effects with the user if it matters, ' +
    'then run depgraph(action="gate", changes=[...]) before executing: verdict block means stop and report, warn means handle each finding first; ' +
    'record the user\'s choice with depgraph(action="decide", node, situation, choice) so the same question is not asked twice; ' +
    'after verifying the outcome, record it with depgraph(action="feedback", node, situation, choice, outcome="ok"|"bad") — a bad result demotes the convention so it is not blindly repeated; ' +
    'finish with depgraph(action="scan") so the graph matches reality again, and report the four fixed items (what / basis / rollback / verification).',
  )
  return lines.join('\n')
}
