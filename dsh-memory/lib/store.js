/**
 * Where the memories live, and the one rule that matters most: nothing here
 * deletes on its own.
 *
 * The consolidator is a language model reading a transcript. Models are
 * confidently wrong at a rate that makes "it decided this memory was obsolete"
 * an unacceptable basis for losing a fact. So the write surface it is given
 * has exactly three operations — add, update, merge — and `delete` exists only
 * as a method the tools layer can reach when the *user* asked for it. This is
 * the same guarantee the Android build shipped, and it is not a limitation to
 * be undone later.
 *
 * A second rule, learned from that build's weakest point: being injected into
 * a prompt is not use. `exposures` records that a memory rode along in a
 * request, purely so it can be inspected. `recalls` records that the agent
 * actually looked the memory up, and only `recalls` affects ordering. Counting
 * exposure would make a memory climb the ranking by being shown, which then
 * shows it more — a loop that quietly freezes older knowledge out.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { normalizeFor, inferStore, isValidStore, STORE_USER, STORE_WORK, STORE_SELF, CORRECTION_DIM } from './dims.js'

/** Resolve the default data directory the way the rest of DSH does. */
export function defaultDataDir() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'memory')
}

/** Atomic replace: write beside the target, then rename over it. */
function writeJson(file, value) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

const EMPTY = () => ({ version: 1, nextId: 1, entries: [], meta: { updatedAt: 0 } })

/**
 * How long deferred exposure counters wait before hitting the disk.
 *
 * The counter runs once per request from the prompt section; a short delay
 * coalesces a burst into one write, and 10 s is short enough that a crash costs
 * at most one turn's counting. This is a measurement, not state anything depends
 * on — losing a few counts is acceptable, rewriting 133 KB per turn is not.
 */
const EXPOSURE_FLUSH_MS = 10000

export class MemoryStore {
  constructor({ dataDir } = {}) {
    this.dir = dataDir || defaultDataDir()
    fs.mkdirSync(this.dir, { recursive: true })
    this.file = path.join(this.dir, 'memories.json')
    this.cursorFile = path.join(this.dir, 'cursors.json')
    this.lastRunFile = path.join(this.dir, 'last-run.json')
    /** Consecutive failure counts, so "it never ran" is distinguishable from "it failed". */
    this.failFile = path.join(this.dir, 'failures.json')
    /** What was last seen of each session log, so a sweep can skip finished files. */
    this.progressFile = path.join(this.dir, 'progress.json')
    /** Entity cards: people, places, projects, techniques, conclusions, failures. */
    this.entityFile = path.join(this.dir, 'entities.json')
    /**
     * Soft-deleted entries and cards. A removal is a move into this file, not a
     * sentence erased: it carries the whole record, so restoring is exact.
     */
    this.trashFile = path.join(this.dir, 'trash.json')
    /** mtime of the file as of our last read or write; see #reloadIfChanged. */
    this.stamp = null
    this.entityStamp = null
    this.trashStamp = null
    this.data = this.#load()
    this.entityData = this.#loadEntities()
    this.trashData = this.#loadTrash()
    /**
     * Exposure counters changed but have not been written yet.
     *
     * `noteExposure` runs inside the prompt section's `text()`, which the host
     * calls once per request. Saving there rewrote the entire archive on every
     * turn — 133 KB at 192 entries — for a counter that explicitly does not
     * affect ordering. The counts are still exactly right in memory (the panel
     * reads the live store); only the disk write is deferred, and any real
     * mutation flushes it along with everything else.
     */
    this.dirtyExposure = false
    this.flushTimer = null
  }

