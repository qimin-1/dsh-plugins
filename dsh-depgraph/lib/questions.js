/**
 * Choice questions (design doc §9.1).
 *
 * The gate can compute *who* is affected; it cannot compute *what the user
 * wants done about it*. This module turns a rehearsed change into the numbered
 * questions §9 asks for, with options derived from the graph itself — the
 * alternatives offered are entities that actually exist right now, not labels
 * invented by a prompt.
 *
 * Pure on purpose: no I/O, no model, no DSH import. `ask()` lives in the
 * service so this half stays testable without a UI, and the same question
 * objects can be rendered in chat when no answerer is available.
 *
 * Every option carries a machine `code` next to its human label. The answer
 * that comes back is a label (the UI knows nothing about codes), so the mapping
 * back to a code — and to whether that code is reversible — happens here.
 */
// The hint guardrails are pure too (applyHint touches no file); this module
// stays free of I/O even though the hints module can persist them.
import { applyHint } from './hints.js'

/** How many nodes get their own question before the rest are summarised. */
export const DEFAULT_QUESTION_LIMIT = 6

/**
 * Situation is the *change type*, not the node: node identity is already half
 * of the decision key (§9.2), so the same agent getting the same kind of
 * question twice is what makes a habit, and a different change never matches.
 */
const OP_SITUATION = {
  remove: '删除实体时',
  repoint: '改指向时',
  unlink: '断开关系时',
  link: '新增关系时',
  add_node: '新增实体时',
}

export function situationFor(changes = []) {
  const ops = [...new Set((changes || []).map(c => c && c.op).filter(Boolean))]
  return OP_SITUATION[ops[0]] || '变更时'
}

/** Endpoints an agent currently binds to, minus the ones this change removes. */
function endpointAlternatives(graph, agentId, removed) {
  const byId = new Map((graph.nodes || []).map(n => [n.id, n]))
  const out = []
  for (const e of graph.edges || []) {
    if (e.from !== agentId) continue
    if (e.type !== 'binds') continue
    if (removed.has(e.to)) continue
    const ep = byId.get(e.to)
    if (ep && ep.type === 'endpoint') out.push(ep)
  }
  return out
}

/**
 * The options for one affected node, most specific first.
 *
 * A `delete` option is the only irreversible one: rebinding, restarting and
 * repointing can all be undone by doing the previous thing again, deleting
 * cannot. That flag is what keeps the delete track on ask-every-time (§9.3).
 */
function optionSet(graph, node, removed) {
  const opts = []
  if (node.type === 'agent') {
    for (const ep of endpointAlternatives(graph, node.id, removed).slice(0, 2)) {
      opts.push({
        code: `rebind:${ep.id}`,
        label: `改绑到 ${ep.name}`,
        description: `把 ${node.name} 的 base_url / 绑定换到 ${ep.name}`,
        irreversible: false,
      })
    }
    opts.push({ code: 'disable', label: '停用该智能体', description: `停掉 ${node.name}，不再调用上游`, irreversible: false })
    opts.push({ code: 'delete', label: '连带删除该智能体', description: `把 ${node.name} 一起删掉，不可回滚`, irreversible: true })
  } else if (node.type === 'tunnel') {
    opts.push({ code: 'rebuild', label: '重建隧道', description: '按新的落地地址改 frpc 并重启', irreversible: false })
    opts.push({ code: 'disable', label: '停用隧道', description: '关掉这条隧道，域名会跟着不可达', irreversible: false })
  } else if (node.type === 'service') {
    opts.push({ code: 'restart', label: '重启/重配服务', description: '改配置后重启，链路恢复', irreversible: false })
  } else if (node.type === 'domain') {
    opts.push({ code: 'repoint', label: '改 DNS / vhost 指向', description: '把域名指到新的落地', irreversible: false })
  } else if (node.type === 'cert') {
    opts.push({ code: 'renew', label: '重新签发证书', description: '签发并安装到同一位置', irreversible: false })
  } else if (node.type === 'endpoint') {
    opts.push({ code: 'repoint', label: '换成其它接入地址', description: '下游改用另一个可用的 URL', irreversible: false })
    opts.push({ code: 'disable', label: '停用该接入点', description: '不再使用这个 URL', irreversible: false })
  }
  // Always offered and always last, so "do nothing" never looks like the
  // recommendation. It still records the risk in the ledger.
  opts.push({ code: 'keep', label: '先不动，记录风险', description: '这次不改它，但把风险记进账本', irreversible: false })
  return opts
}

