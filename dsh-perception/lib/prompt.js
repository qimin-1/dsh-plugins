/**
 * System-prompt contribution: the title skeleton of the perception tree.
 *
 * Only titles are injected each round. Contents stay behind the `perception`
 * tool, which is what keeps the fixed per-turn cost small. The budget is
 * explicit and truncation is always visible (never a silent cut).
 */

export function buildSkeletonBlock(store, config = {}) {
  const skeleton = store.skeleton({
    maxNodes: config.skeletonMaxNodes,
    budgetTokens: config.skeletonBudgetTokens,
  })
  if (!skeleton.text) return ''
  const fid = skeleton.frameworkId
  const pointer = fid > 0
    ? `Filing standard: node #${fid} (_framework) is the universal filing framework ` +
      '(4 data forms / 4 tree levels / one node format / three filing questions) - ' +
      'read it before your first add/update in a conversation, then file everything by it. ' +
      'It is fixed: read-only for you, never edit or delete it.\n'
    : ''
  return [
    '',
    '【Perception records】(a hierarchical map of everything worth knowing about this user\'s environment - titles only, refreshed every round)',
    skeleton.text,
    pointer +
      'Details live behind each id: perception(action=read, id=N). ' +
      'Keep the map growing and accurate with the perception tool - add what you learn, update what changed, ' +
      'delete what no longer holds (a delete moves the subtree to the archive, from where it can be restored at any time; ' +
      'correcting the map never loses anything). ' +
      'Write every title and content in English; proper nouns (app names, places, people, document titles) stay as they are.',
    '',
  ].join('\n')
}

export function skeletonInfo(store, config = {}) {
  const s = store.skeleton({
    maxNodes: config.skeletonMaxNodes,
    budgetTokens: config.skeletonBudgetTokens,
  })
  return { shown: s.shown, total: s.total, tokens: s.tokens, truncated: s.truncated, hidden: s.hidden }
}
