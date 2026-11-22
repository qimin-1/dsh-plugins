/**
 * Pre-publish validation (design doc security red line + §scan).
 *
 * The collectors already sanitise at ingestion (collect.js drops userinfo,
 * masks key-shaped path segments, keeps keyRef metadata only). This is the
 * *final* gate before a graph is written to disk and handed to the page and the
 * model: defence in depth, so a future collector bug cannot leak a secret into
 * graph.json — which is treated as sensitive and is injected into the prompt.
 *
 * Two pure functions, no IO:
 *   validateGraph(graph)  → { ok, issues, counts, secretHits }
 *   redactGraph(graph)    → a shallow clone with secret-looking values masked
 *
 * `ok` is false only when something looks like a credential (block). Structural
 * problems (dangling edge, duplicate id, missing field) are warn-level: they do
 * not stop a publish, but they are surfaced so the gate can report them.
 *
 * IMPORTANT — the credential predicate here is deliberately STRICTER than
 * collect.js's looksSecret. looksSecret is applied at ingestion to a narrow set
 * of extracted candidate values (binding URLs, model names), where any long
 * key-charset string is suspicious. Applying that same broad rule to graph
 * names and attributes false-positives on legitimate identifiers: a domain like
 * `hermes-agent.nousresearch.com`, a service like `snap.mesa-2404.component-monitor`,
 * or a config path are all long strings of letters/digits/dots/slashes — and
 * masking them would corrupt the real graph. So a credential here means either a
 * known key prefix, or an *opaque token*: a long run of base64url characters
 * with NO dots and NO slashes (dots ⇒ domain name, slashes ⇒ path), mixing
 * letters and digits. Node ids are never scanned or masked (structural).
 */

const KEYISH_PREFIX = ['sk-', 'sk_', 'pk-', 'pk_', 'ck-', 'ak-', 'ghp_', 'gho_', 'xoxb-', 'bearer ']
const MASK = '〔已屏蔽：疑似密钥〕'

/**
 * Whether a string looks like an actual credential, not a domain/path/name.
 * Key prefixes win outright; otherwise the value must be an opaque base64url-ish
 * token (≥28 chars, no `://`, no dot, no slash, both letters and digits).
 */
export function looksLikeCredential(value) {
  if (typeof value !== 'string') return false
  const v = value.trim()
  if (!v) return false
  const lower = v.toLowerCase()
  for (const p of KEYISH_PREFIX) if (lower.startsWith(p)) return true
  if (v.length < 28 || v.includes('://')) return false
  // No dot (domain) and no slash (path): those are identifiers, not secrets.
  if (!/^[A-Za-z0-9_+=-]+$/.test(v)) return false
  if (!/[A-Za-z]/.test(v) || !/[0-9]/.test(v)) return false
  return true
}

function isSecretString(v) {
  return looksLikeCredential(v)
}

/**
 * Validate a graph about to be published. Pure: graph in, findings out.
 * Levels mirror the gate (block / warn) so findings can be merged into an audit.
 */
export function validateGraph(graph) {
  const issues = []
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const edges = Array.isArray(graph?.edges) ? graph.edges : []
  const ids = new Set()

  for (const n of nodes) {
    if (!n || typeof n !== 'object') {
      issues.push({ level: 'warn', rule: 'bad-node', message: '存在非法节点（非对象）', nodeId: '' })
      continue
    }
    const label = n.id || n.name || n.type || '?'
    if (!n.id) {
      issues.push({ level: 'warn', rule: 'missing-id', message: `节点缺少 id（${n.name || n.type || '?'}）`, nodeId: '' })
    } else if (ids.has(n.id)) {
      issues.push({ level: 'warn', rule: 'duplicate-id', message: `节点 id 重复：${n.id}`, nodeId: n.id })
    } else {
      ids.add(n.id)
    }
    if (!n.type) {
      issues.push({ level: 'warn', rule: 'missing-type', message: `节点 ${label} 缺少 type`, nodeId: n.id || '' })
    }
    if (isSecretString(n.name)) {
      issues.push({ level: 'block', rule: 'secret', message: `节点 ${label} 的名称疑似密钥，禁止入图`, nodeId: n.id || '' })
    }
    for (const [k, v] of Object.entries(n.attrs || {})) {
      if (isSecretString(v)) {
        issues.push({ level: 'block', rule: 'secret', message: `节点 ${label} 的属性 ${k} 疑似密钥，禁止入图`, nodeId: n.id || '' })
      }
    }
  }

  for (const e of edges) {
    if (!e || typeof e !== 'object' || !e.from || !e.to) {
      issues.push({ level: 'warn', rule: 'bad-edge', message: '存在缺少端点的关系', nodeId: '' })
      continue
    }
    if (!ids.has(e.from) || !ids.has(e.to)) {
      issues.push({ level: 'warn', rule: 'dangling-edge', message: `关系 ${e.from} → ${e.to} 指向不存在的实体`, nodeId: e.from })
    }
    if (isSecretString(e.evidence)) {
      issues.push({ level: 'block', rule: 'secret', message: `关系 ${e.from} → ${e.to} 的 evidence 疑似密钥`, nodeId: e.from })
    }
  }

  const counts = { block: 0, warn: 0 }
  for (const f of issues) counts[f.level] = (counts[f.level] || 0) + 1
  return {
    ok: counts.block === 0,
    issues,
    counts,
    secretHits: issues.filter(i => i.rule === 'secret'),
  }
}

/**
 * Mask every secret-looking value in a shallow clone. Ids and edge endpoints are
 * left intact (structural); names, attribute values and evidence are masked.
 * Used only when validateGraph reports a secret hit, so a publish never carries
 * a credential even if a collector regressed.
 */
export function redactGraph(graph) {
  const nodes = (graph?.nodes || []).map(n => {
    if (!n || typeof n !== 'object') return n
    const attrs = {}
    for (const [k, v] of Object.entries(n.attrs || {})) {
      attrs[k] = isSecretString(v) ? MASK : v
    }
    return {
      ...n,
      name: isSecretString(n.name) ? MASK : n.name,
      attrs,
    }
  })
  const edges = (graph?.edges || []).map(e => {
    if (!e || typeof e !== 'object') return e
    return { ...e, evidence: isSecretString(e.evidence) ? MASK : e.evidence }
  })
  return { ...graph, nodes, edges }
}