/**
 * Build the questions for a rehearsed change.
 *
 * @param {object} graph       the graph the rehearsal ran on
 * @param {object[]} changes   the same ops `plan` / `gate` take
 * @param {object} gateResult  the result of `gateChange` (needs `newlyAffected`)
 * @param {object} precedents  `${node}|${situation}` → choice code, from decisions.js
 * @param {object} hints       `${node}|${situation}|${codes}` → laya hint (hints.js);
 *                             optional, and only ever reorders candidates
 * @returns {{questions: object[], meta: object[], situation: string, skipped: number, hinted: number}}
 */
export function buildQuestions(graph, changes, gateResult, precedents = {}, hints = {}) {
  const situation = situationFor(changes)
  const removed = new Set((changes || []).map(c => c && c.id).filter(Boolean))
  const affected = (gateResult && gateResult.newlyAffected) || []
  const limit = DEFAULT_QUESTION_LIMIT

  const questions = []
  const meta = []
  let hinted = 0
  for (const node of affected.slice(0, limit)) {
    const opts = optionSet(graph, node, removed)
    if (!opts.length) continue
    // A choice the user has made before goes first, and its label says why.
    const prior = precedents[`${node.id}|${situation}`]
    let ordered = opts
    if (prior) {
      const i = opts.findIndex(o => o.code === prior)
      if (i > 0) ordered = [opts[i], ...opts.slice(0, i), ...opts.slice(i + 1)]
    }
    // The model may only reorder the candidates, and only after the user's own
    // precedent has been placed: a habit always outranks a guess.
    const hint = hints[`${node.id}|${situation}|${ordered.map(o => o.code).sort().join(',')}`] || null
    let hintNote = ''
    if (hint) {
      // A habit always leads: pass the precedent as pinned-first so no model
      // ordering can displace a choice the user has already made.
      const applied = applyHint(ordered, hint, prior ? [prior] : [])
      ordered = applied.options
      hintNote = applied.note
      if (applied.applied.length) hinted += 1
    }
    const recommended = prior && prior === ordered[0].code
    const labels = ordered.map(o => (recommended && o.code === prior ? `${o.label}（你上次的选择）` : o.label))
    const custom = hint && hint.custom
    const detail = [
      node.action ? `影响：${node.action}` : '',
      node.evidence ? `依据：${node.evidence}` : '',
      node.hard === false ? '这条影响是推断出来的，不是配置里读到的' : '',
      prior ? `你在这个节点上做过同类选择：${prior}` : '',
      hintNote,
      // An interpretation is shown, never applied: the ledger keeps what the
      // user actually typed, and this line is how they correct it.
      custom && custom.code
        ? `上次你写的是「${custom.text || ''}」，模型理解为「${custom.label}」（置信度 ${Number(custom.confidence).toFixed(2)}）；如果理解错了，这次选别的`
        : '',
    ].filter(Boolean).join('\n')
    questions.push({
      id: `depgraph:${node.id}:${situation}`,
      header: `${node.type} · ${node.name}`,
      question: `${node.name}（${node.type}）要怎么办？`,
      detail,
      options: ordered.map((o, i) => ({ label: labels[i], description: o.description })),
    })
    meta.push({
      nodeId: node.id,
      name: node.name,
      type: node.type,
      situation,
      options: ordered.map((o, i) => ({ label: labels[i], code: o.code, irreversible: o.irreversible })),
    })
  }

  return { questions, meta, situation, skipped: Math.max(0, affected.length - questions.length), hinted }
}

/**
 * Map the UI's answer back to decision rows ready for `DecisionStore.record`.
 *
 * Answers arrive as selected labels plus optional free text; anything the user
 * typed is kept verbatim as the choice, because a custom answer is exactly the
 * case where a preset code would lose information.
 */
export function answersToDecisions(meta, answer) {
  const rows = []
  const byId = new Map(((answer && answer.answers) || []).map(a => [a.id, a]))
  for (const m of meta) {
    const qid = `depgraph:${m.nodeId}:${m.situation}`
    const a = byId.get(qid)
    if (!a) continue
    const labels = a.selected || []
    const picked = m.options.filter(o => labels.includes(o.label))
    if (a.custom) {
      rows.push({ node: m.nodeId, situation: m.situation, choice: `custom:${a.custom}`, note: a.custom, irreversible: true })
      continue
    }
    for (const o of picked) {
      rows.push({ node: m.nodeId, situation: m.situation, choice: o.code, note: o.label, irreversible: o.irreversible })
    }
  }
  return rows
}
