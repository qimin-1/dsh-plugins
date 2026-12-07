/**
 * Contract tests for the client half.
 *
 * These exist because the panel was shipped once and could not be found. The
 * module loaded, `apply()` ran (a counter in `window` proved it), `ctx.slots`
 * and `ctx.layout` were both present — and the sidebar still had no row for it.
 *
 * The cause: a page is registered under `main`, but the row that opens the page
 * is a separate `sidebar.panellist` registration, and the host only shows the
 * row when it is produced inside the `main` injection. Registering `main` alone
 * gives a page nothing links to, which looks exactly like a plugin that failed
 * to load.
 *
 * None of that is visible to a render test — it is a shape of registration, so
 * it is tested as a shape.
 *
 * A second round of defects was found by looking at the rendered panel instead
 * of the source: the theme tokens were invented (`--dsh-*`, which the host does
 * not publish, so the dark fallbacks won on a white page), and the dimension
 * palette measured under 3:1 against white. Those are checked here by computing
 * contrast, because "looks fine to me" is what let both through.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const pluginDir = path.resolve(here, '..')
const clientFile = path.join(pluginDir, 'lib', 'client.js')

/**
 * Load the client bundle the way the host does: a `__ModuleLoader__` that takes
 * `{ id, factory }`, and a `require` that resolves `react`. Returns the exports
 * plus every slot call that happened, tagged with where it came from.
 */
let loadCount = 0

async function loadClient() {
  let captured = null
  globalThis.window = {
    __ModuleLoader__: {
      load(spec) {
        captured = spec
      },
    },
  }

  // A cache-busting query so a second load re-runs the module body instead of
  // returning the namespace the first import produced.
  loadCount += 1
  await import(`${pathToFileURL(clientFile).href}?n=${loadCount}`)

  assert.ok(captured, 'the module must call window.__ModuleLoader__.load')
  assert.equal(captured.id, 'dsh-memory', 'the bundle id is how the host names the plugin')

  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [undefined, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (v) => ({ current: v }),
  }
  const requireFn = (name) => {
    if (name === 'react') return React
    throw new Error(`unexpected require(${JSON.stringify(name)})`)
  }

  const exports = captured.factory(requireFn)
  return { exports, window: globalThis.window }
}

/** A slot host that records each call with the injection stack it was made under. */
function makeSlots() {
  const stack = []
  const registers = []
  const injects = []
  const slots = {
    inject(name, fn) {
      injects.push(name)
      stack.push(name)
      try {
        const result = fn()
        // The host treats the returned value as a disposer (or a promise of one).
        return result
      } finally {
        stack.pop()
      }
    },
    register(seat, component) {
      registers.push({ seat, component, under: [...stack] })
      return () => {
        const at = registers.findIndex((r) => r.seat === seat)
        if (at >= 0) registers.splice(at, 1)
      }
    },
  }
  return { slots, injects, registers }
}

const ctxFor = (slots) => ({ slots, layout: {} })

test('the panel registers a page and the sidebar row that opens it', async () => {
  const { exports } = await loadClient()
  assert.equal(typeof exports.apply, 'function')
  assert.equal(exports.name, 'dsh-memory')

  const { slots, registers } = makeSlots()
  exports.apply(ctxFor(slots))

  const page = registers.find((r) => r.seat.name === 'main')
  const row = registers.find((r) => r.seat.name === 'sidebar.panellist')
  assert.ok(page, 'a `main` page is the panel itself')
  assert.ok(row, 'a `sidebar.panellist` row is the only way to reach it')
})

test('the sidebar row points at the page key, so the click lands', async () => {
  // Two independent constants would drift; one shared id is what keeps the row
  // and the page tied together. A mismatch is a row that opens nothing.
  const { exports } = await loadClient()
  const { slots, registers } = makeSlots()
  exports.apply(ctxFor(slots))

  const page = registers.find((r) => r.seat.name === 'main')
  const row = registers.find((r) => r.seat.name === 'sidebar.panellist')
  assert.equal(typeof page.seat.key, 'string')
  assert.equal(row.seat.id, page.seat.key)

  assert.equal(typeof row.seat.order, 'number', 'the sidebar sorts by this')
  assert.equal(typeof row.seat.label, 'function', 'the label is read lazily for i18n')
  assert.equal(row.seat.label(), '长期记忆')
  assert.equal(typeof row.component, 'function', 'a row needs a component to draw')
  assert.equal(typeof page.component, 'function', 'a page needs a component to draw')
})

