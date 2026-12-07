/**
 * Persistence for the dependency sandbox.
 *
 * Three files, all atomic (tmp + rename):
 *   state.json      last scan result: entities + attributes (the "reality" cache)
 *   graph.json      derived nodes + edges (always rebuilt from state + declared)
 *   snapshots.json  the previous graph, kept only to compute diff
 *   declared.json   the hand-written layer (what no scan can see)
 *
 * Nothing here ever stores a secret value: collectors must hand over names,
 * paths and fingerprints only.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { parseDecisions, parseOutcomes, conventions, suspendedConventions, nodesWithDecisions } from './decisions.js'

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8')
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function writeJsonAtomic(file, value) {
  ensureDir(path.dirname(file))
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
  fs.renameSync(tmp, file)
}

export function defaultDir() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'depgraph')
}

export class DepgraphStore {
  constructor(options = {}) {
    this.dir = options.dataDir || defaultDir()
    ensureDir(this.dir)
    this.stateFile = path.join(this.dir, 'state.json')
    this.graphFile = path.join(this.dir, 'graph.json')
    this.snapFile = path.join(this.dir, 'snapshots.json')
    this.declaredFile = path.join(this.dir, 'declared.json')
    this.metaFile = path.join(this.dir, 'meta.json')
    this.decisionsFile = path.join(this.dir, 'decisions.jsonl')
    this.outcomesFile = path.join(this.dir, 'outcomes.jsonl')
    this.eventsFile = path.join(this.dir, 'events.jsonl')
  }

  state() { return readJson(this.stateFile, null) }
  saveState(value) { writeJsonAtomic(this.stateFile, value) }

  graph() { return readJson(this.graphFile, null) }
  saveGraph(value) { writeJsonAtomic(this.graphFile, value) }

  /** Previous scan, kept only for diff. */
  snapshot() { return readJson(this.snapFile, null) }
  saveSnapshot(value) { writeJsonAtomic(this.snapFile, value) }

  declared() { return readJson(this.declaredFile, { entities: [], edges: [] }) }
  saveDeclared(value) { writeJsonAtomic(this.declaredFile, value) }

  meta() { return readJson(this.metaFile, { lastScanAt: 0, lastScanMs: 0, lastError: '', scanCount: 0, lastDiff: null }) }
  saveMeta(value) { writeJsonAtomic(this.metaFile, value) }

  /** The choice ledger (append-only jsonl; a torn line is skipped, never fatal). */
  decisions() {
    try {
      return parseDecisions(fs.readFileSync(this.decisionsFile, 'utf8'))
    } catch {
      return []
    }
  }

  /** The outcome ledger (append-only jsonl; a torn line is skipped, never fatal). */
  outcomes() {
    try {
      return parseOutcomes(fs.readFileSync(this.outcomesFile, 'utf8'))
    } catch {
      return []
    }
  }

  /** The event feed (append-only jsonl; a torn line is skipped, never fatal). */
  events() {
    try {
      const raw = fs.readFileSync(this.eventsFile, 'utf8')
      const out = []
      for (const line of raw.split('\n')) {
        const s = line.trim()
        if (!s) continue
        try {
          const e = JSON.parse(s)
          if (e && e.event_id) out.push(e)
        } catch { /* a torn line is skipped, never fatal */ }
      }
      return out
    } catch {
      return []
    }
  }

  /**
   * Append derived events, deduped by event_id against what is already stored
   * (butler design §9.1: the same condition polled twice must not create two
   * events). Capped to the newest `cap` so the feed cannot grow without bound.
   * Atomic (tmp + rename). Returns how many were genuinely new.
   */
  appendEvents(list, cap = 2000) {
    const incoming = Array.isArray(list) ? list.filter(e => e && e.event_id) : []
    if (!incoming.length) return { added: 0, total: this.events().length, fresh: [] }
    const existing = this.events()
    const have = new Set(existing.map(e => e.event_id))
    const fresh = []
    for (const e of incoming) {
      if (have.has(e.event_id)) continue
      have.add(e.event_id)
      fresh.push(e)
    }
    if (!fresh.length) return { added: 0, total: existing.length, fresh: [] }
    const merged = [...existing, ...fresh]
    const kept = merged.length > cap ? merged.slice(merged.length - cap) : merged
    ensureDir(path.dirname(this.eventsFile))
    const tmp = `${this.eventsFile}.tmp`
    fs.writeFileSync(tmp, kept.map(e => JSON.stringify(e)).join('\n') + '\n')
    fs.renameSync(tmp, this.eventsFile)
    return { added: fresh.length, total: kept.length, fresh }
  }

  conventions(runNeeded = 3) { return conventions(this.decisions(), runNeeded, this.outcomes()) }
  suspended(runNeeded = 3) { return suspendedConventions(this.decisions(), runNeeded, this.outcomes()) }
  decisionNodes() { return nodesWithDecisions(this.decisions()) }

  /** Merge declared entities/edges into the on-disk file. */
  patchDeclared(patch = {}) {
    const cur = this.declared()
    const next = {
      entities: Array.isArray(patch.entities) ? patch.entities : cur.entities || [],
      edges: Array.isArray(patch.edges) ? patch.edges : cur.edges || [],
      note: typeof patch.note === 'string' ? patch.note : cur.note || '',
    }
    writeJsonAtomic(this.declaredFile, next)
    return next
  }

  stats() {
    const g = this.graph()
    const meta = this.meta()
    const counts = {}
    for (const n of g?.nodes || []) counts[n.type] = (counts[n.type] || 0) + 1
    return {
      nodes: g?.nodes?.length || 0,
      edges: g?.edges?.length || 0,
      hardEdges: (g?.edges || []).filter(e => e.hard).length,
      guessedEdges: (g?.edges || []).filter(e => !e.hard).length,
      byType: counts,
      lastScanAt: meta.lastScanAt || 0,
      lastScanMs: meta.lastScanMs || 0,
      scanCount: meta.scanCount || 0,
      lastError: meta.lastError || '',
    }
  }
}
