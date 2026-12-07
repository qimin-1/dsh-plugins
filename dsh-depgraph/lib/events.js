/**
 * Structured change events — the Depgraph Source contract (butler design §9.1).
 *
 * depgraph itself never executes anything. This module turns what a scan already
 * proved (the diff + the deterministic audit + freshness) into a durable,
 * idempotent stream of structured events an orchestrator can subscribe to and
 * turn into Tickets. Each event carries a stable id, the logical node it is
 * about, the graph revision it was observed on, a severity, evidence and a
 * recommended action — never a secret value, never an instruction to write.
 *
 * Pure derivation: deriveEvents() takes the scan outputs and returns events;
 * persistence and dedup live in the store, emission in the service. Nothing here
 * reads the wall clock beyond the explicit `now` passed in, so the same inputs
 * always produce the same events (defensive pattern: correctness from explicit
 * state, not from where a callback lands).
 */
import { createHash } from 'node:crypto'
import { graphRevision } from './graph.js'
import { actionFor } from './impact.js'
import { looksSecret } from './collect.js'

export const EVENT_SEVERITIES = ['critical', 'warning', 'info']

export const EVENT_TYPES = [
  'cert_expiring', 'dangling_ref', 'port_conflict', 'hard_link_broken',
  'config_drift', 'graph_stale', 'scan_failed',
  'entity_added', 'entity_removed', 'entity_changed',
  'relation_added', 'relation_removed',
]

// The gate already names these conditions; the event stream is the
// machine-readable face of the same deterministic findings.
const RULE_TO_TYPE = {
  'cert-expiring': 'cert_expiring',
  'dangling-ref': 'dangling_ref',
  'port-conflict': 'port_conflict',
  'broken-link': 'hard_link_broken',
  'drift': 'config_drift',
  'stale-graph': 'graph_stale',
}

const LEVEL_TO_SEVERITY = { block: 'critical', warn: 'warning', record: 'info' }
const SEV_RANK = { critical: 3, warning: 2, info: 1 }

const RECOMMENDED = {
  cert_expiring: 'renew_certificate',
  dangling_ref: 'fix_declared_reference',
  port_conflict: 'resolve_port_conflict',
  hard_link_broken: 'restore_or_rebind',
  config_drift: 'review_drift',
  graph_stale: 'rescan',
  scan_failed: 'fix_scan',
  entity_added: 'confirm_new_entity',
  entity_removed: 'confirm_removal',
  entity_changed: 'review_change',
  relation_added: 'review_new_relation',
  relation_removed: 'review_removed_relation',
}

export function recommendedAction(type, nodeType) {
  return RECOMMENDED[type] || (nodeType ? actionFor(nodeType) : 'review')
}

function sha(s) { return createHash('sha256').update(s).digest('hex') }

/** Stable id: same source + logical object + type + change digest → same id. */
export function eventId(source, nodeId, type, digest) {
  return sha(`${source}|${nodeId}|${type}|${digest}`).slice(0, 24)
}

/** Evidence must never carry a secret value (butler design §16.1). */
function safeEvidence(list) {
  const out = []
  for (const v of Array.isArray(list) ? list : [list]) {
    const s = typeof v === 'string' ? v.trim() : ''
    if (!s) continue
    if (looksSecret(s)) { out.push('[已屏蔽疑似密钥]'); continue }
    // A secret can be embedded in a sentence (a config line quoted as evidence).
    // The whole-string predicate would miss it, so mask any key-shaped token
    // while keeping the rest of the message readable.
    const masked = s.split(/(\s+)/).map(tok => (looksSecret(tok) ? '[已屏蔽疑似密钥]' : tok)).join('')
    out.push(masked.slice(0, 400))
  }
  return out.slice(0, 6)
}

function makeEvent({ type, nodeId = '', nodeType = '', severity, digest, evidence, revision, now, title }) {
  return {
    event_id: eventId('depgraph', nodeId, type, digest),
    event_type: type,
    logical_node_id: nodeId,
    graph_revision: revision,
    observed_at: now,
    severity,
    evidence: safeEvidence(evidence),
    recommended_action: recommendedAction(type, nodeType),
    source: 'depgraph',
    title: title || type,
  }
}

/**
 * Derive the events one scan produced. Pure: graph + diff + audit + freshness +
 * meta in, events out. Dedup within the batch by event_id; the store dedups
 * across scans. Capped so a single noisy scan cannot flood the feed.
 */