  /**
   * Write the deferred exposure counters now.
   *
   * Called by any real mutation (which saves anyway), by `dispose`, and by a
   * timer so a long quiet stretch still persists what was measured.
   */
  flush() {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null }
    if (!this.dirtyExposure) return false
    this.dirtyExposure = false
    this.#save()
    return true
  }

  /**
   * Reload when the file changed underneath us.
   *
   * The plugin assumes a single writer, but "single writer" cannot mean "ignore
   * the user". The README promises a hand edit or a partial restore is repaired
   * rather than punished — and that promise is empty if the running process
   * keeps serving its cached copy and overwrites the edit on the next write.
   *
   * One `statSync` per read against a file this process rewrites on every
   * prompt assembly is cheap; the alternative is a documented promise the code
   * does not keep.
   */
  #reloadIfChanged() {
    let mtime = null
    try {
      mtime = fs.statSync(this.file).mtimeMs
    } catch {
      // The file is gone. Honour that, but do not lose what we have in memory:
      // a deleted file on a running system is likelier a broken mount than an
      // instruction to forget.
      this.stamp = null
      return
    }
    if (this.stamp === null) { this.stamp = mtime; return }
    if (mtime === this.stamp) return
    this.stamp = mtime
    this.data = this.#load()
  }

  #load() {
    const raw = readJson(this.file, null)
    if (!raw || !Array.isArray(raw.entries)) return EMPTY()
    // Repair rather than reject: a hand-edited or half-written file should not
    // cost the user their whole memory archive.
    raw.version = 1
    raw.meta = raw.meta && typeof raw.meta === 'object' ? raw.meta : { updatedAt: 0 }
    // nextId must clear every surviving id, whatever the file claims. Deriving
    // it from the array length hands out ids that are already taken as soon as
    // a file arrives with gaps — which is exactly what a hand edit or a partial
    // restore produces.
    let maxId = 0
    for (const e of raw.entries) {
      const n = Number(e && e.id)
      if (Number.isFinite(n) && n > maxId) maxId = n
    }
    const declared = Number(raw.nextId)
    raw.nextId = Math.max(Number.isFinite(declared) ? declared : 0, maxId + 1)
    for (const e of raw.entries) {
      e.store = isValidStore(e.store) ? e.store : STORE_USER
      e.dim = normalizeFor(e.store, e.dim)
      e.recalls = Number.isFinite(e.recalls) ? e.recalls : 0
      e.exposures = Number.isFinite(e.exposures) ? e.exposures : 0
      // Written by noteExposure; absent on archives made before it existed.
      e.lastExposedAt = Number.isFinite(e.lastExposedAt) ? e.lastExposedAt : 0
      e.importance = Number.isFinite(e.importance) ? e.importance : 0.5
      e.pinned = !!e.pinned
      e.archived = !!e.archived
    }
    return raw
  }

  #save() {
    this.data.meta.updatedAt = Date.now()
    writeJson(this.file, this.data)
    // A real write flushes whatever exposures were waiting, and retires the
    // timer that would have done it later.
    this.dirtyExposure = false
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null }
    // Take the stamp from the file we just wrote, so our own write is not
    // mistaken for an external edit on the next read.
    try { this.stamp = fs.statSync(this.file).mtimeMs } catch { this.stamp = null }
  }

  /** Every entry, in insertion order. Callers sort for themselves. */
  all() {
    this.#reloadIfChanged()
    return this.data.entries
  }

  /** Entries of one store, excluding archived ones. */
  byStore(store) {
    this.#reloadIfChanged()
    return this.data.entries.filter(e => e.store === store && !e.archived)
  }

  get(id) {
    this.#reloadIfChanged()
    const n = Number(id)
    return this.data.entries.find(e => e.id === n)
  }

  /**
   * Add one entry. The dimension is normalised into the store's ladder and the
   * store is inferred from the sentence's subject when the caller omitted it.
   *
   * @returns the stored entry, or null when the content is empty.
   */
  add({ content, dim, store, importance, pinned, source } = {}) {
    const text = String(content == null ? '' : content).trim()
    if (!text) return null
    // Pick up anything edited between our last read and this write, so an
    // outside change is added to rather than overwritten by a stale cache.
    this.#reloadIfChanged()
    const st = isValidStore(store) ? store : inferStore(text)
    const entry = {
      id: this.data.nextId++,
      store: st,
      dim: normalizeFor(st, dim),
      content: text,
      pinned: !!pinned,
      importance: Number.isFinite(importance) ? importance : defaultImportance(normalizeFor(st, dim)),
      recalls: 0,
      exposures: 0,
      createdAt: Date.now(),
      lastRecalledAt: 0,
      lastExposedAt: 0,
      archived: false,
      source: source || 'unknown',
    }
    this.data.entries.push(entry)
    this.#save()
    return entry
  }

  /**
   * Replace an entry's text in place, keeping its id and its recall history.
   *
   * A correction entry is refused here on purpose: the whole point of that
   * dimension is that an older correction still says what it said. Appending a
   * new correction is the correct move, and the message says so.
   */
  update(id, content, dim) {
    const e = this.get(id)
    if (!e) return { ok: false, error: `no memory with id ${id}` }
    const text = String(content == null ? '' : content).trim()
    if (!text) return { ok: false, error: 'empty content' }
    if (e.dim === CORRECTION_DIM) {
      return {
        ok: false,
        error: 'a 纠正 entry is append-only — record this as a new correction instead of rewriting the old one',
      }
    }
    const before = e.content
    e.content = text
    if (dim) e.dim = normalizeFor(e.store, dim)
    this.#save()
    return { ok: true, entry: e, before }
  }

  /**
   * Fold new text into an existing entry.
   *
   * Distinct from update: the caller believes these are the same fact observed
   * again, so the two texts are joined instead of one replacing the other. A
   * correction is exempt as well — two corrections written a month apart are
   * two facts about when the user said what.
   */
  merge(id, content) {
    const e = this.get(id)
    if (!e) return { ok: false, error: `no memory with id ${id}` }
    const text = String(content == null ? '' : content).trim()
    if (!text) return { ok: false, error: 'empty content' }
    if (e.dim === CORRECTION_DIM) {
      return {
        ok: false,
        error: 'a 纠正 entry is append-only — record this as a new correction instead of merging into the old one',
      }
    }
    // Never duplicate a sentence the entry already carries.
    if (e.content.includes(text)) return { ok: true, entry: e, unchanged: true }
    e.content = `${e.content} ${text}`.trim()
    this.#save()
    return { ok: true, entry: e }
  }

  /**
   * Move an entry into the recycle bin.
   *
   * The archive loses it — it stops being injected and stops appearing in the
   * panel — but nothing is erased. The whole record, counters and flags
   * included, lands in trash.json; `restoreTrash` puts the same id back, and
   * only `purgeTrash` (the recycle bin's explicit button) is final.
   *
   * Reachable from the tools layer, which only calls it when the user asked.
   * The consolidator has no path to this method: it is not imported there and
   * the operation list it can return is exhausted by add/update/merge.
   */
  remove(id) {
    this.#reloadIfChanged()
    const n = Number(id)
    const i = this.data.entries.findIndex(e => e.id === n)
    if (i < 0) return { ok: false, error: `no memory with id ${n}` }
    const [gone] = this.data.entries.splice(i, 1)
    this.#reloadTrashIfChanged()
    const rec = { trashId: this.trashData.nextId++, deletedAt: Date.now(), entry: gone }
    this.trashData.entries.push(rec)
    // Trash first: a crash between the two writes leaves the entry in both
    // places, which is visible and repairable. The other order can lose it.
    this.#saveTrash()
    this.#save()
    return { ok: true, entry: gone, trashId: rec.trashId }
  }

  /** Set the pin flag; pinned entries sort first regardless of score. */
  setPinned(id, pinned) {
    const e = this.get(id)
    if (!e) return { ok: false, error: `no memory with id ${id}` }
    e.pinned = !!pinned
    this.#save()
    return { ok: true, entry: e }
  }

  /**
   * Hide an entry from the injected blocks without destroying it.
   *
   * This is the pressure valve for the budget cap: when the archive outgrows
   * what goes in every request, the answer is to stop injecting an entry, not
   * to lose it. It stays on disk, stays searchable, and can be unarchived.
   */
  setArchived(id, archived) {
    const e = this.get(id)
    if (!e) return { ok: false, error: `no memory with id ${id}` }
    e.archived = !!archived
    this.#save()
    return { ok: true, entry: e }
  }

  /**
   * Everything the panel can show, in one document.
   *
   * Archived entries are included on purpose: a backup that silently drops the
   * archive would make "restore" a lossy operation, and the archive is exactly
   * where the older half of a long-running memory lives.
   */
  exportArchive() {
    this.#reloadIfChanged()
    this.#reloadEntitiesIfChanged()
    return {
      app: 'dsh-memory',
      backupVersion: 1,
      exportedAt: Date.now(),
      entries: this.data.entries.map(e => ({ ...e })),
      entities: this.entityData.entities.map(e => ({ ...e, attributes: { ...(e.attributes || {}) } })),
    }
  }

  /**
   * Merge a backup into this archive.
   *
   * Merge, not replace: an import is the operation people run when a machine
   * died or a second install has facts this one lacks, and wiping the live
   * archive first would turn a recovery into a second loss. Duplicates are
   * skipped by exact store+content, including archived duplicates — re-adding a
   * fact someone deliberately archived would silently undo that decision.
   *
   * Ids are never reused from the file; the next local id is assigned. Usage
   * counters and timestamps are preserved because they are the only evidence of
   * what was actually useful, but a malformed or future value falls back to a
   * safe default instead of poisoning ranking.
   */
  importArchive(payload) {
    const body = payload && typeof payload === 'object' ? payload : {}
    this.#reloadIfChanged()
    this.#reloadEntitiesIfChanged()

    const rawEntries = Array.isArray(body.entries) ? body.entries.slice(0, IMPORT_MAX_ENTRIES) : []
    const seen = new Set(this.data.entries.map(e => `${e.store}\u0000${String(e.content || '').trim()}`))
    const now = Date.now()
    let added = 0
    let skipped = 0
    let rejected = 0
    for (const it of rawEntries) {
      if (!it || typeof it !== 'object') { rejected += 1; continue }
      const content = String(it.content == null ? '' : it.content).trim().slice(0, IMPORT_MAX_CONTENT)
      if (!content) { rejected += 1; continue }
      const st = isValidStore(it.store) ? it.store : inferStore(content)
      const key = `${st}\u0000${content}`
      if (seen.has(key)) { skipped += 1; continue }
      seen.add(key)
      const dim = normalizeFor(st, it.dim)
      const importance = Number.isFinite(Number(it.importance))
        ? Math.min(1, Math.max(0, Number(it.importance)))
        : defaultImportance(dim)
      const createdAt = Number.isFinite(Number(it.createdAt)) && Number(it.createdAt) > 0
        ? Math.min(Number(it.createdAt), now)
        : now
      this.data.entries.push({
        id: this.data.nextId++,
        store: st,
        dim,
        content,
        pinned: it.pinned === true,
        importance,
        recalls: nonNegativeInt(it.recalls),
        exposures: nonNegativeInt(it.exposures),
        createdAt,
        lastRecalledAt: positiveTime(it.lastRecalledAt, now),
        lastExposedAt: positiveTime(it.lastExposedAt, now),
        archived: it.archived === true,
        source: 'import',
      })
      added += 1
    }
    if (added > 0) this.#save()

    const rawEntities = Array.isArray(body.entities) ? body.entities.slice(0, IMPORT_MAX_ENTITIES) : []
    let entitiesAdded = 0
    let entitiesMerged = 0
    let attrsClipped = 0
    for (const it of rawEntities) {
      if (!it || typeof it !== 'object') { rejected += 1; continue }
      const name = String(it.name == null ? '' : it.name).trim().slice(0, IMPORT_MAX_NAME)
      if (!name) { rejected += 1; continue }
      const type = normalizeEntityType(it.type)
      let attrs = it.attributes && typeof it.attributes === 'object' && !Array.isArray(it.attributes)
        ? it.attributes
        : {}
      if (JSON.stringify(attrs).length > IMPORT_MAX_ATTRS) {
        // Keep the card and drop only the keys that do not fit. Losing the whole
        // entity because one attribute block is large would make a restore
        // silently incomplete — the card is the thing the panel shows.
        const kept = {}
        for (const [key, value] of Object.entries(attrs)) {
          const next = { ...kept, [key]: value }
          if (JSON.stringify(next).length > IMPORT_MAX_ATTRS) break
          kept[key] = value
        }
        attrs = kept
        attrsClipped += 1
      }
      const existing = this.entityData.entities.find(e => e.name === name)
      if (existing) {
        // Same rule as a live mention: a later source usually knows one more
        // thing, not everything again.
        existing.attributes = { ...existing.attributes, ...attrs }
        existing.type = type
        existing.updatedAt = now
        entitiesMerged += 1
      } else {
        this.entityData.entities.push({
          id: this.entityData.nextId++,
          name,
          type,
          attributes: attrs,
          useCount: nonNegativeInt(it.useCount),
          createdAt: positiveTime(it.createdAt, now) || now,
          updatedAt: positiveTime(it.updatedAt, now) || now,
        })
        entitiesAdded += 1
      }
    }
    if (entitiesAdded + entitiesMerged > 0) this.#saveEntities()

    return {
      ok: true,
      added,
      skipped,
      rejected,
      entitiesAdded,
      entitiesMerged,
      attrsClipped,
      total: this.data.entries.length,
    }
  }

  /**
   * Record that these entries rode along in a prompt.
   *
   * Deliberately does not touch the score. See the file header: exposure is a
   * measurement, not a vote. It does move `lastExposedAt`, because "this is
   * still being carried" is a different fact from "this was looked up", and the
   * panel shows both. Keeping one timestamp for both would make a memory that
   * has ridden along every turn look as stale as one nobody has seen since it
   * was written.
   */
  noteExposure(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return
    let touched = false
    const now = Date.now()
    for (const id of ids) {
      const e = this.get(id)
      if (e) { e.exposures += 1; e.lastExposedAt = now; touched = true }
    }
    if (!touched) return
    // Deferred on purpose: this runs once per request from the prompt section,
    // and the counter does not feed the ordering. See `dirtyExposure`.
    this.dirtyExposure = true
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null
        try { this.flush() } catch { /* the counter is a measurement */ }
      }, EXPOSURE_FLUSH_MS)
      if (typeof this.flushTimer.unref === 'function') this.flushTimer.unref()
    }
  }

  /** Record that the agent actually looked this entry up. This one does count. */
  noteRecall(ids) {
    const list = Array.isArray(ids) ? ids : [ids]
    let touched = false
    const now = Date.now()
    for (const id of list) {
      const e = this.get(id)
      if (e) { e.recalls += 1; e.lastRecalledAt = now; touched = true }
    }
    if (touched) this.#save()
    return touched
  }

  /** Per-session high-water mark, so a finished turn is consolidated once. */
  cursors() {
    const raw = readJson(this.cursorFile, {})
    return raw && typeof raw === 'object' ? raw : {}
  }

  setCursor(sessionId, seq) {
    const c = this.cursors()
    c[String(sessionId)] = Number(seq) || 0
    writeJson(this.cursorFile, c)
  }

  /* --------------------------- failure accounting -------------------------- */

  /**
   * Consecutive failures per session, so "it never got to it" is visible.
   *
   * Android's build learned this from a real device: the memory model was
   * configured with a key belonging to another platform, every consolidation
   * returned HTTP 403, and the only symptom was a badge that never appeared —
   * `logcat` had been flushed. The count and the reason have to outlive the log.
   */
  fails() {
    const raw = readJson(this.failFile, {})
    return raw && typeof raw === 'object' ? raw : {}
  }

  /** Record one failure for a session and keep the reason. */
  bumpFail(sessionId, reason) {
    try {
      const all = this.fails()
      const key = String(sessionId)
      const prev = all[key] && typeof all[key] === 'object' ? all[key] : { count: 0 }
      all[key] = {
        count: (Number(prev.count) || 0) + 1,
        reason: String(reason == null ? '' : reason).slice(0, 400),
        at: Date.now(),
      }
      writeJson(this.failFile, all)
    } catch { /* accounting must not fail a run either */ }
  }

  /** Clear a session's failure count after a successful write. */
  clearFail(sessionId) {
    try {
      const all = this.fails()
      if (!(String(sessionId) in all)) return
      delete all[String(sessionId)]
      writeJson(this.failFile, all)
    } catch { /* as above */ }
  }

  /** How many times this session has failed in a row. */
  failCount(sessionId) {
    const row = this.fails()[String(sessionId)]
    return row && Number.isFinite(Number(row.count)) ? Number(row.count) : 0
  }

  /* ------------------------------- progress -------------------------------- */

  /**
   * What was last seen of a session log, so a sweep can skip finished files
   * without decompressing them.
   *
   * `bytes` + `mtimeMs` identify the file's state; `lastSeq` is the mark that
   * decides what is new. Both are kept because either alone is misleading: a
   * file rewritten with more frames has a new size, and a seq without the file
   * identity cannot tell whether the log shrank.
   */
  progress(sessionId) {
    const raw = readJson(this.progressFile, {})
    const row = raw && typeof raw === 'object' ? raw[String(sessionId)] : null
    return row && typeof row === 'object' ? row : null
  }

  noteProgress(sessionId, patch) {
    try {
      const raw = readJson(this.progressFile, {})
      const all = raw && typeof raw === 'object' ? raw : {}
      all[String(sessionId)] = { ...(all[String(sessionId)] || {}), ...(patch || {}), at: Date.now() }
      writeJson(this.progressFile, all)
    } catch { /* diagnostics */ }
  }

  /* -------------------------------- entities ------------------------------- */

  /**
   * Entity cards: the "things" a conversation mentions.
   *
   * Separate from memories because they answer a different question. A memory is
   * a sentence about the user or about the assistant; an entity is a *thing* —
   * a person, a place, a project, a technique, a failure worth not repeating —
   * whose attributes accumulate. Keeping them in the same table would force one
   * shape onto both, and the Android build's strongest memories (failed
   * approaches, with the reason) fit neither the 13 nor the 10 dimensions.
   *
   * Upsert by name: the same name mentioned again completes the attributes
   * rather than creating a second card. Names are case-sensitive on purpose —
   * `dsh-memory` and `DSH-Memory` are different subjects until a human says
   * otherwise.
   */
  entities() {
    this.#reloadEntitiesIfChanged()
    return this.entityData.entities
  }

  #loadEntities() {
    const raw = readJson(this.entityFile, null)
    if (!raw || !Array.isArray(raw.entities)) return { version: 1, nextId: 1, entities: [] }
    let maxId = 0
    for (const e of raw.entities) {
      const n = Number(e && e.id)
      if (Number.isFinite(n) && n > maxId) maxId = n
    }
    raw.nextId = Math.max(Number(raw.nextId) || 0, maxId + 1)
    for (const e of raw.entities) {
      e.type = normalizeEntityType(e.type)
      e.useCount = Number.isFinite(e.useCount) ? e.useCount : 0
      e.attributes = e.attributes && typeof e.attributes === 'object' ? e.attributes : {}
    }
    return raw
  }

  #reloadEntitiesIfChanged() {
    let mtime = null
    try { mtime = fs.statSync(this.entityFile).mtimeMs } catch { this.entityStamp = null; return }
    if (this.entityStamp === null) { this.entityStamp = mtime; return }
    if (mtime === this.entityStamp) return
    this.entityStamp = mtime
    this.entityData = this.#loadEntities()
  }

  #saveEntities() {
    writeJson(this.entityFile, this.entityData)
    try { this.entityStamp = fs.statSync(this.entityFile).mtimeMs } catch { this.entityStamp = null }
  }

  /**
   * Add or complete one entity card.
   *
   * @returns the stored entity, or null when the name is empty after trimming.
   */
  upsertEntity({ name, type, attributes } = {}) {
    const clean = String(name == null ? '' : name).trim()
    if (!clean) return null
    this.#reloadEntitiesIfChanged()
    const attrs = attributes && typeof attributes === 'object' && !Array.isArray(attributes)
      ? attributes
      : (typeof attributes === 'string' && attributes.trim() && attributes.trim() !== 'null'
        ? safeJson(attributes)
        : {})
    const existing = this.entityData.entities.find(e => e.name === clean)
    const now = Date.now()
    if (existing) {
      // Merge attribute keys rather than replacing the card: a later mention
      // usually knows one more thing, not everything again.
      existing.attributes = { ...existing.attributes, ...attrs }
      existing.type = normalizeEntityType(type || existing.type)
      existing.updatedAt = now
      existing.useCount += 1
      this.#saveEntities()
      return existing
    }
    const entity = {
      id: this.entityData.nextId++,
      name: clean,
      type: normalizeEntityType(type),
      attributes: attrs,
      useCount: 0,
      createdAt: now,
      updatedAt: now,
    }
    this.entityData.entities.push(entity)
    this.#saveEntities()
    return entity
  }

  /** Note that an entity card rode along in a prompt. */
  touchEntity(id) {
    this.#reloadEntitiesIfChanged()
    const e = this.entityData.entities.find(x => x.id === Number(id))
    if (!e) return false
    e.useCount += 1
    e.lastUsedAt = Date.now()
    this.#saveEntities()
    return true
  }

  /** Move one entity card into the recycle bin. Only reachable from the panel / explicit request. */
  removeEntity(id) {
    this.#reloadEntitiesIfChanged()
    const at = this.entityData.entities.findIndex(x => x.id === Number(id))
    if (at < 0) return { ok: false, error: `no entity with id ${id}` }
    const [gone] = this.entityData.entities.splice(at, 1)
    this.#reloadTrashIfChanged()
    const rec = { trashId: this.trashData.nextId++, deletedAt: Date.now(), entity: gone }
    this.trashData.entities.push(rec)
    this.#saveTrash()
    this.#saveEntities()
    return { ok: true, entity: gone, trashId: rec.trashId }
  }

  /* ------------------------------- recycle bin ------------------------------ */

  #loadTrash() {
    const raw = readJson(this.trashFile, null)
    const doc = {
      version: 1,
      nextId: 1,
      entries: raw && Array.isArray(raw.entries) ? raw.entries : [],
      entities: raw && Array.isArray(raw.entities) ? raw.entities : [],
    }
    doc.entries = doc.entries.filter(r => r && r.entry && typeof r.entry === 'object')
    doc.entities = doc.entities.filter(r => r && r.entity && typeof r.entity === 'object')
    const all = [...doc.entries, ...doc.entities]
    let maxId = 0
    for (const rec of all) {
      const n = Number(rec.trashId)
      if (n > 0) { rec.trashId = n; if (n > maxId) maxId = n }
    }
    doc.nextId = Math.max(Number(raw && raw.nextId) || 1, maxId + 1)
    for (const rec of all) {
      if (!(Number(rec.trashId) > 0)) rec.trashId = doc.nextId++
      rec.deletedAt = Number.isFinite(rec.deletedAt) ? rec.deletedAt : 0
    }
    return doc
  }

  #reloadTrashIfChanged() {
    let mtime = null
    try { mtime = fs.statSync(this.trashFile).mtimeMs } catch { this.trashStamp = null; return }
    if (this.trashStamp === null) { this.trashStamp = mtime; return }
    if (mtime === this.trashStamp) return
    this.trashStamp = mtime
    this.trashData = this.#loadTrash()
  }

  #saveTrash() {
    writeJson(this.trashFile, this.trashData)
    try { this.trashStamp = fs.statSync(this.trashFile).mtimeMs } catch { this.trashStamp = null }
  }

  /** Everything currently in the recycle bin, newest first. */
  listTrash() {
    this.#reloadTrashIfChanged()
    const entries = this.trashData.entries.map(r => ({
      trashId: r.trashId,
      deletedAt: r.deletedAt,
      entry: { ...r.entry },
    })).sort((a, b) => b.deletedAt - a.deletedAt)
    const entities = this.trashData.entities.map(r => ({
      trashId: r.trashId,
      deletedAt: r.deletedAt,
      entity: { ...r.entity, attributes: { ...(r.entity.attributes || {}) } },
    })).sort((a, b) => b.deletedAt - a.deletedAt)
    return { entries, entities, total: entries.length + entities.length }
  }

  /** Put a trashed record back, with its original id when that id is still free. */
  restoreTrash(kind, trashId) {
    this.#reloadIfChanged()
    this.#reloadEntitiesIfChanged()
    this.#reloadTrashIfChanged()
    const bucket = String(kind) === 'entity' ? 'entities' : 'entries'
    const at = this.trashData[bucket].findIndex(r => r.trashId === Number(trashId))
    if (at < 0) {
      return { ok: false, error: `no ${bucket === 'entities' ? 'entity' : 'entry'} in the recycle bin with id ${trashId}` }
    }
    const rec = this.trashData[bucket][at]
    // Restore into the live store first. A crash before the trash write leaves
    // a visible duplicate, not a silent loss.
    if (bucket === 'entities') {
      if (this.entityData.entities.some(e => e.id === rec.entity.id)) rec.entity.id = this.entityData.nextId++
      this.entityData.entities.push(rec.entity)
      this.#saveEntities()
    } else {
      if (this.data.entries.some(e => e.id === rec.entry.id)) rec.entry.id = this.data.nextId++
      this.data.entries.push(rec.entry)
      this.#save()
    }
    this.trashData[bucket].splice(at, 1)
    this.#saveTrash()
    return bucket === 'entities' ? { ok: true, entity: rec.entity } : { ok: true, entry: rec.entry }
  }

  /** Erase one trashed record for good. Only the recycle bin's explicit action calls this. */
  purgeTrash(kind, trashId) {
    this.#reloadTrashIfChanged()
    const bucket = String(kind) === 'entity' ? 'entities' : 'entries'
    const at = this.trashData[bucket].findIndex(r => r.trashId === Number(trashId))
    if (at < 0) {
      return { ok: false, error: `no ${bucket === 'entities' ? 'entity' : 'entry'} in the recycle bin with id ${trashId}` }
    }
    const [gone] = this.trashData[bucket].splice(at, 1)
    this.#saveTrash()
    return { ok: true, trashId: gone.trashId, entry: gone.entry, entity: gone.entity }
  }

  /** Erase the whole bin, or one half of it. */
  emptyTrash(kind) {
    this.#reloadTrashIfChanged()
    const which = String(kind || '')
    const removed = { entries: 0, entities: 0 }
    if (which === 'entity' || which === 'entities') {
      removed.entities = this.trashData.entities.length
      this.trashData.entities = []
    } else if (which === 'entry' || which === 'entries') {
      removed.entries = this.trashData.entries.length
      this.trashData.entries = []
    } else {
      removed.entries = this.trashData.entries.length
      removed.entities = this.trashData.entities.length
      this.trashData.entries = []
      this.trashData.entities = []
    }
    this.#saveTrash()
    return { ok: true, removed }
  }

  /** Counts for the panel's badge. */
  trashStats() {
    this.#reloadTrashIfChanged()
    return {
      entries: this.trashData.entries.length,
      entities: this.trashData.entities.length,
      total: this.trashData.entries.length + this.trashData.entities.length,
    }
  }

  /** Entity counts for the status block. */
  entityStats() {
    const list = this.entities()
    const byType = {}
    for (const e of list) byType[e.type] = (byType[e.type] || 0) + 1
    return { total: list.length, byType }
  }

  /**
   * Persist what the last consolidation run decided.
   *
   * Without this the plugin is unfalsifiable from the outside: a run that read a
   * transcript and correctly found nothing to keep leaves exactly the same trace
   * as a run that was never triggered — a moved cursor and no entries. Those are
   * very different facts and the user is entitled to tell them apart without a
   * debugger.
   *
   * Best effort on purpose: a failure to write the report must never fail the
   * run that produced it, so this swallows its own errors.
   */
  recordRun(report) {
    try {
      writeJson(this.lastRunFile, { ...report, at: report && report.at ? report.at : Date.now() })
    } catch { /* the report is diagnostics, not state */ }
  }

  /** The last run report, or null when the plugin has never consolidated. */
  lastRun() {
    const raw = readJson(this.lastRunFile, null)
    return raw && typeof raw === 'object' ? raw : null
  }

  /** Counts for the status block and for tests. */
  stats() {
    this.#reloadIfChanged()
    const inStore = s => this.data.entries.filter(e => e.store === s && !e.archived).length
    return {
      memory: inStore(STORE_USER),
      work: inStore(STORE_WORK),
      self: inStore(STORE_SELF),
      total: this.data.entries.length,
      archived: this.data.entries.filter(e => e.archived).length,
      updatedAt: this.data.meta.updatedAt,
    }
  }
}

