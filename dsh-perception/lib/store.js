/**
 * Perception archive store.
 *
 * A single JSON document under `$DSH_HOME/perception/tree.json`. Reads are
 * synchronous from memory; every mutation is persisted atomically (tmp file +
 * rename) before it returns, so the UI and the agent always see the same tree.
 *
 * Data shape:
 *   nodes:   { id, parentId, title, content, createdAt, updatedAt }
 *   archive: { id, nodeId, parentId, path, title, content, nodeCount, deletedAt, subtree }
 *
 * The archive is a snapshot, not a tombstone: restoring re-inserts the subtree
 * under its old parent (or the root when that parent is gone) and removes the
 * archive row. Only an explicit purge removes archive data forever.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FRAMEWORK_TEXT, FRAMEWORK_TITLE, FRAMEWORK_MARKER } from './framework.js'

const DATA_VERSION = 1

function now() {
  return Date.now()
}

function emptyState() {
  return { version: DATA_VERSION, nextNodeId: 1, nextArchiveId: 1, nodes: [], archive: [] }
}

function normalizeState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {}
  const nodes = Array.isArray(s.nodes) ? s.nodes : []
  const archive = Array.isArray(s.archive) ? s.archive : []
  nodes.sort((a, b) => a.id - b.id)
  const maxNode = nodes.reduce((m, n) => Math.max(m, Number(n.id) || 0), 0)
  const maxArchive = archive.reduce((m, a) => Math.max(m, Number(a.id) || 0), 0)
  return {
    version: DATA_VERSION,
    nextNodeId: Math.max(Number(s.nextNodeId) || 1, maxNode + 1),
    nextArchiveId: Math.max(Number(s.nextArchiveId) || 1, maxArchive + 1),
    nodes,
    archive,
  }
}

/** Rough token estimate shared with the prompt builder: ASCII / 4, wide chars * 1.5. */
export function estimateTokens(text) {
  let ascii = 0
  let wide = 0
  for (const ch of String(text)) {
    if (ch.codePointAt(0) < 128) ascii++
    else wide++
  }
  return Math.ceil(ascii / 4 + wide * 1.5)
}

/** The four data forms the filing standard recognises. */
export function typeOf(content) {
  const m = /^\s*-\s*type:\s*(object|state|event|task)\b/im.exec(String(content || ''))
  return m ? m[1].toLowerCase() : null
}