test('the row is registered inside the main injection, which is what makes it appear', async () => {
  // This is the fix, expressed as a test. Registered at the top level the row is
  // accepted by `register()` and never rendered — a silent no-op, which is how
  // the first version lost three deploys to a panel nobody could find.
  //
  // Both seats land inside the nested callback, matching the host's own panels
  // (dsh-mnemon registers its page and its row the same way). What matters is
  // that the row's path runs *through* `main`, never beside it.
  const { exports } = await loadClient()
  const { slots, registers, injects } = makeSlots()
  exports.apply(ctxFor(slots))

  const page = registers.find((r) => r.seat.name === 'main')
  const row = registers.find((r) => r.seat.name === 'sidebar.panellist')
  assert.ok(page.under.includes('main'), 'the page needs a `main` seat')
  assert.ok(
    row.under.includes('main'),
    'the row must be registered inside the main injection, not at the top level',
  )
  assert.deepEqual(row.under, ['main', 'sidebar.panellist'], 'main first, row second')
  assert.deepEqual(injects, ['main', 'sidebar.panellist'], 'one injection each, main first')
})

test('unloading the plugin removes both registrations', async () => {
  // An effect that leaves a row behind answers a click with a page that no
  // longer exists. Unload has to take the pair down together.
  const { exports } = await loadClient()
  const down = []
  const slots = {
    // Mirrors the host: `inject` returns whatever the callback returns, which
    // for a nested injection is the inner injection's disposable.
    inject(name, fn) {
      const inner = fn()
      return () => {
        if (typeof inner === 'function') inner()
      }
    },
    register(seat) {
      return () => down.push(seat.name)
    },
  }
  const dispose = exports.apply({ slots, layout: {} })
  assert.equal(typeof dispose, 'function', 'apply must hand the host a disposer')

  assert.deepEqual(down, [], 'nothing is torn down while the plugin is loaded')
  dispose()
  assert.deepEqual(down.sort(), ['main', 'sidebar.panellist'], 'both seats are released')
})

test('the diagnostic says apply ran, and says it without throwing', async () => {
  // A client module that loads but never applies is indistinguishable from one
  // that never loaded: the panel is just absent. The published diagnostic is how
  // a headless check tells those two apart.
  const { exports, window } = await loadClient()
  const { slots } = makeSlots()
  exports.apply(ctxFor(slots))

  assert.equal(typeof window.__dshMemory, 'object', 'apply publishes its own trace')
  assert.equal(window.__dshMemory.applies, 1)
  assert.equal(window.__dshMemory.hasSlots, true)
  assert.equal(window.__dshMemory.hasLayout, true)
  assert.equal(typeof window.__dshMemory.at, 'number')

  // A live patch reload applies twice without unloading; the counter must climb
  // rather than reset, or the trace reads as a fresh boot when it is not.
  exports.apply(ctxFor(makeSlots().slots))
  assert.equal(window.__dshMemory.applies, 2)
})

test('the client declares exactly the modules package.json injects', async () => {
  // The server half of this plugin lost three deploys to one missing name in an
  // inject list (`connection`). The same failure here is `ctx.slots` undefined,
  // so the two lists are checked against each other rather than by eye.
  const { exports } = await loadClient()
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'))
  const declared = manifest.dsh.client.inject.map((m) => {
    const m2 = /dsh-client-ui-([a-z-]+)$/.exec(m)
    assert.ok(m2, `unrecognised client dependency: ${m}`)
    return m2[1]
  })
  assert.deepEqual([...exports.inject].sort(), [...declared].sort())
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.ok(manifest.exports['./client'], 'the bundle must be reachable as an export')
})

/* ------------------------------ colour contrast ----------------------------- */

/**
 * WCAG relative luminance and contrast ratio.
 *
 * Implemented here rather than trusted from the panel: a palette that "looks
 * fine" measured 1.92:1 on the real page, which is the whole reason this test
 * exists. The number is the deliverable, not the adjective.
 */
