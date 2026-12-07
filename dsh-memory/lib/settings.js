/**
 * The consolidator's own settings, kept beside the archive.
 *
 * The plugin config in `cordis.patch.yml` is the install's default. This file is
 * the choice a person made in the panel, and it has to win over that default
 * without restarting the host — so it is read at the moment of each call rather
 * than copied into memory at apply().
 *
 * Writes are atomic (temp file + rename in the same directory). A half-written
 * settings file after a crash would fall back to "follow the session" and look
 * exactly like "the choice never saved", which is the failure mode this feature
 * exists to remove.
 */
import fs from 'node:fs'
import path from 'node:path'

export const SETTINGS_NAME = 'settings.json'
/** Long enough for a provider/model identifier, short enough to be a typo guard. */
export const MAX_FIELD = 200

export function settingsFile(dir) {
  return path.join(String(dir || ''), SETTINGS_NAME)
}

/**
 * Trim one identifier, or return null when it cannot be one.
 *
 * Provider and model ids are tokens (`x`, `deepseek-v4.1-flash-1017`); internal
 * whitespace or a control character means the request was malformed rather than
 * that the host has an exotic naming scheme.
 */
export function cleanId(value) {
  const text = String(value == null ? '' : value).trim()
  if (!text) return ''
  if (text.length > MAX_FIELD) return null
  if (/[\u0000-\u001f\u007f\s]/.test(text)) return null
  return text
}

/**
 * Read a settings document.
 *
 * A missing file is the normal "nothing chosen yet" state. A file that exists
 * but cannot be parsed is reported as `error` instead of being silently treated
 * as empty: the user should be told their saved choice is unreadable, not
 * quietly switched back to the default.
 */
export function readSettings(dir) {
  let raw
  try {
    raw = fs.readFileSync(settingsFile(dir), 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') return { provider: '', model: '' }
    return { provider: '', model: '', error: err && err.message ? String(err.message) : 'settings cannot be read' }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { provider: '', model: '', error: 'settings.json is not valid JSON' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { provider: '', model: '', error: 'settings.json is not an object' }
  }
  const provider = cleanId(parsed.provider)
  const model = cleanId(parsed.model)
  if (provider === null || model === null) {
    return { provider: '', model: '', error: 'settings.json holds an invalid provider or model' }
  }
  return { provider, model }
}

/**
 * Persist a choice. Both fields move together on purpose: a provider without a
 * model (or the reverse) is not a route, and storing it would leave the panel
 * showing a selection that can never be called.
 */
export function writeSettings(dir, value) {
  const provider = cleanId(value && value.provider)
  const model = cleanId(value && value.model)
  if (provider === null || model === null) {
    return { ok: false, error: 'provider and model must be single identifiers' }
  }
  if ((provider === '') !== (model === '')) {
    return { ok: false, error: 'provider and model must be set together, or both cleared' }
  }
  const file = settingsFile(dir)
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, `${JSON.stringify({ provider, model, updatedAt: Date.now() }, null, 2)}\n`, { mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch (err) {
    try { fs.unlinkSync(tmp) } catch { /* nothing to clean */ }
    return { ok: false, error: err && err.message ? String(err.message) : 'settings cannot be written' }
  }
  return { ok: true, settings: { provider, model } }
}