export class PerceptionStore {
  constructor(options = {}) {
    this.dir = options.dataDir
      ? path.resolve(options.dataDir)
      : path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'perception')
    this.file = path.join(this.dir, 'tree.json')
    this.stamp = null
    this.state = this.#load()
    this.#stampNow()
    this.#ensureFramework()
  }

  #stampNow() {
    try {
      const st = fs.statSync(this.file)
      // Size as well as mtime: filesystems with coarse timestamps (and two
      // writes inside the same tick) would otherwise look unchanged.
      this.stamp = `${st.mtimeMs}:${st.size}`
    } catch { this.stamp = null }
  }

  /**
   * Reload when the file changed underneath us.
   *
   * The plugin used to read once at construction and serve that copy forever.
   * An external writer (a one-off import, a hand edit, a backup restore) then
   * disappeared from the panel and, worse, was overwritten by the next panel
   * write. One stat per read keeps the "single writer" assumption from turning
   * into "the last writer wins".
   */
  #reloadIfChanged() {
    let stamp = null
    try {
      const st = fs.statSync(this.file)
      stamp = `${st.mtimeMs}:${st.size}`
    } catch {
      // A missing file is not an instruction to forget: keep what we have and
      // let the next real write recreate it.
      this.stamp = null
      return
    }
    if (this.stamp === null) { this.stamp = stamp; return }
    if (stamp === this.stamp) return
    this.stamp = stamp
    this.state = this.#load()
  }

  #load() {
    try {
      return normalizeState(JSON.parse(fs.readFileSync(this.file, 'utf8')))
    } catch {
      return emptyState()
    }
  }

  #persist() {
    fs.mkdirSync(this.dir, { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8')
    fs.renameSync(tmp, this.file)
    this.#stampNow()
  }

  #ensureFramework() {
    const existing = this.state.nodes.find(n => n.parentId === 0 && String(n.title || '').trim() === FRAMEWORK_TITLE)
    if (existing) {
      // A shipped standard revision (v1 phone -> v2 server -> v3 neutral) is the
      // one sanctioned way this fixed node's text changes: once, keyed by the
      // version marker, with each old text kept beside the data under its own
      // version name so no edition is ever lost.
      const old = String(existing.content || '')
      if (!old.includes(FRAMEWORK_MARKER)) {
        const found = old.match(/Universal Framework v(\d+(?:\.\d+)?)/)
        // Major version only, so a v1.0 tree and the backup written by the
        // earlier hardcoded migration share one name.
        const major = found ? found[1].split('.')[0] : '0'
        const backup = path.join(this.dir, `framework.v${major}.bak.txt`)
        try {
          if (!fs.existsSync(backup)) fs.writeFileSync(backup, old, 'utf8')
        } catch { /* a missing backup must not block the revision */ }
        existing.content = FRAMEWORK_TEXT
        existing.updatedAt = now()
        this.#persist()
      }
      return existing.id
    }
    const node = {
      id: this.state.nextNodeId++,
      parentId: 0,
      title: FRAMEWORK_TITLE,
      content: FRAMEWORK_TEXT,
      createdAt: now(),
      updatedAt: now(),
    }
    this.state.nodes.push(node)
    this.#persist()
    return node.id
  }

  isFramework(nodeOrId) {
    const node = typeof nodeOrId === 'object' ? nodeOrId : this.get(nodeOrId)
    return !!node && node.parentId === 0 && String(node.title || '').trim() === FRAMEWORK_TITLE
  }

  frameworkId() {
    this.#reloadIfChanged()
    const n = this.state.nodes.find(x => x.parentId === 0 && String(x.title || '').trim() === FRAMEWORK_TITLE)
    return n ? n.id : 0
  }

  list() {
    this.#reloadIfChanged()
    return this.state.nodes.slice().sort((a, b) => a.id - b.id)
  }

  get(id) {
    this.#reloadIfChanged()
    const n = this.state.nodes.find(x => x.id === Number(id))
    return n || null
  }

  children(id) {
    this.#reloadIfChanged()
    return this.state.nodes.filter(n => n.parentId === Number(id)).sort((a, b) => a.id - b.id)
  }

  pathOf(id) {
    this.#reloadIfChanged()
    const byId = new Map(this.state.nodes.map(n => [n.id, n]))
    const parts = []
    let cur = Number(id)
    let guard = 0
    while (cur && byId.has(cur) && guard++ < 500) {
      const n = byId.get(cur)
      parts.unshift(String(n.title || ''))
      cur = Number(n.parentId) || 0
    }
    return parts.join(' / ')
  }

  subtreeIds(id) {
    this.#reloadIfChanged()
    const out = []
    const walk = (pid) => {
      const n = this.get(pid)
      if (!n) return
      out.push(n.id)
      for (const child of this.children(pid)) walk(child.id)
    }
    walk(Number(id))
    return out
  }

  countSubtree(id) {
    return this.subtreeIds(id).length
  }

  add(parentId, title, content) {
    this.#reloadIfChanged()
    const pid = Number(parentId) || 0
    const cleanTitle = String(title || '').trim()
    if (!cleanTitle) throw new Error('title is required')
    if (pid !== 0) {
      const parent = this.get(pid)
      if (!parent) throw new Error(`parent node id=${pid} does not exist`)
      if (this.isFramework(parent)) throw new Error('the _framework node is fixed and takes no children')
    } else if (cleanTitle === FRAMEWORK_TITLE) {
      throw new Error('the title _framework is reserved for the fixed standard node')
    }
    const node = {
      id: this.state.nextNodeId++,
      parentId: pid,
      title: cleanTitle,
      content: String(content || ''),
      createdAt: now(),
      updatedAt: now(),
    }
    this.state.nodes.push(node)
    this.#persist()
    return node
  }

  update(id, patch = {}) {
    const node = this.get(id)
    if (!node) throw new Error(`no node with id=${id}`)
    if (this.isFramework(node)) throw new Error('the _framework node is read-only')
    if (Object.prototype.hasOwnProperty.call(patch, 'title')) {
      const title = String(patch.title || '').trim()
      if (!title) throw new Error('title cannot be empty')
      node.title = title
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'content')) {
      node.content = String(patch.content ?? '')
    }
    node.updatedAt = now()
    this.#persist()
    return node
  }

  move(id, newParentId) {
    const node = this.get(id)
    if (!node) throw new Error(`no node with id=${id}`)
    if (this.isFramework(node)) throw new Error('the _framework node is read-only')
    const pid = Number(newParentId) || 0
    if (pid !== 0) {
      const parent = this.get(pid)
      if (!parent) throw new Error(`parent node id=${pid} does not exist`)
      if (this.isFramework(parent)) throw new Error('the _framework node cannot be a parent')
      if (pid === node.id) throw new Error('a node cannot be moved under itself')
      if (this.subtreeIds(node.id).includes(pid)) throw new Error('a node cannot be moved under its own descendant')
    }
    node.parentId = pid
    node.updatedAt = now()
    this.#persist()
    return node
  }

  #snapshot(node) {
    const kids = this.children(node.id)
    return {
      title: node.title,
      content: node.content,
      children: kids.map(k => this.#snapshot(k)),
    }
  }

  #countSnapshot(snap) {
    return 1 + (snap.children || []).reduce((n, c) => n + this.#countSnapshot(c), 0)
  }

  removeSubtree(id) {
    const node = this.get(id)
    if (!node) throw new Error(`no node with id=${id}`)
    if (this.isFramework(node)) throw new Error('the _framework node cannot be deleted')
    const snapshot = this.#snapshot(node)
    const ids = this.subtreeIds(node.id)
    const entry = {
      id: this.state.nextArchiveId++,
      nodeId: node.id,
      parentId: node.parentId,
      path: this.pathOf(node.id),
      title: node.title,
      content: node.content,
      nodeCount: ids.length,
      deletedAt: now(),
      subtree: [snapshot],
    }
    this.state.archive.push(entry)
    this.state.nodes = this.state.nodes.filter(n => !ids.includes(n.id))
    this.#persist()
    return { archiveId: entry.id, count: ids.length, path: entry.path }
  }

  listArchive(limit = 20, offset = 0) {
    this.#reloadIfChanged()
    const rows = this.state.archive
      .slice()
      .sort((a, b) => (b.deletedAt - a.deletedAt) || (b.id - a.id))
      .slice(Math.max(0, offset), Math.max(0, offset) + Math.max(1, Math.min(100, limit)))
      .map(({ subtree, ...rest }) => rest)
    return { rows, total: this.state.archive.length }
  }

  getArchive(id) {
    this.#reloadIfChanged()
    return this.state.archive.find(a => a.id === Number(id)) || null
  }

  restore(archiveId) {
    const entry = this.getArchive(archiveId)
    if (!entry) throw new Error(`no archive row with id=${archiveId}`)
    if (entry.parentId === 0 && String(entry.title || '').trim() === FRAMEWORK_TITLE) {
      throw new Error('the _framework node is already present')
    }
    let anchor = Number(entry.parentId) || 0
    let moved = false
    if (anchor !== 0 && !this.get(anchor)) {
      anchor = 0
      moved = true
    }
    let restored = 0
    const insert = (snap, parentId) => {
      const node = {
        id: this.state.nextNodeId++,
        parentId,
        title: snap.title,
        content: snap.content || '',
        createdAt: now(),
        updatedAt: now(),
      }
      this.state.nodes.push(node)
      restored++
      for (const child of snap.children || []) insert(child, node.id)
    }
    for (const snap of entry.subtree || []) insert(snap, anchor)
    if (restored === 0) throw new Error('archive snapshot is empty')
    this.state.archive = this.state.archive.filter(a => a.id !== entry.id)
    this.#persist()
    return { restored, moved, parentId: anchor }
  }

  purge(archiveId) {
    const entry = this.getArchive(archiveId)
    if (!entry) throw new Error(`no archive row with id=${archiveId}`)
    this.state.archive = this.state.archive.filter(a => a.id !== entry.id)
    this.#persist()
    return { purged: true, nodeCount: entry.nodeCount }
  }

  search(query, limit = 50) {
    this.#reloadIfChanged()
    const q = String(query || '').trim().toLowerCase()
    if (!q) return []
    const out = []
    for (const n of this.state.nodes) {
      const title = String(n.title || '')
      const content = String(n.content || '')
      if (title.toLowerCase().includes(q) || content.toLowerCase().includes(q)) {
        out.push({
          id: n.id,
          title,
          path: this.pathOf(n.id),
          type: typeOf(content),
          in: title.toLowerCase().includes(q) ? 'title' : 'content',
          snippet: content.length > 120 ? `${content.slice(0, 120)}…` : content,
        })
        if (out.length >= limit) break
      }
    }
    return out
  }

  /**
   * Title skeleton for the system prompt.
   * @param {{maxNodes?:number, budgetTokens?:number}} options
   * @returns {{text:string, shown:number, total:number, tokens:number, truncated:boolean, hidden:number, frameworkId:number}}
   */
  skeleton(options = {}) {
    this.#reloadIfChanged()
    const maxNodes = Math.max(1, Number(options.maxNodes) || 5000)
    const budget = Math.max(200, Number(options.budgetTokens) || 20000)
    const lines = []
    let shown = 0
    let tokens = 0
    let truncated = false
    const walk = (parentId, depth) => {
      for (const node of this.children(parentId)) {
        if (shown >= maxNodes) {
          truncated = true
          return
        }
        const line = `${'  '.repeat(Math.max(0, depth - 1))}#${node.id} ${node.title || ''}`
        const cost = estimateTokens(`${line}\n`)
        if (shown > 0 && tokens + cost > budget) {
          truncated = true
          return
        }
        lines.push(line)
        shown++
        tokens += cost
        walk(node.id, depth + 1)
      }
    }
    walk(0, 1)
    const total = this.state.nodes.length
    const hidden = Math.max(0, total - shown)
    if (truncated || hidden > 0) {
      lines.push(
        `… (+${hidden} more nodes not shown here - the map is too large to list in full; ` +
        'call perception action=tree with parent=<id> to walk one branch at a time, or read single nodes by id)'
      )
    }
    return { text: lines.join('\n'), shown, total, tokens, truncated: truncated || hidden > 0, hidden, frameworkId: this.frameworkId() }
  }

  stats() {
    this.#reloadIfChanged()
    let lastModified = 0
    for (const n of this.state.nodes) lastModified = Math.max(lastModified, Number(n.updatedAt) || 0)
    return {
      nodeCount: this.state.nodes.length,
      archiveCount: this.state.archive.length,
      lastModified,
      frameworkId: this.frameworkId(),
    }
  }
}