function luminance(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  assert.ok(m, `not a 6-digit hex colour: ${hex}`)
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** The page is white in the product's default (light) theme. */
const PAGE = '#ffffff'

/** 11px text is "small text": WCAG AA asks for 4.5:1. */
const AA_SMALL = 4.5

test('every dimension and entity chip is readable on the light theme', async () => {
  // Measure what actually renders, not the base literal: dimColor wraps the hue
  // in a mix toward the theme foreground, and the Chip draws that colour as text
  // on a 13% tint of itself. Both the mix and the self-tint change the ratio.
  const { exports } = await loadClient()
  const { dimColor, entityColor, DIM_COLOR, ENTITY_COLOR } = exports.__palette

  const failures = []
  const check = (expr, name) => {
    const color = resolveOnTheme(expr, LIGHT_TOKENS, name)
    for (const [sn, surf] of Object.entries(SURFACES.light)) {
      const chipBg = blendHex(color, surf, 13)
      const ratio = contrast(color, chipBg)
      if (ratio < AA_SMALL) failures.push(`${name} on ${sn}: ${ratio.toFixed(2)}:1`)
    }
  }
  for (const dim of Object.keys(DIM_COLOR)) check(dimColor(dim), `dim ${dim}`)
  for (const t of Object.keys(ENTITY_COLOR)) check(entityColor(t), `entity ${t}`)
  check(dimColor('__unknown__'), 'dim fallback')
  assert.deepEqual(failures, [], `below ${AA_SMALL}:1 — ${failures.join(', ')}`)
})

test('status text colours clear AA where they are used as text', async () => {
  // The status palette is designed for borders and fills. Three of its members
  // fail as 11px text on white (#f59e0b 2.15:1, #dd8629 2.79:1, #4176e6
  // 4.23:1), so the panel mixes each toward the theme foreground instead of
  // using them raw. This resolves that mix against the light theme and measures
  // the result — the whole point is that the *rendered* colour passes.
  const { exports } = await loadClient()
  const theme = exports.__theme

  for (const key of ['warnText', 'goodText', 'danger', 'user', 'work', 'self', 'accentText']) {
    const resolved = resolveOnLightTheme(theme[key], `theme.${key}`)
    const ratio = contrast(resolved, PAGE)
    assert.ok(
      ratio >= AA_SMALL,
      `theme.${key} resolves to ${resolved} = ${ratio.toFixed(2)}:1 on white, below ${AA_SMALL}`,
    )
  }

  // A filled button draws white on `accentFill`, so that pair is measured too.
  const fill = resolveOnLightTheme(theme.accentFill, 'theme.accentFill')
  assert.ok(
    contrast('#ffffff', fill) >= AA_SMALL,
    `white on accentFill (${fill}) is ${contrast('#ffffff', fill).toFixed(2)}:1`,
  )
})

/**
 * Resolve a theme value against the light theme the product ships.
 *
 * Every `var(--token, fallback)` becomes its fallback, and every `color-mix`
 * is evaluated. That is what the browser does here, because none of these
 * tokens are the ones the panel reads for a *missing* value — the fallbacks are
 * exactly what a light-theme render uses.
 */
function resolveOnLightTheme(value, label) {
  assert.equal(typeof value, 'string', `${label} is not a string`)

  // Outer color-mix first: `color-mix(in srgb, A p%, B)`.
  const mix = /^color-mix\(in srgb,\s*(.+?)\s+(\d+(?:\.\d+)?)%,\s*(.+)\)$/i.exec(value)
  if (mix) {
    const a = resolveOnLightTheme(mix[1], `${label} › mix operand`)
    const b = resolveOnLightTheme(mix[3], `${label} › mix base`)
    return blendHex(a, b, Number(mix[2]))
  }

  const v = /^var\((--[a-z0-9-]+),\s*(#[0-9a-f]{6})\)$/i.exec(value)
  if (v) return v[2].toLowerCase()

  throw new Error(`${label}: cannot resolve ${value}`)
}

/** Mix two opaque hex colours the way `color-mix(in srgb, a pct%, b)` does. */
function blendHex(a, b, pct) {
  assert.match(a, /^#[0-9a-f]{6}$/i, `not opaque: ${a}`)
  assert.match(b, /^#[0-9a-f]{6}$/i, `not opaque: ${b}`)
  const channel = (i) => {
    const from = parseInt(a.slice(i, i + 2), 16)
    const to = parseInt(b.slice(i, i + 2), 16)
    return Math.round(from * (pct / 100) + to * (1 - pct / 100))
  }
  return '#' + [1, 3, 5].map((i) => channel(i).toString(16).padStart(2, '0')).join('')
}

/* ------------------------- the host's two themes -------------------------- */

/**
 * The actual `--dsw-alias-*` values the host publishes, read from its
 * ui-theme/design-platform.css. The light values equal the panel's hard-coded
 * fallbacks; the dark values are what `body[data-ds-dark-theme]` switches to.
 * Having both lets the contrast tests resolve a colour the way the browser does
 * on each theme, instead of trusting that a mix tuned on white survives dark.
 */
const LIGHT_TOKENS = {
  '--dsw-alias-bg-base': '#ffffff',
  '--dsw-alias-card-fill': '#fafafa',
  '--dsw-alias-label-primary': '#0f1115',
  '--dsw-alias-label-secondary': '#61666b',
  '--dsw-alias-label-primary-inverted': '#ffffff',
  '--dsw-alias-link': '#4176e6',
  '--dsw-alias-state-business-primary': '#4176e6',
  '--dsw-alias-state-warn-primary': '#f59e0b',
  '--dsw-alias-state-warn-label': '#dd8629',
  '--dsw-alias-state-done-primary': '#7c3aed',
  '--dsw-alias-state-error-primary': '#ec1313',
  '--dsw-alias-state-success-primary': '#22c55e',
}
const DARK_TOKENS = {
  '--dsw-alias-bg-base': '#151517',
  '--dsw-alias-card-fill': '#212123',
  '--dsw-alias-label-primary': '#f9fafb',
  '--dsw-alias-label-secondary': '#cfd3d6',
  '--dsw-alias-label-primary-inverted': '#353638',
  '--dsw-alias-link': '#7aaaff',
  '--dsw-alias-state-business-primary': '#7aaaff',
  '--dsw-alias-state-warn-primary': '#f59e0b',
  '--dsw-alias-state-warn-label': '#dd8629',
  '--dsw-alias-state-done-primary': '#a78bfa',
  '--dsw-alias-state-error-primary': '#f25a5a',
  '--dsw-alias-state-success-primary': '#22c55e',
}
/**
 * Surfaces a chip or label can sit on. `card2` is the dark theme's hover/archived
 * fill and is the lightest of the three, so it is the worst case for light text;
 * archived rows use it (Entry: `entry.archived ? C.card2 : C.card`), which is why
 * the dimension mix is tuned against it rather than against the card alone.
 */
const SURFACES = {
  light: { bg: '#ffffff', card: '#fafafa' },
  dark: { bg: '#151517', card: '#212123', card2: '#353638' },
}

/** Resolve a theme value against a given token table (light or dark). */
function resolveOnTheme(value, tokens, label) {
  assert.equal(typeof value, 'string', `${label} is not a string`)
  const mix = /^color-mix\(in srgb,\s*(.+?)\s+(\d+(?:\.\d+)?)%,\s*(.+)\)$/i.exec(value)
  if (mix) {
    const a = resolveOnTheme(mix[1], tokens, `${label} › mix operand`)
    const b = resolveOnTheme(mix[3], tokens, `${label} › mix base`)
    return blendHex(a, b, Number(mix[2]))
  }
  const v = /^var\((--[a-z0-9-]+),\s*(#[0-9a-f]{6})\)$/i.exec(value)
  if (v) return (tokens[v[1]] || v[2]).toLowerCase()
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase()
  throw new Error(`${label}: cannot resolve ${value}`)
}

test('every dimension and entity chip is readable on the DARK theme', async () => {
  // The defect this guards: the dimension literals are deep tones picked for a
  // white page. On the dark card they measured 1.7–3.3:1 — unreadable chips.
  // dimColor now mixes each toward the dark theme's light foreground; this
  // resolves that mix on the real dark tokens and measures the rendered chip
  // (text on its own 13% tint) against every surface it can sit on, card2 included.
  const { exports } = await loadClient()
  const { dimColor, entityColor, DIM_COLOR, ENTITY_COLOR } = exports.__palette

  const failures = []
  const check = (expr, name) => {
    const color = resolveOnTheme(expr, DARK_TOKENS, name)
    for (const [sn, surf] of Object.entries(SURFACES.dark)) {
      const chipBg = blendHex(color, surf, 13)
      const ratio = contrast(color, chipBg)
      if (ratio < AA_SMALL) failures.push(`${name} on ${sn}: ${ratio.toFixed(2)}:1`)
    }
  }
  for (const dim of Object.keys(DIM_COLOR)) check(dimColor(dim), `dim ${dim}`)
  for (const t of Object.keys(ENTITY_COLOR)) check(entityColor(t), `entity ${t}`)
  check(dimColor('__unknown__'), 'dim fallback')
  assert.deepEqual(failures, [], `DARK below ${AA_SMALL}:1 — ${failures.join(', ')}`)
})

test('status text, entity headers and the filled button clear AA on the DARK theme', async () => {
  const { exports } = await loadClient()
  const theme = exports.__theme
  const { entityColor, ENTITY_COLOR } = exports.__palette

  // Status colours used as small text, on every dark surface.
  for (const key of ['warnText', 'goodText', 'danger', 'user', 'work', 'self', 'accentText']) {
    const resolved = resolveOnTheme(theme[key], DARK_TOKENS, `theme.${key}`)
    for (const [sn, surf] of Object.entries(SURFACES.dark)) {
      const r = contrast(resolved, surf)
      assert.ok(r >= AA_SMALL, `theme.${key} on dark ${sn} = ${r.toFixed(2)}:1, below ${AA_SMALL}`)
    }
  }

  // Entity type group headers draw entityColor as plain text (no chip tint).
  for (const t of Object.keys(ENTITY_COLOR)) {
    const c = resolveOnTheme(entityColor(t), DARK_TOKENS, `entity ${t}`)
    for (const [sn, surf] of Object.entries(SURFACES.dark)) {
      const r = contrast(c, surf)
      assert.ok(r >= AA_SMALL, `entity ${t} plain text on dark ${sn} = ${r.toFixed(2)}:1`)
    }
  }

  // Primary and secondary text on every dark surface.
  for (const key of ['text', 'dim']) {
    const c = resolveOnTheme(theme[key], DARK_TOKENS, `theme.${key}`)
    for (const [sn, surf] of Object.entries(SURFACES.dark)) {
      const r = contrast(c, surf)
      assert.ok(r >= AA_SMALL, `theme.${key} on dark ${sn} = ${r.toFixed(2)}:1`)
    }
  }

  // The filled button draws onAccent on accentFill. accentFill adapts (deep on
  // light, pale on dark), so the ink must adapt too — white on the pale dark fill
  // is 2.0:1. label-primary-inverted is white on light and dark on dark.
  for (const [name, tokens] of [['light', LIGHT_TOKENS], ['dark', DARK_TOKENS]]) {
    const fill = resolveOnTheme(theme.accentFill, tokens, `${name} accentFill`)
    const ink = resolveOnTheme(theme.onAccent, tokens, `${name} onAccent`)
    const r = contrast(ink, fill)
    assert.ok(r >= AA_SMALL, `${name}: onAccent ${ink} on accentFill ${fill} = ${r.toFixed(2)}:1`)
  }
})

test('the glass chrome keeps its secondary ink readable over the dark canvas', async () => {
  // The star chart's HUD / legend / drawer float on a translucent card over the
  // always-dark canvas. The surface a label actually sits on is the card fill
  // composites over near-black — not the card alone. At 88% glass that landed on
  // #dcdcdc on light and C.dim fell to 4.25:1 (a real defect the browser pass
  // caught). This composites the glass over the canvas base on both themes and
  // measures the rendered ink, so the opacity cannot drift back under the bar.
  const { exports } = await loadClient()
  const theme = exports.__theme
  const { GLASS_MIX, CANVAS_BASE } = exports.__graph
  assert.ok(GLASS_MIX >= 90 && GLASS_MIX <= 100, `glass opacity out of range: ${GLASS_MIX}`)

  for (const [name, tokens] of [['light', LIGHT_TOKENS], ['dark', DARK_TOKENS]]) {
    const card = resolveOnTheme(theme.card, tokens, `${name} card`)
    const glassBg = blendHex(card, CANVAS_BASE, GLASS_MIX)
    for (const key of ['dim', 'text']) {
      const ink = resolveOnTheme(theme[key], tokens, `${name} ${key}`)
      const r = contrast(ink, glassBg)
      assert.ok(r >= AA_SMALL, `${name}: theme.${key} on glass ${glassBg} = ${r.toFixed(2)}:1, below ${AA_SMALL}`)
    }
  }
})

test('the palette covers every dimension the store can produce', async () => {
  // A dimension with no colour falls back to grey, which is fine visually and
  // wrong informationally: the whole point of the chips is grouping.
  const { exports } = await loadClient()
  const { DIM_COLOR, ENTITY_COLOR } = exports.__palette
  const dims = await import(pathToFileURL(path.join(pluginDir, 'lib', 'dims.js')).href)
  const known = [
    ...(dims.USER_DIMS || []), ...(dims.WORK_DIMS || []), ...(dims.SELF_DIMS || []),
  ]
  assert.ok(known.length >= 23, `expected the full dimension list, got ${known.length}`)
  const missing = known.filter((d) => !DIM_COLOR[d])
  assert.deepEqual(missing, [], `no colour for: ${missing.join(', ')}`)

  // Entity types are the same promise in a different vocabulary.
  const store = await import(pathToFileURL(path.join(pluginDir, 'lib', 'store.js')).href)
  const missingEntities = (store.ENTITY_TYPES || []).filter((t) => !ENTITY_COLOR[t])
  assert.deepEqual(missingEntities, [], `no colour for entity type: ${missingEntities.join(', ')}`)
})

test('the theme reads tokens the host actually publishes', async () => {
  // The first version asked for `--dsh-bg` and friends. The host publishes
  // `--dsw-alias-*`; unknown properties resolve to nothing, the dark fallbacks
  // won, and the panel drew white-on-white. A token name that nobody defines is
  // not a style choice, it is a bug that renders.
  const { exports } = await loadClient()
  const theme = exports.__theme
  const invented = []
  for (const [key, value] of Object.entries(theme)) {
    if (typeof value !== 'string') continue
    for (const name of value.match(/--[a-z0-9-]+/g) || []) {
      if (!name.startsWith('--dsw-')) invented.push(`${key}: ${name}`)
    }
  }
  assert.deepEqual(invented, [], `not a host token: ${invented.join(', ')}`)
})

test('the hard-coded fallbacks assume the light theme the product ships', async () => {
  // The fallback is what renders whenever a token is missing, so it has to be
  // right on its own. A dark fallback under a white page is exactly the defect
  // this guards.
  //
  // Surfaces and text are judged by different rules: a surface should be light
  // (it is the page), text should be dark (it is read against it). Checking both
  // with one contrast number would either pass white-on-white or fail it for the
  // wrong reason.
  const { exports } = await loadClient()
  const theme = exports.__theme

  const fallbackOf = (key) => {
    const value = theme[key]
    assert.ok(value, `${key} is missing`)
    const m = /,\s*(#[0-9a-f]{6}|rgba?\([^)]*\))\s*\)$/i.exec(value)
    assert.ok(m, `${key} needs an explicit fallback: ${value}`)
    return m[1]
  }

  for (const key of ['bg', 'card', 'card2']) {
    const hex = fallbackOf(key)
    assert.ok(hex.startsWith('#'), `${key}'s fallback should be an opaque surface: ${hex}`)
    assert.ok(
      luminance(hex) > 0.8,
      `${key}'s fallback ${hex} is a dark surface, but the product ships light`,
    )
  }

  for (const key of ['text', 'dim']) {
    const hex = fallbackOf(key)
    assert.ok(hex.startsWith('#'), `${key}'s fallback should be an opaque colour: ${hex}`)
    assert.ok(
      contrast(hex, PAGE) >= AA_SMALL,
      `${key}'s fallback ${hex} is below ${AA_SMALL}:1 on white`,
    )
  }

  // The border only has to be visible, not readable.
  assert.ok(fallbackOf('line'), 'line needs a fallback')
})

test('hooks that are not destructured are always called through React', () => {
  // A bare `useRef` is a ReferenceError at render time, and it takes the whole
  // panel down to a blank page — which is exactly what shipped once with the
  // batch-selection feature before the browser check caught it. `useState` and
  // friends are destructured at the top of the module; anything else has to be
  // namespaced.
  const source = fs.readFileSync(clientFile, 'utf8')
  for (const hook of ['useRef', 'useReducer', 'useLayoutEffect', 'useContext', 'useTransition', 'useDeferredValue', 'useId']) {
    const bare = new RegExp(`(?<!React\\.)\\b${hook}\\s*\\(`)
    assert.equal(bare.test(source), false, `${hook} must be called as React.${hook}`)
  }
})