/**
 * Limits for an imported document.
 *
 * An import is the one write path that receives a whole file from outside, so
 * it needs its own ceilings: a wrong file should be refused or trimmed, not be
 * allowed to turn one bad upload into an archive the prompt block can no longer
 * fit.
 */
export const IMPORT_MAX_ENTRIES = 10000
export const IMPORT_MAX_ENTITIES = 5000
export const IMPORT_MAX_CONTENT = 4000
export const IMPORT_MAX_NAME = 200
export const IMPORT_MAX_ATTRS = 16000

function nonNegativeInt(value) {
  const n = Math.floor(Number(value))
  return Number.isFinite(n) && n > 0 ? Math.min(n, 1_000_000_000) : 0
}

/** A timestamp that is positive and not in the future; 0 means "never". */
function positiveTime(value, now) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.min(n, now) : 0
}

/**
 * Default weight for a freshly written entry.
 *
 * Three dimensions outrank the rest because losing them costs the most: 纠正 is
 * a lesson already learned once, 安全 is a boundary that should not need
 * rediscovering, and 重要 holds the things the user asked to be reminded of —
 * dates, people, obligations. Android weights 重要 at 0.8 for the same reason;
 * leaving it at 0.5 let a meeting date rank below a passing remark.
 * Everything else starts neutral.
 */
export function defaultImportance(dim) {
  return dim === CORRECTION_DIM || dim === '安全' || dim === '重要' ? 0.8 : 0.5
}

/**
 * Entity types, and the only ones a card may carry.
 *
 * Deliberately short and concrete. A general-purpose "other" bucket fills with
 * things nobody ever looks up again; a closed list makes the consolidator decide
 * which of six kinds of thing it is holding, and makes the panel able to group.
 * `失败经验` earns its own type because "we tried this and it did not work, here
 * is why" is the single most valuable thing a working assistant can remember and
 * it fits neither a fact about the user nor a note about itself.
 */
export const ENTITY_TYPES = ['人物', '地点', '项目', '任务', '技术', '结论', '失败经验']

/** Coerce a type to one of ENTITY_TYPES; unknown types become 结论. */
export function normalizeEntityType(type) {
  const t = String(type == null ? '' : type).trim()
  return ENTITY_TYPES.includes(t) ? t : '结论'
}

/** Parse a JSON string into an object, or {}. Never throws. */
function safeJson(text) {
  try {
    const v = JSON.parse(String(text))
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}
