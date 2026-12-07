/**
 * The `depgraph` tool: the agent's way into the graph.
 *
 * Eleven actions, deliberately small:
 *   impact  who breaks if this changes (the reason the plugin exists)
 *   plan    rehearse a change before making it: "if I do this, who is hit"
 *   gate    the same rehearsal, judged: pass / warn / block before executing
 *   ask     turn a rehearsed change into numbered choice questions for the user
 *   decide  record how the user chose to handle an affected node (choice memory)
 *   feedback record how a choice turned out; a bad result demotes the convention
 *   classify ask the laya model about the relations the scanner could not prove
 *   query   find entities / read one entity with its relations
 *   scan    rebuild the graph from the real machine
 *   diff    what changed since the previous scan
 *   events  the structured, idempotent change-event feed (Depgraph Source)
 *
 * `impact` never merges guesses into facts: the hard list and the guessed list
 * come back separately, so the model cannot silently trust a port guess.
 * `plan` works on a copy of the graph and never writes anything.
 * `gate` is laya: deterministic verdicts only, and it never executes anything.
 * `ask` raises real questions when the host has an answerer, and hands the
 * questions back when it does not, so the caller can render them in chat.
 */
import { impact, formatImpact, formatDiff, actionFor, diff } from './impact.js'
import { simulate, formatPlan, CHANGE_OPS } from './simulate.js'
import { gateChange, renderReport, freshness } from './gate.js'
import { EVENT_TYPES, EVENT_SEVERITIES } from './events.js'

const ACTIONS = ['impact', 'plan', 'gate', 'ask', 'decide', 'feedback', 'classify', 'query', 'scan', 'diff', 'events']

function text(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
}

function nodeBrief(node) {
  return {
    id: node.id,
    type: node.type,
    name: node.name,
    degree: node.degree,
    ...(node.attrs?.ports ? { ports: node.attrs.ports } : {}),
    ...(node.attrs?.status ? { status: node.attrs.status } : {}),
  }
}

function relations(graph, id) {
  const byId = new Map((graph.nodes || []).map(n => [n.id, n]))
  const out = []
  const inn = []
  for (const e of graph.edges || []) {
    if (e.from === id) {
      const to = byId.get(e.to)
      if (to) out.push({ type: e.type, hard: e.hard, to: to.name, toType: to.type, evidence: e.evidence })
    }
    if (e.to === id) {
      const from = byId.get(e.from)
      if (from) inn.push({ type: e.type, hard: e.hard, from: from.name, fromType: from.type, evidence: e.evidence })
    }
  }
  return { out, in: inn }
}

