/**
 * dsh-perception - host half.
 *
 * Owns the persistent perception tree, registers the `perception` tool, adds
 * the title-skeleton prompt section, and exposes exact Fetch routes for the
 * web page. Everything is effect-scoped: unloading the plugin removes the
 * section, the tool and every route; the data file stays on disk.
 */
import { PerceptionStore } from './store.js'
import { scopedPromptText } from './session-scope.js'
import { buildSkeletonBlock } from './prompt.js'
import { createPerceptionTool } from './tools.js'
import { registerPerceptionRoutes } from './http.js'

export const name = 'dsh-perception'

export const inject = ['tools', 'systemPrompt', 'connection']

export const DEFAULT_CONFIG = {
  /** Where tree.json lives; defaults to $DSH_HOME/perception. */
  dataDir: '',
  /** Hard cap on skeleton nodes injected each round. */
  skeletonMaxNodes: 5000,
  /** Hard cap on skeleton tokens injected each round. */
  skeletonBudgetTokens: 20000,
  /** Prompt section order (ascending; lower comes earlier). */
  promptOrder: 55,
  /** Cap used by the tree action and branch walks. */
  treeMaxNodes: 5000,
}

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...(config || {}) }
  const store = new PerceptionStore({ dataDir: cfg.dataDir || undefined })

  ctx.effect(
    () => ctx.systemPrompt.section({
      name: 'perception.records',
      order: cfg.promptOrder,
      // A Bot sees its room, not the operator's machine map (see session-scope.js).
      text: scopedPromptText({
        injectIntoBots: cfg.injectIntoBots === true,
        body: () => buildSkeletonBlock(store, cfg),
      }),
    }),
    'dsh-perception: prompt section',
  )

  ctx.effect(
    () => ctx.tools.register(createPerceptionTool(store, cfg)),
    'dsh-perception: perception tool',
  )

  registerPerceptionRoutes(ctx, store, cfg)
}
