/**
 * Butler feed: read the Super-agent orchestrator's SQLite store (read-only, file IPC across DSH profiles) so the
 * dependency-sandbox page can show the proactive butler's tickets and reports next to the graph. No network, no
 * credentials: the store is a local file the superagent profile writes. Degrades to `available:false` when the
 * butler is not installed, the database is missing, or it is momentarily locked by a writer.
 */
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const defaultButlerDb = () => join(homedir(), '.dsh', 'state', 'superagent', 'orchestrator.sqlite')

const parse = (text) => { try { return JSON.parse(text) } catch { return null } }

/** Reads tickets + recent decisions from the orchestrator store; never throws for a missing/locked butler. */
export function readButler(dbPath = defaultButlerDb(), { ticketLimit = 30, decisionLimit = 20 } = {}) {
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
  } catch {
    return { available: false, reason: 'butler-not-installed', tickets: [], decisions: [] }
  }
  try {
    const tickets = db.prepare('SELECT id, value FROM ticket').all().flatMap(row => {
      const v = parse(row.value)
      if (!v) return []
      return [{
        id: row.id, title: v.title || row.id, state: v.state || '', stage: v.stage || '',
        summary: v.summary || '', updatedAt: v.updatedAt || v.createdAt || '',
        strength: v.strength || '', sessionId: v.sessionId || '',
      }]
    })
    // Newest first by updatedAt, open tickets before ended ones so pending work surfaces.
    tickets.sort((a, b) => (a.state === 'open' ? 0 : 1) - (b.state === 'open' ? 0 : 1) || String(b.updatedAt).localeCompare(String(a.updatedAt)))
    const decisions = db.prepare('SELECT id, thread, value FROM decision').all().flatMap(row => {
      const v = parse(row.value)
      if (!v) return []
      return [{ id: row.id, thread: row.thread || '', kind: v.kind || v.outcome || '', at: v.at || '', ticketId: v.ticketId || '' }]
    }).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, decisionLimit)
    return { available: true, tickets: tickets.slice(0, ticketLimit), decisions, counts: { tickets: tickets.length, open: tickets.filter(t => t.state === 'open').length } }
  } catch {
    return { available: false, reason: 'butler-locked', tickets: [], decisions: [] }
  } finally {
    try { db.close() } catch { /* already closed */ }
  }
}