export function createDepgraphTool(service, config = {}) {
  return {
    name: 'depgraph',
    description:
      'Dependency graph of this user\'s real estate (servers, services, tunnels, domains, agents and what binds to what). ' +
      'It is produced by scanning the machine, not by memory, so it can be rebuilt at any time and never goes stale silently. ' +
      'HARD RULE: before changing anything that touches a port, a tunnel, a relay/upstream, a domain, a certificate or an agent binding, ' +
      'call action=impact first with the entity you are about to change, and handle every item in the "hard" list before you finish. ' +
      'When the change is decided, run action=gate with the same ops: verdict block means stop and report, warn means proceed only after handling each finding, pass means go. ' +
      'When several nodes need the user\'s call, run action=ask with the same ops so the questions carry real alternatives taken from the graph; ' +
      'if it reports asked=false (no answerer in this host) render those questions in chat yourself and record the answers with action=decide so the same question is not asked twice. ' +
      'Then call action=scan once so the graph reflects reality again, and report with the four fixed items (what / basis / rollback / verification). ' +
      'Actions: impact = what depends on a node (id required; direction down|up|both, depth 1-12) — returns hard effects and guessed effects separately; ' +
      'plan = rehearse a change on a COPY of the graph before making it (changes: array of ops, see below) — returns who would newly break, what would break structurally, the risk, plus per-step verify/rollback suggestions and a deterministic handling order; nothing is written; ' +
      'gate = the same rehearsal with a verdict (pass|warn|block) plus which affected nodes already have a user convention, and a stale-graph warning when the snapshot is old; never executes anything; ' +
      'ask = turn that rehearsal into numbered CHOICE QUESTIONS for the user (changes: same ops as gate) — when the host can ask, the user is asked now and every answer is recorded automatically; when it cannot, the questions come back so you can render them in chat; ' +
      'decide = append one user choice to the choice ledger (node, situation, choice, optional note) — returns precedent and whether a convention just formed; ' +
      'feedback = record how a choice turned out (node, situation, choice, outcome ok|bad) — a bad outcome suspends the matching convention (result-based demotion), a later ok rehabilitates it; demotion only, never executes anything; ' +
      'classify = ask the laya model about the relations the scanner could not prove (the soft edges) — returns a second opinion with a confidence per relation; ' +
      'accepted rows are guesses, not facts, and are never written into the graph; ' +
      'query = find nodes (q text, type filter, or id for one node with its relations); ' +
      'scan = re-scan the machine (and the ssh hosts that answer) now, read-only, and get the diff + the gate audit; ' +
      'diff = what changed since the previous scan; ' +
      'events = the structured change-event feed (Depgraph Source): idempotent events with event_id / event_type / logical_node_id / graph_revision / severity / evidence / recommended_action, filterable by event_type, severity, node, since, limit. OBSERVE mode: events are candidates for an orchestrator to turn into work, never an order to execute — this plugin still never writes reality. ' +
      'Every structural return carries graph_revision (a stable content hash of the snapshot) so a caller can bind a plan to the exact graph it was computed on; plan/gate also return touches {writes, reads} = the logical node ids a real executor would lock. ' +
      `plan ops: ${CHANGE_OPS.join(' | ')} — ` +
      '{op:"remove", id} takes an entity away; ' +
      '{op:"repoint", id, to} changes where a tunnel/domain/upstream points; ' +
      '{op:"link", from, to, type} adds a relation; {op:"unlink", from, to, type} drops one; ' +
      '{op:"add_node", id, type, name} introduces something planned. ' +
      'Never store or request secret values: the graph only records names, paths and host:ports.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
        id: { type: 'string', description: 'Node id (impact / query). Get ids from query or from the injected status block.' },
        q: { type: 'string', description: 'For query: substring match on name or id.' },
        type: { type: 'string', description: 'For query: filter by node type (host, service, port, tunnel, relay, domain, endpoint, agent, cert, keyref).' },
        direction: { type: 'string', enum: ['down', 'up', 'both'], description: 'For impact: down = who depends on it (default), up = what it depends on.' },
        depth: { type: 'integer', description: 'For impact/query/plan: traversal depth, default 6, max 12.' },
        limit: { type: 'integer', description: 'For query: max rows, default 30, max 200.' },
        changes: {
          type: 'array',
          description: 'For plan: the changes to rehearse, in order.',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: CHANGE_OPS },
              id: { type: 'string', description: 'remove / repoint: the entity being changed, or add_node: the new id.' },
              to: { type: 'string', description: 'repoint / link / unlink: the other end.' },
              from: { type: 'string', description: 'link / unlink: the source entity.' },
              type: { type: 'string', description: 'link / unlink / add_node: relation or node type.' },
              name: { type: 'string', description: 'add_node: display name.' },
              hard: { type: 'boolean', description: 'link / repoint: whether the new relation is a fact (default true).' },
            },
            required: ['op'],
            additionalProperties: false,
          },
        },
        remote: { type: 'boolean', description: 'For scan: also scan the ssh hosts (default true; false scans this machine only).' },
        node: { type: 'string', description: 'For decide: the node id the choice is about.' },
        situation: { type: 'string', description: 'For decide: the situation type, e.g. "cert-expiring", "rebind-upstream", "broken-link". Exact matching, keep it stable.' },
        choice: { type: 'string', description: 'For decide: what the user chose, e.g. "renew-and-install", "rebind", "disable".' },
        note: { type: 'string', description: 'For decide: optional free text from the user.' },
        irreversible: { type: 'boolean', description: 'For decide: set true when the choice cannot be undone (delete/rebuild/destroy). Such a choice never becomes a convention. Omit to let the situation name decide conservatively.' },
        outcome: { type: 'string', enum: ['ok', 'bad'], description: 'For feedback: how the choice turned out. bad suspends the matching convention; ok rehabilitates it.' },
        event_type: { type: 'string', enum: EVENT_TYPES, description: 'For events: filter to one event type.' },
        severity: { type: 'string', enum: EVENT_SEVERITIES, description: 'For events: filter to one severity (critical | warning | info).' },
        since: { type: 'integer', description: 'For events: only events observed at or after this epoch-ms timestamp.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => text(value),
    },
    async execute(args) {
      const a = args && typeof args === 'object' ? args : {}
      const action = String(a.action || '').trim()
      const graph = service.graph()

      // The agent is working: start the classifier now and push its idle
      // deadline out, so a question later in this turn finds it already
      // loaded. No-op unless the warm worker is on, and never awaited.
      try { service.touchLaya() } catch { /* warming is an optimization */ }

      if (action === 'scan') {
        const result = await service.scan({ remote: a.remote !== false })
        if (!result.ok) return { success: false, error: result.error }
        return {
          success: true,
          duration_ms: result.durationMs,
          nodes: result.graph.stats.nodes,
          edges: result.graph.stats.edges,
          hosts: result.graph.stats.hosts,
          remote_scanned: result.graph.stats.remoteScanned,
          revision: result.revision,
          diff: result.summary,
          audit: result.audit ? { verdict: result.audit.verdict, counts: result.audit.counts, findings: result.audit.findings.slice(0, 12) } : null,
          events: result.events || null,
          warnings: result.graph.stats.warnings.slice(0, 8),
          remote: (result.state?.remoteStatus || []).map(r => ({ host: r.alias, status: r.status })),
        }
      }

      if (action === 'events') {
        const list = service.events({ type: a.event_type, severity: a.severity, node: a.node, since: a.since, limit: a.limit })
        const summary = service.eventSummary()
        return {
          success: true,
          revision: summary.revision,
          total_in_feed: summary.total,
          counts: { critical: summary.critical, warning: summary.warning, info: summary.info },
          shown: list.length,
          events: list,
          note: 'observe 模式：这些是结构化候选事件（供上层编排转成工单），本插件不会据此自动执行任何变更',
        }
      }

      if (!graph) {
        return {
          success: false,
          error: 'the graph has not been built yet - call action=scan once, then retry',
        }
      }

      if (action === 'diff') {
        const snapshot = service.store.snapshot()
        const delta = snapshot ? diff(snapshot, graph) : { first: true, added: [], removed: [], changed: [], edgesAdded: [], edgesRemoved: [], total: 0 }
        return {
          success: true,
          text: formatDiff(delta),
          added: delta.added,
          removed: delta.removed,
          changed: delta.changed,
          edges_added: delta.edgesAdded.length,
          edges_removed: delta.edgesRemoved.length,
          revision: graph.revision,
          last_scan_at: service.store.meta().lastScanAt || 0,
        }
      }

      if (action === 'impact') {
        const id = String(a.id || '').trim()
        if (!id) return { success: false, error: 'impact needs id (use query to find it)' }
        const result = impact(graph, id, { direction: a.direction, depth: a.depth })
        if (!result.ok) return { success: false, error: result.error }
        const fresh = freshness(service.store.meta().lastScanAt || graph.scanAt)
        return {
          success: true,
          summary: result.summary,
          risk: result.risk,
          target: result.target,
          hard_effects: result.down.hard.map(n => ({ type: n.type, name: n.name, action: n.action, evidence: n.evidence })),
          guessed_effects: result.down.guessed.map(n => ({ type: n.type, name: n.name, evidence: n.evidence })),
          depends_on: result.up.hard.map(n => ({ type: n.type, name: n.name })),
          stale: fresh.stale,
          graph_age_ms: fresh.ageMs,
          revision: graph.revision,
          rendered: formatImpact(result) + (fresh.stale ? `\n注意：图谱已 ${Math.round(fresh.ageHours)} 小时未扫描，结论基于旧快照，建议先 action=scan。` : ''),
        }
      }

      if (action === 'plan') {
        const changes = Array.isArray(a.changes) ? a.changes : []
        if (!changes.length) {
          return { success: false, error: `plan needs changes: [${CHANGE_OPS.map(o => `{op:"${o}"}`).join(', ')}]` }
        }
        const result = simulate(graph, changes, { depth: a.depth })
        if (!result.ok) return { success: false, error: result.error, rejected: result.rejected }
        return {
          success: true,
          summary: result.summary,
          risk: result.risk,
          applied: result.applied.map(x => x.note),
          rejected: result.rejected,
          newly_affected: result.newlyAffected.map(n => ({
            type: n.type, name: n.name, hard: n.hard, action: n.action, via: n.via, evidence: n.evidence,
          })),
          no_longer_affected: result.noLongerAffected.map(n => ({ type: n.type, name: n.name })),
          breaks: result.breaks.slice(0, 20),
          steps: result.steps,
          handling_order: result.handlingOrder,
          touches: result.touches,
          revision: graph.revision,
          rendered: formatPlan(result),
        }
      }

      if (action === 'gate') {
        const changes = Array.isArray(a.changes) ? a.changes : []
        if (!changes.length) {
          return { success: false, error: `gate needs changes: [${CHANGE_OPS.map(o => `{op:"${o}"}`).join(', ')}]` }
        }
        const result = gateChange(graph, changes, {
          depth: a.depth,
          config: service.config.gate,
          conventions: service.decisions.conventionMap(),
          scannedAt: service.store.meta().lastScanAt || graph.scanAt,
        })
        if (!result.ok) {
          return { success: false, verdict: 'block', error: result.findings?.[0]?.message || result.error || '预演失败' }
        }
        return {
          success: true,
          verdict: result.verdict,
          risk: result.risk,
          summary: result.summary,
          findings: result.findings,
          newly_affected: (result.newlyAffected || []).map(n => ({ type: n.type, name: n.name, hard: n.hard, action: n.action })),
          covered_by_convention: result.coveredByConvention,
          stale: result.stale,
          graph_age_ms: result.graphAgeMs,
          touches: result.touches,
          revision: graph.revision,
          rehearsal: result.rehearsal,
          note: result.verdict === 'block'
            ? '闸门判拦截：不要执行，把 findings 汇报给用户拍板'
            : result.verdict === 'warn'
              ? '闸门判警告：可执行，但先逐条处理 findings'
              : '闸门放行',
        }
      }

      if (action === 'ask') {
        const changes = Array.isArray(a.changes) ? a.changes : []
        if (!changes.length) {
          return { success: false, error: `ask needs changes: [${CHANGE_OPS.map(o => `{op:"${o}"}`).join(', ')}]` }
        }
        // The host calls execute(params, exec) and exec carries the live agent
        // and abort signal. Reading it positionally keeps the public signature
        // one-argument, which is what the rest of this file assumes.
        const call = arguments.length > 1 ? arguments[1] : undefined
        const agent = call && call.agent ? call.agent : undefined
        const result = await service.ask(changes, {
          depth: a.depth,
          ...(agent ? { agent } : {}),
          ...(call && call.signal ? { signal: call.signal } : {}),
        })
        if (!result.ok) return { success: false, error: result.reason, questions: result.questions || [] }
        return {
          success: true,
          asked: result.asked,
          situation: result.situation,
          verdict: result.verdict,
          questions: result.questions,
          hinted: result.hinted || 0,
          answers: result.answers || [],
          decisions: result.decisions,
          note: result.asked
            ? '用户已回答，选择已记账；同一情境连续 3 次相同即升为惯例（删除/自定义类永不升）'
            : result.reason,
        }
      }

      if (action === 'decide') {
        const node = String(a.node || '').trim()
        const situation = String(a.situation || '').trim()
        const choice = String(a.choice || '').trim()
        if (!node || !situation || !choice) {
          return { success: false, error: 'decide needs node + situation + choice' }
        }
        try {
          const { row, precedent, promoted } = service.decisions.record({
            node, situation, choice, note: a.note || '', source: 'agent',
            ...(typeof a.irreversible === 'boolean' ? { irreversible: a.irreversible } : {}),
          })
          return {
            success: true,
            recorded: row,
            precedent: precedent ? { choice: precedent.choice, run: precedent.run, irreversible: precedent.irreversible } : null,
            convention_promoted: promoted,
            report_template: renderReport({}),
            note: promoted
              ? '同情境已连续 3 次相同选择，升级为惯例：以后这类可回滚操作可直接按惯例执行并汇报'
              : precedent?.irreversible
                ? '删除/重建类情境永远每次询问，不会升级惯例'
                : `已记录（同情境连续 ${precedent?.run || 1} 次，满 3 次升惯例）`,
          }
        } catch (error) {
          return { success: false, error: error.message }
        }
      }

      if (action === 'feedback') {
        const node = String(a.node || '').trim()
        const situation = String(a.situation || '').trim()
        const choice = String(a.choice || '').trim()
        const outcome = String(a.outcome || '').trim()
        if (!node || !situation || !choice) {
          return { success: false, error: 'feedback needs node + situation + choice (the choice the convention covers)' }
        }
        if (outcome !== 'ok' && outcome !== 'bad') {
          return { success: false, error: "feedback needs outcome: 'ok' or 'bad'" }
        }
        try {
          const { row, health, suspended } = service.decisions.recordOutcome({ node, situation, choice, outcome, note: a.note || '' })
          return {
            success: true,
            recorded: row,
            health,
            convention_suspended: suspended,
            note: suspended
              ? '已记录坏结果：覆盖该选择的惯例被降级（暂停照办），直到出现一次 ok 结果或用户改选'
              : outcome === 'ok'
                ? '已记录好结果：若有被降级的惯例，现已恢复'
                : '已记录结果',
          }
        } catch (error) {
          return { success: false, error: error.message }
        }
      }

      if (action === 'classify') {
        const result = await service.classify(graph)
        if (!result.ok) {
          return {
            success: false,
            error: result.reason,
            note: '模型不可用不是故障：残余关系保持未解析，不写进图谱',
          }
        }
        return {
          success: true,
          model: result.model,
          total: result.total,
          load_ms: result.loadMs || 0,
          accepted: result.accepted,
          unresolved: result.unresolved,
          note: 'accepted 是模型猜测（guess），不是事实；要采纳请用 declared 层显式声明',
        }
      }

      if (action === 'query') {
        const id = String(a.id || '').trim()
        if (id) {
          const node = (graph.nodes || []).find(n => n.id === id)
          if (!node) return { success: false, error: `no node with id=${id}` }
          return {
            success: true,
            node: { ...node, action: actionFor(node.type) },
            relations: relations(graph, node.id),
            revision: graph.revision,
          }
        }
        const q = String(a.q || '').trim().toLowerCase()
        const type = String(a.type || '').trim()
        const limit = Math.max(1, Math.min(200, Number(a.limit) || 30))
        let rows = graph.nodes || []
        if (type) rows = rows.filter(n => n.type === type)
        if (q) rows = rows.filter(n => n.name.toLowerCase().includes(q) || n.id.toLowerCase().includes(q))
        return {
          success: true,
          total: rows.length,
          shown: Math.min(rows.length, limit),
          nodes: rows.slice(0, limit).map(nodeBrief),
          stats: graph.stats.byType,
          isolated: (graph.stats.isolated || []).slice(0, 20),
          revision: graph.revision,
          hint: 'pass id=<node id> to get one node with its relations, or action=impact to see what it drags along',
        }
      }

      return { success: false, error: `unknown action: ${action} (expected ${ACTIONS.join('/')})` }
    },
  }
}