export function deriveEvents({ graph, delta = null, audit = null, fresh = null, meta = null, now = Date.now() } = {}) {
  if (!graph) return []
  const revision = graph.revision || graphRevision(graph)
  const byId = new Map((graph.nodes || []).map(n => [n.id, n]))
  const events = []
  const seen = new Set()
  const push = e => { if (!seen.has(e.event_id)) { seen.add(e.event_id); events.push(e) } }

  // 1. Deterministic audit findings → events (the conditions the gate proved).
  for (const f of audit?.findings || []) {
    const type = RULE_TO_TYPE[f.rule]
    if (!type) continue
    const node = f.nodeId ? byId.get(f.nodeId) : null
    push(makeEvent({
      type,
      nodeId: f.nodeId || '',
      nodeType: node?.type || '',
      severity: LEVEL_TO_SEVERITY[f.level] || 'info',
      digest: f.message,
      evidence: [f.message],
      revision, now,
      title: f.message,
    }))
  }

  // 2. Structural diff → entity / relation events (what changed since last scan).
  if (delta && !delta.first) {
    for (const n of delta.added || []) {
      push(makeEvent({ type: 'entity_added', nodeId: n.id, nodeType: n.type, severity: 'info', digest: `${n.id}|${n.type}`, evidence: [`新增实体 ${n.name}（${n.type}）`], revision, now, title: `新增 ${n.name}` }))
    }
    for (const n of delta.removed || []) {
      push(makeEvent({ type: 'entity_removed', nodeId: n.id, nodeType: n.type, severity: 'warning', digest: `${n.id}|${n.type}`, evidence: [`实体消失 ${n.name}（${n.type}）`], revision, now, title: `消失 ${n.name}` }))
    }
    for (const n of delta.changed || []) {
      const keys = (n.changes || []).map(c => c.key).join(',')
      push(makeEvent({ type: 'entity_changed', nodeId: n.id, nodeType: n.type, severity: 'info', digest: `${n.id}|${keys}`, evidence: [`属性变更 ${n.name}：${keys}`], revision, now, title: `变更 ${n.name}` }))
    }
    for (const e of delta.edgesAdded || []) {
      push(makeEvent({ type: 'relation_added', nodeId: e.key, severity: 'info', digest: e.key, evidence: [`新增关系 ${e.key}（${e.hard ? '硬事实' : '推断'}）`], revision, now, title: `新关系 ${e.type}` }))
    }
    for (const e of delta.edgesRemoved || []) {
      push(makeEvent({ type: 'relation_removed', nodeId: e.key, severity: e.hard ? 'warning' : 'info', digest: e.key, evidence: [`关系断开 ${e.key}（${e.hard ? '硬事实' : '推断'}）`], revision, now, title: `断关系 ${e.type}` }))
    }
  }

  // 3. Freshness → a stale event when the audit did not already raise one. The
  // digest is stable while stale, so an ongoing stale state is one event, not
  // one per scan.
  if (fresh?.stale && !events.some(e => e.event_type === 'graph_stale')) {
    push(makeEvent({ type: 'graph_stale', severity: 'info', digest: 'stale', evidence: [`图谱已 ${Math.round(fresh.ageHours || 0)} 小时未扫描（阈值 ${fresh.staleHours || 24}h）`], revision, now, title: '图谱偏旧' }))
  }

  // 4. Scan failure → critical: the scan itself could not complete.
  if (meta?.lastError) {
    push(makeEvent({ type: 'scan_failed', severity: 'critical', digest: meta.lastError, evidence: [meta.lastError], revision, now, title: '扫描失败' }))
  }

  return events
    .sort((a, b) => (SEV_RANK[b.severity] || 0) - (SEV_RANK[a.severity] || 0))
    .slice(0, 200)
}

/** Read-side filter for the tool / route. Newest first, bounded. */
export function filterEvents(list, { type, severity, node, since, limit } = {}) {
  let rows = Array.isArray(list) ? list : []
  if (type) rows = rows.filter(e => e.event_type === type)
  if (severity) rows = rows.filter(e => e.severity === severity)
  if (node) rows = rows.filter(e => String(e.logical_node_id || '').includes(node))
  if (since) rows = rows.filter(e => (e.observed_at || 0) >= Number(since))
  rows = rows.slice().sort((a, b) => (b.observed_at || 0) - (a.observed_at || 0))
  const lim = Math.max(1, Math.min(500, Number(limit) || 100))
  return rows.slice(0, lim)
}

/** Severity counts for the page badge / status block. */
export function eventCounts(list) {
  const rows = Array.isArray(list) ? list : []
  const counts = { critical: 0, warning: 0, info: 0, total: rows.length }
  for (const e of rows) if (counts[e.severity] !== undefined) counts[e.severity] += 1
  return counts
}