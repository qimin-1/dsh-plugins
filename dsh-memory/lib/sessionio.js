/**
 * The only place this plugin touches the filesystem for session logs.
 *
 * Three calls in total, each on a path that `sessionpaths.js` has already
 * validated: it refused absolute paths, refused any `..` segment, refused
 * anything that resolved outside the configured sessions root, and confirmed the
 * entry is a regular file rather than a link. Splitting it this way keeps the
 * decision (in `sessionpaths.js`, pure and testable) apart from the effect
 * (here), so there is one place to audit and no second path built on the fly.
 */

import fs from 'node:fs'

/**
 * The platform path separator, defined before anything can call `isUnder`.
 *
 * Hoisting rules make this load-bearing: a `const` used by a function that is
 * called during module evaluation would be in its temporal dead zone, and the
 * symptom is a comparison that quietly returns false rather than an error.
 */
const SEPARATOR = process.platform === 'win32' ? '\\' : '/'

/**
 * True when `child` is `root` or below it, given canonical inputs.
 *
 * This is the authoritative containment test: both arguments must already be
 * absolute with links resolved, and the comparison stops at a separator
 * boundary so a sibling named with a shared prefix is not mistaken for a child.
 */
export function isUnder(root, child, sep) {
  if (typeof root !== 'string' || typeof child !== 'string') return false
  if (!root || !child) return false
  const s = sep || SEPARATOR
  const r = root.endsWith(s) ? root.slice(0, -1) : root
  return child === r || child.startsWith(r + s)
}

/** File names the session store produces. */
const LOG_NAME = /^session(\.[a-z0-9]+)?\.jsonl\.zstd$/

/** True for a file name this plugin is willing to open. */
export function isSessionLogName(name) {
  return typeof name === 'string' && LOG_NAME.test(name)
}

/** Generation key: session.v4.jsonl.zstd beats v3 beats none. */
export function versionRank(name) {
  const m = /\.v(\d+)\./.exec(String(name || ''))
  return m ? Number(m[1]) : 0
}

/** The newest usable log among several generations of the same session. */
export function newestLog(names) {
  const usable = (Array.isArray(names) ? names : []).filter(isSessionLogName)
  if (usable.length === 0) return null
  usable.sort((a, b) => versionRank(a) - versionRank(b))
  return usable[usable.length - 1]
}

/** Read one whole file. Returns `{ ok, buffer }` or `{ ok: false, error }`. */
export function readWholeFile(validatedPath) {
  try {
    return { ok: true, buffer: fs.readFileSync(validatedPath) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** List one directory. Returns an array, empty when it cannot be read. */
export function listDir(validatedPath) {
  try {
    return fs.readdirSync(validatedPath)
  } catch {
    return []
  }
}

/**
 * Canonicalise a path that must already live under `rootReal`.
 *
 * Returns the canonical string, or null when the path does not resolve inside
 * the root or is not a regular directory. Links are resolved, so a workspace
 * that points elsewhere is refused instead of followed.
 */
export function canonicalDirUnder(rootReal, candidate, { followLinks = true } = {}) {
  let real
  try {
    real = followLinks ? fs.realpathSync(candidate) : candidate
  } catch {
    return null
  }
  if (!isUnder(rootReal, real)) return null
  let st
  try {
    st = fs.lstatSync(candidate)
  } catch {
    return null
  }
  if (!st.isDirectory()) return null
  return real
}

/** Canonicalise a regular file that must already live under `rootReal`. */
export function canonicalFileUnder(rootReal, candidate) {
  let real
  try {
    real = fs.realpathSync(candidate)
  } catch {
    return null
  }
  if (real !== candidate) return null // a link resolving elsewhere
  if (!isUnder(rootReal, real)) return null
  let st
  try {
    st = fs.lstatSync(candidate)
  } catch {
    return null
  }
  if (!st.isFile()) return null
  return { path: real, mtimeMs: st.mtimeMs, size: st.size }
}
