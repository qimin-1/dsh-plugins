/**
 * The seeded filing standard.
 *
 * The text lives in `framework.txt` and is read once at module load. Keeping it
 * as a data file means the text can be reviewed/diffed without touching code.
 * v1.0 was the Android phone edition, v2.0 a server re-grounding; v3.0 is
 * environment-neutral: one superset of domain hints and cross-environment
 * examples, so the same standard (and the same backups) read correctly on a
 * phone, a desktop or a server. The store migrates an existing older node once,
 * keeping each old text beside the data under its own version name.
 */
import fs from 'node:fs'

export const FRAMEWORK_TITLE = '_framework'

/** Present in every shipped v3 text; its absence marks a tree still on v1/v2. */
export const FRAMEWORK_MARKER = 'Universal Framework v3.0'

export const FRAMEWORK_TEXT = (() => {
  try {
    return fs.readFileSync(new URL('./framework.txt', import.meta.url), 'utf8').trim()
  } catch {
    return [
      '# Perception Archive Universal Framework v3.0 (environment-neutral)',
      '',
      'All data comes in exactly 4 forms: object / state / event / task.',
      'The tree has only 4 levels: domain / category / instance / aspect.',
      'L1 hints (not a closed set): hosts / services / projects / apps.<app> / persons / events / tasks / files / inbox.',
      'Every node uses one format: title + type + summary + free attributes + updated/source/confidence.',
      'File by the three questions; anything that fits none goes to inbox.',
      'Never write credential values into a node - record where they live.',
      'Appendix examples are illustrations, not observations - never file one as a fact.',
      'The standard never changes because of new data - data finds its own place.',
    ].join('\n')
  }
})()
