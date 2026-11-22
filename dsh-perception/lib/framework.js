/**
 * The seeded filing standard.
 *
 * The text lives in `framework.txt` (copied verbatim from the Android
 * perception archive v1.0) and is read once at module load. Keeping it as a
 * data file means the text can be reviewed/diffed without touching code.
 */
import fs from 'node:fs'

export const FRAMEWORK_TITLE = '_framework'

export const FRAMEWORK_TEXT = (() => {
  try {
    return fs.readFileSync(new URL('./framework.txt', import.meta.url), 'utf8').trim()
  } catch {
    return [
      '# Perception Archive Universal Framework v1.0',
      '',
      'All data comes in exactly 4 forms: object / state / event / task.',
      'The tree has only 4 levels: domain / category / instance / aspect.',
      'Every node uses one format: title + type + summary + free attributes + updated/source/confidence.',
      'File by the three questions; anything that fits none goes to inbox.',
      'The standard never changes because of new data - data finds its own place.',
    ].join('\n')
  }
})()
