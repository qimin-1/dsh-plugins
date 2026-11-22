/**
 * dsh-memory — client half: the memory panel.
 *
 * Self-contained: no graphics library, no CSS framework, no build step. The
 * whole file is a factory the host's module loader calls with a
 * `require` that resolves `react`.
 *
 * What it shows, and why it is shaped that way:
 *
 * · Two stores side by side, not one list. The distinction between "what it
 *   knows about me" and "what it wrote about itself" is the whole design, and a
 *   merged list would hide it.
 * · Every entry carries its counters and its score. A memory that is never
 *   recalled and a memory that is recalled every day should not look alike;
 *   `exposures` next to `recalls` is what makes the difference visible rather
 *   than theoretical.
 * · The budget bar is a safety cap being reported honestly, not a progress bar.
 *   Filling it is not an achievement.
 * · 纠正 entries are marked and the editor refuses to rewrite them, matching
 *   the store. A panel that offered an edit the server would reject is worse
 *   than one that explains why there is no edit.
 */
window.__ModuleLoader__.load({
  id: 'dsh-memory',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo } = React

    const PANEL_ID = 'dsh-memory'
    const inject = ['slots', 'layout']

    /* -------------------------------- theme -------------------------------- */

    /**
     * Colours come from the host's own tokens, with a light-theme fallback.
     *
     * An earlier version guessed at `--dsh-bg` / `--dsh-text` and defaulted them
     * to a dark palette. Neither variable exists: the host publishes
     * `--dsw-alias-*`. The custom properties resolved to nothing, the defaults
     * won, and the panel drew near-white text on the product's white page — the
     * panel worked, and was nearly unreadable.
     *
     * So: read what the host actually publishes, and make the hard-coded
     * fallback match the theme it is falling back *to*, which is light. A wrong
     * fallback here is not cosmetic — it is the difference between a panel that
     * can be read and one that cannot.
     */
    const C = {
      bg: 'var(--dsw-alias-bg-base, #ffffff)',
      card: 'var(--dsw-alias-card-fill, #fafafa)',
      card2: 'var(--dsw-alias-interactive-bg-hover-solid, #f1f3f5)',
      line: 'var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1))',
      text: 'var(--dsw-alias-label-primary, #0f1115)',
      dim: 'var(--dsw-alias-label-secondary, #61666b)',
      accent: 'var(--dsw-alias-link, #4176e6)',
      accentBorder: 'color-mix(in srgb, var(--dsw-alias-link, #4176e6) 40%, transparent)',
      /*
       * Every colour used as small text is mixed toward the theme's own
       * foreground before it reaches the screen.
       *
       * The host's status and link colours are chosen for fills, borders and
       * large type. On the light theme they measure 4.23:1 (#4176e6 as an 11px
       * label) and 2.79:1 (#dd8629 as an 11.5px headline) — legible as design,
       * not as text. Rather than hard-code a darker literal, which would be
       * wrong the moment the theme goes dark, each one is pulled toward
       * `label-primary`: on light that darkens it, on dark that lightens it.
       * The percentages were tuned against white and verified by
       * test/client.test.mjs, which computes the ratio instead of trusting this.
       */
      user: 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #4176e6) 82%, var(--dsw-alias-label-primary, #0f1115))',
      work: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 62%, var(--dsw-alias-label-primary, #0f1115))',
      self: 'color-mix(in srgb, var(--dsw-alias-state-done-primary, #7c3aed) 82%, var(--dsw-alias-label-primary, #0f1115))',
      warn: 'var(--dsw-alias-state-warn-primary, #f59e0b)',
      warnText: 'color-mix(in srgb, var(--dsw-alias-state-warn-label, #dd8629) 62%, var(--dsw-alias-label-primary, #0f1115))',
      goodText: 'color-mix(in srgb, var(--dsw-alias-state-success-primary, #22c55e) 60%, var(--dsw-alias-label-primary, #0f1115))',
      /*
       * Text-weight red and accent.
       *
       * #ec1313 measures 4.4965:1 on white — nominally AA and a hair under it
       * once rounded — and #4176e6 measures 4.23:1. Both are fine as borders, so
       * the tint/border tokens keep the host values; text gets the mixed ones.
       */
      accentText: 'color-mix(in srgb, var(--dsw-alias-link, #4176e6) 82%, var(--dsw-alias-label-primary, #0f1115))',
      // 70% rather than 82%: the danger label sits on archived rows too, whose
      // fill is the lighter `card2`. At 82% the dark-theme red measures 4.44:1
      // there — a hair under the bar; 70% lifts it to 5.1:1 (and 7.2:1 on light).
      danger: 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #ec1313) 70%, var(--dsw-alias-label-primary, #0f1115))',
      /**
       * The fill behind `onAccent`. #4176e6 gives white text only 4.23:1, so the
       * filled button darkens its own background rather than shrinking the label.
       */
      accentFill: 'color-mix(in srgb, var(--dsw-alias-link, #4176e6) 82%, var(--dsw-alias-label-primary, #0f1115))',
      good: 'var(--dsw-alias-state-success-primary, #22c55e)',
      goodBg: 'var(--dsw-alias-state-success-tertiary, #e6faed)',
      /**
       * Text drawn on top of a filled accent button. `accentFill` mixes the link
       * toward `label-primary`, so on light it is a deep blue (white reads on it)
       * but on dark it lifts to a pale blue — and white on pale blue is 2.0:1.
       * The host's `label-on-color` stays white on both themes, so it cannot be
       * used here. `label-primary-inverted` is the token built for exactly this:
       * white on the light theme, a dark tone on the dark theme, so the label
       * contrasts the adaptive fill whichever way the theme goes (5.6:1 / 6.0:1).
       */
      onAccent: 'var(--dsw-alias-label-primary-inverted, #ffffff)',
      /*
       * Tints are mixed, not concatenated.
       *
       * `C.accent + '18'` worked while these were hex literals and silently
       * becomes an invalid colour the moment a token is a `var()` — the browser
       * drops the whole declaration and the element falls back to transparent.
       * `color-mix` takes a token and an alpha as two typed arguments, so it
       * keeps working whichever the value turns out to be.
       */
      accentTint: 'color-mix(in srgb, var(--dsw-alias-link, #4176e6) 9%, transparent)',
      dangerTint: 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #ec1313) 9%, transparent)',
      dangerBorder: 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #ec1313) 27%, transparent)',
      goodTint: 'color-mix(in srgb, var(--dsw-alias-state-success-primary, #22c55e) 7%, transparent)',
      goodBorder: 'color-mix(in srgb, var(--dsw-alias-state-success-primary, #22c55e) 20%, transparent)',
      warnTint: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 7%, transparent)',
      warnBorder: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 20%, transparent)',
    }

    /**
     * One colour per dimension, so the eye can group without reading labels.
     *
     * These are picked for contrast, not for hue. The first set was a
     * pastel palette chosen against an imagined dark panel; on the product's
     * actual white page they measured 1.9–2.8:1 — below the 4.5:1 that 11px
     * text needs, i.e. a chip you have to squint at. Each entry is now a deeper
     * tone of the same hue, verified at 4.5:1 or better against white by
     * test/client.test.mjs, which recomputes the ratio rather than trusting
     * the comment.
     */
    const DIM_COLOR = {
      称呼: '#1d4ed8', 身份: '#4338ca', 性格: '#7e22ce', 沟通: '#0e7490',
      偏好: '#047857', 学习: '#15803d', 工作方式: '#b45309', 目标: '#c2410c',
      环境: '#0369a1', 纠正: '#b91c1c', 安全: '#991b1b', 重要: '#a16207',
      笔记: '#475569',
      成长: '#15803d', 关系: '#be185d', 世界观: '#6d28d9', 好奇: '#0f766e',
      创意: '#b45309', 价值: '#a16207', 情感: '#be123c', 预测: '#0369a1',
      存在: '#525252',
      // The working store's three. 序 is read first, so it gets the strongest
      // tone; 判 sits between 序 and 事 because a decision outlives its episode.
      序: '#7c2d12', 事: '#065f46', 判: '#5b21b6',
    }

    /** The fallback is a colour too, so it gets the same bar as the named ones. */
    const DIM_FALLBACK = '#475569'

    /**
     * How much of the dimension's own hue survives the mix toward the theme
     * foreground. The literals above are deep tones chosen for a white page; on
     * the dark theme they measure 1.7–3.3:1 against the dark card — a chip you
     * cannot read. Mixing each toward `label-primary` adapts it the same way the
     * status colours adapt: on light that keeps it deep, on dark it lifts it.
     *
     * 30% is tuned against the *worst* surface a chip actually sits on, which is
     * `card2` (archived rows use it, see Entry): the chip draws its text on a 13%
     * tint of itself, and that self-tint pulls the background toward the text and
     * costs contrast. At 30% the worst chip measures 5.0:1 on the dark card2 and
     * 10.5:1 on the light card — both clear of 4.5:1 with room. A higher percentage
     * keeps more hue but drops the dark archived chip below the bar (35% → 4.6:1,
     * 40% → fails). test/client.test.mjs recomputes this on both themes.
     */
    const DIM_MIX = 30
    const towardForeground = (hex, pct) =>
      `color-mix(in srgb, ${hex} ${pct}%, var(--dsw-alias-label-primary, #0f1115))`

    const dimColor = (dim) => towardForeground(DIM_COLOR[dim] || DIM_FALLBACK, DIM_MIX)

    const CORRECTION = '纠正'

    /** The three stores, with the labels the panel uses everywhere. */
    const STORE_META = {
      memory: { label: '关于用户', dims: '13 维', color: 'user' },
      work: { label: '工作记录', dims: '序 · 事 · 判', color: 'work' },
      self: { label: '它自己的笔记', dims: '10 维 · 第一人称', color: 'self' },
    }
    const STORE_ORDER = ['memory', 'work', 'self']

    /** Entity types, in the order a person scans them. */
    const ENTITY_TYPES = ['人物', '地点', '项目', '任务', '技术', '结论', '失败经验']
    const ENTITY_COLOR = {
      人物: '#1d4ed8', 地点: '#0369a1', 项目: '#b45309',
      任务: '#047857', 技术: '#4338ca', 结论: '#475569', 失败经验: '#b91c1c',
    }
    const entityColor = (t) => towardForeground(ENTITY_COLOR[t] || DIM_FALLBACK, DIM_MIX)

    /* ------------------------------ star chart ----------------------------- */

    /**
     * The constellation view borrows its look from the dependency sandbox's 3D
     * graph: a self-contained deep-space canvas — radial navy gradient, twinkling
     * stars, glowing nodes with white-hot cores, edges with flowing particles.
     *
     * The canvas is *always* dark, on both host themes. That is its identity, not
     * an oversight: a planetarium window does not turn white when the room lights
     * come on. Everything around it (header, tabs, legend, the detail drawer) is
     * DOM and adapts to the host theme through `C`, so the panel still passes the
     * same 4.5:1 bar on light and dark. Node labels are pixels on the dark canvas,
     * tuned luminous below; they are not DOM text and are not measured as such.
     *
     * These colours are deliberately brighter than the dimension chips: the chips
     * are small text on a light card and must darken to be read; the nodes are
     * graphical objects on near-black and must glow to be seen. Two different
     * jobs, two different palettes — `GRAPH` is canvas-only, `DIM_COLOR` is DOM.
     */
    const GRAPH = {
      bg0: '#0a1024', bg1: '#060a16', bg2: '#02030a',
      star: '180,205,255',
      label: '226,235,250',
      core: '248,252,255',
      // three nebulae, one per store — cyan / amber / violet, the same family the
      // dependency graph uses, chosen to stay luminous on #060a16 (≥ 3:1, the bar
      // for a graphical object, checked by test/client.test.mjs).
      store: { memory: '#38bdf8', work: '#fbbf24', self: '#a78bfa' },
      // entities are "things", drawn as a hollow diamond so they read apart from
      // the round "fact" nodes; each type keeps its own hue.
      entity: {
        人物: '#60a5fa', 地点: '#22d3ee', 项目: '#fb923c', 任务: '#34d399',
        技术: '#818cf8', 结论: '#94a3b8', 失败经验: '#f87171',
      },
      entityFallback: '#94a3b8',
      pinned: '#fbbf24', // a standing instruction wears a gold ring
      archived: '#4b5563',
      selRing: '255,255,255',
      particle: '#dff6ff',
    }
    const graphStoreColor = (store) => GRAPH.store[store] || GRAPH.store.memory
    const graphEntityColor = (type) => GRAPH.entity[type] || GRAPH.entityFallback

    // How opaque the glass chrome is over the dark canvas. Tuned so the secondary
    // ink clears 4.5:1 on the composited surface on both themes (see GraphView).
    const GLASS_MIX = 95
    const CANVAS_BASE = '#02030a' // GRAPH.bg2, the darkest stop behind the chrome

    const TAU = Math.PI * 2
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

    /** Deterministic PRNG (mulberry32) so the star field is the same every boot. */
    function mulberry(seed) {
      let a = seed >>> 0
      return () => {
        a |= 0; a = (a + 0x6d2b79f5) | 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
      }
    }

    /** A stable hash in [0,1) — used to jitter layout without Math.random. */
    function hashStr(s) {
      let h = 2166136261
      const str = String(s)
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i)
        h = Math.imul(h, 16777619)
      }
      return ((h >>> 0) % 100000) / 100000
    }

    /** `#rrggbb` + alpha → an rgba() string the canvas understands. */
    function hexA(hex, a) {
      const n = parseInt(hex.slice(1), 16)
      const r = (n >> 16) & 255
      const g = (n >> 8) & 255
      const b = n & 255
      return `rgba(${r},${g},${b},${clamp(a, 0, 1)})`
    }

    /** A short, single-line label for a memory node. */
    function memoryLabel(content) {
      const s = String(content || '').replace(/\s+/g, ' ').trim()
      return s.length > 20 ? `${s.slice(0, 19)}…` : (s || '（空）')
    }

    /**
     * Turn the panel's data into a graph: one node per memory and per entity, and
     * an edge wherever a memory's text mentions an entity by name. That edge is
     * the whole picture — facts orbit the things they are about, so the cloud
     * reads as "what it knows, gathered around what it knows it of".
     *
     * Pure: no DOM, no randomness, returns fresh objects. Exported via __graph so
     * the mention rule and the degree counts are tested, not eyeballed.
     */
    function buildMemoryGraph(entries, entities) {
      const es = Array.isArray(entries) ? entries : []
      const cs = Array.isArray(entities) ? entities : []
      const nodes = []
      const edges = []
      const degree = new Map()
      const bump = (id) => degree.set(id, (degree.get(id) || 0) + 1)

      for (const e of es) {
        if (e == null || e.id == null) continue
        const id = `m${e.id}`
        nodes.push({
          id, kind: 'memory', ref: e,
          name: memoryLabel(e.content),
          cluster: e.store || 'memory',
          store: e.store || 'memory',
          dim: e.dim || '笔记',
          color: graphStoreColor(e.store),
          pinned: !!e.pinned,
          archived: !!e.archived,
          score: Number(e.score) || 0,
          recalls: Number(e.recalls) || 0,
        })
      }
      // A name shorter than two characters would match half the corpus and fold
      // the graph into a hairball; such cards still appear, just unlinked.
      const linkable = cs.filter((c) => c && c.id != null && String(c.name || '').trim().length >= 2)
      for (const c of cs) {
        if (c == null || c.id == null) continue
        const id = `e${c.id}`
        nodes.push({
          id, kind: 'entity', ref: c,
          name: String(c.name || '（ unnamed ）'),
          cluster: `entity:${c.type || '结论'}`,
          type: c.type || '结论',
          color: graphEntityColor(c.type),
          useCount: Number(c.useCount) || 0,
        })
      }
      const seen = new Set()
      for (const e of es) {
        if (e == null || e.id == null) continue
        const text = String(e.content || '').toLowerCase()
        if (!text) continue
        const from = `m${e.id}`
        for (const c of linkable) {
          const name = String(c.name).trim().toLowerCase()
          if (!text.includes(name)) continue
          const to = `e${c.id}`
          const key = `${from}->${to}`
          if (seen.has(key)) continue
          seen.add(key)
          edges.push({ from, to, key })
          bump(from); bump(to)
        }
      }
      for (const n of nodes) n.degree = degree.get(n.id) || 0
      return { nodes, edges }
    }

    /**
     * Place the cloud in 3D: clusters on a fibonacci sphere, seeded jitter, then
     * spring relaxation (repulsion + edge springs + weak cluster gravity) and a
     * normalize that centres it and scales by the 90th-percentile radius. Adapted
     * from the dependency graph's layout; deterministic, so a reload does not
     * reshuffle the sky. A layout failure must never blank the view — the caller
     * keeps the seeded positions if relax throws.
     *
     * Returns { pos: Map(id → {x,y,z}), cloudR }. Pure.
     */
    function layoutGraph(nodes, edges, opts) {
      const ns = Array.isArray(nodes) ? nodes : []
      const pos = new Map()
      if (!ns.length) return { pos, cloudR: 200 }
      const clusters = []
      for (const n of ns) if (!clusters.includes(n.cluster)) clusters.push(n.cluster)
      const dirs = new Map()
      const count = Math.max(1, clusters.length)
      clusters.forEach((t, i) => {
        const y = 1 - ((i + 0.5) * 2) / count
        const r = Math.sqrt(Math.max(0, 1 - y * y))
        const phi = i * Math.PI * (3 - Math.sqrt(5))
        dirs.set(t, { x: Math.cos(phi) * r, y, z: Math.sin(phi) * r })
      })
      const spread = ns.length > 90 ? 130 : 160
      for (const n of ns) {
        const d = dirs.get(n.cluster) || { x: 0, y: 0, z: 0 }
        pos.set(n.id, {
          x: d.x * 195 + (hashStr(n.id) - 0.5) * spread,
          y: d.y * 195 + (hashStr(`${n.id}#y`) - 0.5) * spread,
          z: d.z * 195 + (hashStr(`${n.id}#z`) - 0.5) * spread,
        })
      }
      try {
        relaxLayout(ns, edges || [], pos, opts)
      } catch { /* keep the seeded cloud rather than blank the page */ }
      const cloudR = normalizeLayout(pos, ns.length)
      return { pos, cloudR }
    }

    function relaxLayout(ns, edges, pos, opts) {
      const arr = ns.map((n) => pos.get(n.id)).filter(Boolean)
      if (arr.length < 2) return
      const idx = new Map(ns.map((n, i) => [n.id, i]))
      const springs = []
      for (const e of edges) {
        const a = idx.get(e.from)
        const b = idx.get(e.to)
        if (a == null || b == null || !arr[a] || !arr[b]) continue
        springs.push([a, b, 1])
      }
      const centre = new Map()
      const cnt = new Map()
      for (let i = 0; i < arr.length; i++) {
        const t = ns[i].cluster
        if (!centre.has(t)) { centre.set(t, { x: 0, y: 0, z: 0 }); cnt.set(t, 0) }
        const c = centre.get(t)
        c.x += arr[i].x; c.y += arr[i].y; c.z += arr[i].z
        cnt.set(t, cnt.get(t) + 1)
      }
      for (const [t, c] of centre) {
        const n = cnt.get(t) || 1
        c.x /= n; c.y /= n; c.z /= n
      }
      const MIN = 56
      const L = 98
      const iters = (opts && opts.iterations) || (arr.length > 140 ? 110 : 180)
      for (let it = 0; it < iters; it++) {
        const cool = 1 - it / (iters + 12)
        for (let i = 0; i < arr.length; i++) {
          const a = arr[i]
          for (let j = i + 1; j < arr.length; j++) {
            const b = arr[j]
            let dx = a.x - b.x
            let dy = a.y - b.y
            let dz = a.z - b.z
            let d2 = dx * dx + dy * dy + dz * dz
            if (d2 < 0.01) {
              dx = ((i % 5) - 2) * 0.7 + 0.3
              dy = ((j % 7) - 3) * 0.7 + 0.3
              dz = 0.6
              d2 = dx * dx + dy * dy + dz * dz
            }
            if (d2 > 110000) continue
            const d = Math.sqrt(d2)
            const ux = dx / d, uy = dy / d, uz = dz / d
            const push = d < MIN ? (MIN - d) * 0.42 * cool : (220 / d2) * cool
            a.x += ux * push; a.y += uy * push; a.z += uz * push
            b.x -= ux * push; b.y -= uy * push; b.z -= uz * push
          }
        }
        for (const [i, j, weight] of springs) {
          const a = arr[i], b = arr[j]
          const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1
          const f = (d - L) * 0.035 * cool * weight
          const ux = dx / d, uy = dy / d, uz = dz / d
          a.x += ux * f; a.y += uy * f; a.z += uz * f
          b.x -= ux * f; b.y -= uy * f; b.z -= uz * f
        }
        for (let i = 0; i < arr.length; i++) {
          const c = centre.get(ns[i].cluster)
          if (!c) continue
          const g = 0.028 * cool
          arr[i].x += (c.x - arr[i].x) * g
          arr[i].y += (c.y - arr[i].y) * g
          arr[i].z += (c.z - arr[i].z) * g
        }
        for (const p of arr) { p.x *= 0.9993; p.y *= 0.9993; p.z *= 0.9993 }
      }
    }

    function normalizeLayout(pos, n) {
      const arr = Array.from(pos.values())
      if (!arr.length) return 200
      let cx = 0, cy = 0, cz = 0
      for (const p of arr) { cx += p.x; cy += p.y; cz += p.z }
      cx /= arr.length; cy /= arr.length; cz /= arr.length
      for (const p of arr) { p.x -= cx; p.y -= cy; p.z -= cz }
      const radii = arr.map((p) => Math.sqrt(p.x * p.x + p.y * p.y + p.z * p.z)).sort((a, b) => a - b)
      const p90 = radii[Math.min(radii.length - 1, Math.floor(radii.length * 0.9))] || 1
      const target = n > 90 ? 320 : n > 34 ? 265 : n > 6 ? 205 : 140
      const k = target / Math.max(1, p90)
      if (k > 0.02 && k < 60) for (const p of arr) { p.x *= k; p.y *= k; p.z *= k }
      return target
    }

    /**
     * Perspective-project a world point to screen space. Pure: given the same
     * point and camera it returns the same pixel, which is what makes the render
     * loop and the hit-test agree. Returns null for a point behind the camera.
     * cam = { yaw, pitch, zoom, dist, w, h, offsetY }.
     */
    function projectPoint(p, cam) {
      const base = Math.min(cam.w, cam.h * 0.94)
      const focal = base * 1.12 * cam.zoom
      const cyw = Math.cos(cam.yaw), syw = Math.sin(cam.yaw)
      const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch)
      const cx = cam.w / 2
      const cy = cam.h / 2 + (cam.offsetY || 0)
      const x1 = p.x * cyw + p.z * syw
      const z1 = -p.x * syw + p.z * cyw
      const y2 = p.y * cp - z1 * sp
      const z2 = p.y * sp + z1 * cp
      const zc = z2 + cam.dist
      if (zc < 40) return null
      const s = focal / zc
      return { x: cx + x1 * s, y: cy + y2 * s, s, depth: zc }
    }

    /* --------------------------------- api --------------------------------- */

    async function getJson(url) {
      const res = await fetch(url, { headers: { accept: 'application/json' }, credentials: 'same-origin' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
      return body
    }

    async function postJson(url, payload) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload || {}),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
      return body
    }

    /* ------------------------------- helpers ------------------------------- */

    function pct(used, cap) {
      if (!cap) return 0
      return Math.min(100, Math.round((used / cap) * 100))
    }

    function ago(ts) {
      if (!ts) return '—'
      const days = (Date.now() - ts) / 86400000
      if (days < 1 / 24) return '刚刚'
      if (days < 1) return `${Math.round(days * 24)} 小时前`
      if (days < 30) return `${Math.round(days)} 天前`
      if (days < 365) return `${Math.round(days / 30)} 个月前`
      return `${(days / 365).toFixed(1)} 年前`
    }

    const fmt = (n) => (typeof n === 'number' ? (Math.round(n * 100) / 100).toFixed(2) : '—')

    /* ------------------------------ primitives ----------------------------- */

    /**
     * A small labelled pill.
     *
     * `color` may be a literal (`#f87171`) or a token (`var(--dsw-…)`), so the
     * tint and the border are mixed from it rather than concatenated onto it —
     * `color + '22'` only ever worked while every caller passed a literal.
     */
    function Chip({ label, color, title }) {
      return h('span', {
        title: title || label,
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 4,
          padding: '1px 7px', borderRadius: 999, fontSize: 11, lineHeight: '17px',
          background: `color-mix(in srgb, ${color} 13%, transparent)`,
          color,
          border: `1px solid color-mix(in srgb, ${color} 33%, transparent)`,
          whiteSpace: 'nowrap',
        },
      }, label)
    }

    function Bar({ value, cap, color, label }) {
      const p = pct(value, cap)
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: C.dim } },
        h('div', {
          style: { flex: 1, height: 5, background: C.card2, borderRadius: 3, overflow: 'hidden' },
        }, h('div', { style: { width: `${p}%`, height: '100%', background: color, borderRadius: 3 } })),
        h('span', { style: { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } },
          `${value.toLocaleString()} / ${cap.toLocaleString()} (${p}%)`),
        label ? h('span', { style: { color: C.dim } }, label) : null,
      )
    }

    function IconButton({ title, onClick, children, danger, disabled }) {
      return h('button', {
        type: 'button',
        title,
        disabled: !!disabled,
        onClick,
        style: {
          border: `1px solid ${C.line}`, background: 'transparent',
          /*
           * A disabled button still carries its own reason, so it is dimmed by
           * one step rather than drawn in the border colour. `C.line` looked
           * right against the old dark palette and measured 1.25:1 here — the
           * label was effectively erased, which reads as a broken control
           * rather than a deliberate one.
           */
          color: disabled ? C.dim : (danger ? C.danger : C.dim),
          borderRadius: 6, padding: '2px 7px', fontSize: 11, cursor: disabled ? 'default' : 'pointer',
          lineHeight: '18px',
          opacity: disabled ? 0.75 : 1,
        },
      }, children)
    }

    /* -------------------------------- entry -------------------------------- */

    /**
     * One entity card.
     *
     * Deliberately read-mostly. An entity's attributes accumulate from
     * conversations, and the panel's job is to show what is there — a person who
     * wants to change one can say so in a conversation and the consolidator will
     * fold it in. Deleting is offered because a wrongly-named card is noise
     * forever otherwise.
     */
    function EntityCard({ entity, onRemove }) {
      const [shown, setShown] = useState(false)
      const attrs = entity.attributes && typeof entity.attributes === 'object' ? entity.attributes : {}
      const keys = Object.keys(attrs)
      const color = entityColor(entity.type)
      return h('div', {
        style: {
          border: `1px solid ${C.line}`, borderRadius: 8, padding: '8px 11px',
          marginBottom: 8, background: C.card,
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
          h('div', { style: { fontSize: 12.5, fontWeight: 600, color: C.text } }, entity.name),
          h(Chip, { label: entity.type, color }),
          keys.length > 0
            ? h('button', {
                type: 'button',
                onClick: () => setShown((v) => !v),
                style: {
                  border: 'none', background: 'transparent', color: C.dim,
                  fontSize: 11, cursor: 'pointer', padding: 0,
                },
              }, shown ? `收起 ${keys.length} 项属性` : `${keys.length} 项属性`)
            : null,
          h('div', { style: { flex: 1 } }),
          typeof entity.useCount === 'number' && entity.useCount > 0
            ? h('span', { style: { fontSize: 10.5, color: C.dim } }, `提到 ${entity.useCount} 次`)
            : null,
          onRemove
            ? h(IconButton, {
                title: '删掉这张卡。不可撤销。',
                danger: true,
                onClick: () => {
                  if (confirm(`删掉实体卡「${entity.name}」？\n\n删除不能撤销。下次对话再提到它，会重新建一张。`)) {
                    onRemove(entity.id)
                  }
                },
              }, '删除')
            : null,
        ),
        shown && keys.length > 0
          ? h('div', { style: { marginTop: 6, fontSize: 11.5, color: C.dim, lineHeight: 1.7 } },
              ...keys.map((k) => h('div', { key: k },
                h('span', { style: { color: C.text, fontWeight: 600 } }, `${k}：`),
                typeof attrs[k] === 'string' ? attrs[k] : JSON.stringify(attrs[k]))))
          : null,
      )
    }

    function Entry({ entry, onPin, onArchive, onEdit, onRemove }) {
      const [open, setOpen] = useState(false)
      const [draft, setDraft] = useState(entry.content)
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const isCorrection = entry.dim === CORRECTION

      useEffect(() => { setDraft(entry.content) }, [entry.content, open])

      const save = async () => {
        const text = draft.trim()
        if (!text || text === entry.content) { setOpen(false); return }
        setBusy(true); setErr('')
        try {
          await onEdit(entry.id, text)
          setOpen(false)
        } catch (e) {
          setErr(e.message || String(e))
        } finally {
          setBusy(false)
        }
      }

      const sameFact = async () => {
        const text = prompt('把新信息并进这一条（会自动拼接，不替换原文）：', '')
        if (text == null) return
        if (!text.trim()) return
        setBusy(true); setErr('')
        try {
          await onEdit(entry.id, text.trim(), 'merge')
        } catch (e) {
          setErr(e.message || String(e))
        } finally {
          setBusy(false)
        }
      }

      return h('div', {
        style: {
          border: `1px solid ${entry.pinned ? C.accentBorder : C.line}`,
          background: entry.archived ? `${C.card2}` : C.card,
          borderRadius: 8, padding: '8px 10px', marginBottom: 7,
          opacity: entry.archived ? 0.55 : 1,
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 8 } },
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 } },
              h(Chip, { label: entry.dim, color: dimColor(entry.dim) }),
              entry.pinned ? h(Chip, { label: '★ 置顶', color: C.accentText }) : null,
              entry.archived ? h(Chip, { label: '已归档', color: C.dim }) : null,
              // The chip carries meaning, not decoration, so it gets the same
              // 4.5:1 bar as the dimension chips. `C.warn` is a status colour
              // for borders and fills on white; as 11px text it measured 2.15:1,
              // which is why this uses a deeper amber of its own.
              isCorrection ? h(Chip, { label: '只追加', color: C.warnText, title: '纠正不可改写——这是设计，不是限制' }) : null,
              // The age is the entry's age; the tail says when it last reached a
              // request. An entry written months ago but injected every turn is
              // not stale, and the two numbers together are what show that.
              h('span', { style: { fontSize: 11, color: C.dim, fontVariantNumeric: 'tabular-nums' } },
                `#${entry.id} · 分 ${fmt(entry.score)} · 查回 ${entry.recalls}× · 随行 ${entry.exposures}×`
                + ` · 随行于 ${entry.lastExposedAt ? ago(entry.lastExposedAt) : '尚未'}`
                + ` · 写于 ${ago(entry.createdAt)}`),
            ),
            open
              ? h('div', null,
                  h('textarea', {
                    value: draft,
                    onChange: (e) => setDraft(e.target.value),
                    rows: Math.min(10, Math.max(2, Math.ceil(draft.length / 60))),
                    style: {
                      width: '100%', boxSizing: 'border-box', resize: 'vertical',
                      background: C.bg, color: C.text, border: `1px solid ${C.line}`,
                      borderRadius: 6, padding: '6px 8px', fontSize: 13, fontFamily: 'inherit',
                    },
                  }),
                  h('div', { style: { display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' } },
                    h('button', {
                      type: 'button', onClick: save, disabled: busy,
                      style: {
                        background: C.accentFill, color: C.onAccent, border: 'none',
                        borderRadius: 6, padding: '3px 12px', fontSize: 12, cursor: 'pointer', fontWeight: 600,
                      },
                    }, busy ? '保存中…' : '保存'),
                    h(IconButton, { title: '取消', onClick: () => { setOpen(false); setDraft(entry.content); setErr('') } }, '取消'),
                    err ? h('span', { style: { color: C.danger, fontSize: 11 } }, err) : null,
                  ),
                )
              : h('div', {
                  style: { fontSize: 13, lineHeight: 1.55, color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
                }, entry.content),
          ),
        ),
        h('div', { style: { display: 'flex', gap: 6, marginTop: 7, flexWrap: 'wrap' } },
          h(IconButton, {
            title: entry.pinned ? '取消置顶' : '置顶（永远排最前）',
            onClick: () => onPin(entry.id, !entry.pinned),
          }, entry.pinned ? '取消置顶' : '置顶'),
          isCorrection
            ? h(IconButton, { title: '纠正只追加：要改就写一条新的', disabled: true }, '不可改写')
            : h(IconButton, {
                title: '就地改写这条',
                onClick: () => { setOpen((v) => !v); setErr('') },
              }, open ? '收起' : '编辑'),
          isCorrection ? null : h(IconButton, { title: '把新信息并进来', onClick: sameFact }, '合并'),
          h(IconButton, {
            title: entry.archived ? '恢复注入' : '停止注入但保留在磁盘上',
            onClick: () => onArchive(entry.id, !entry.archived),
          }, entry.archived ? '恢复' : '归档'),
          h(IconButton, {
            title: '真正删除。不可撤销。',
            danger: true,
            onClick: () => {
              if (confirm(`真的删掉这条？\n\n${entry.content}\n\n删除不能撤销。如果只是不想让它出现在提示词里，用「归档」。`)) {
                onRemove(entry.id)
              }
            },
          }, '删除'),
        ),
      )
    }

    /* ---------------------------- graph engine ----------------------------- */

    /**
     * The canvas renderer. A hand-written perspective camera projected every
     * frame with requestAnimationFrame — no graphics library, the same technique
     * as the dependency sandbox. Depth-sorted painter's algorithm, glowing nodes,
     * flowing particles on the mention edges, greedy non-overlapping labels.
     *
     * It owns no React state: the component feeds it data (setGraph), the query
     * (setQuery) and the selection (setSelected), and it reports clicks/hovers
     * back through handlers. That split keeps the render loop out of React's
     * reconciler and makes the camera math testable on its own.
     */
    class GraphEngine {
      constructor(canvas, handlers) {
        this.canvas = canvas
        this.ctx = canvas.getContext('2d')
        this.handlers = handlers || {}
        this.nodes = []
        this.edges = []
        this.pos = new Map()
        this.proj = new Map()
        this.adj = new Map()
        this.selected = null
        this.highlight = null
        this.hover = null
        this.query = ''
        this.autoRotate = true
        this.yaw = 0.62
        this.pitch = -0.24
        this.zoom = 1
        this.dist = 1000
        this.cloudR = 220
        this.offsetY = 0
        this.pointers = new Map()
        this.drag = null
        this.pinch = null
        this.size = { w: 1, h: 1 }
        this.dpr = 1
        this.running = true
        this.raf = 0
        this.stars = []
        const rand = mulberry(20261121)
        for (let i = 0; i < 220; i++) {
          this.stars.push({ u: rand(), v: rand(), r: 0.4 + rand() * 1.35, ph: rand() * TAU, sp: 0.4 + rand() })
        }
        this.bind()
        this.resize()
        this.loop = this.loop.bind(this)
        this.raf = requestAnimationFrame(this.loop)
      }

      destroy() {
        this.running = false
        cancelAnimationFrame(this.raf)
        this.unbind()
      }

      resize() {
        const el = this.canvas
        if (!el) return
        const rect = el.getBoundingClientRect()
        const w = Math.max(1, Math.round(rect.width))
        const h = Math.max(1, Math.round(rect.height))
        const dpr = Math.min(2.5, window.devicePixelRatio || 1)
        if (w === this.size.w && h === this.size.h && dpr === this.dpr) return
        this.size = { w, h }
        this.dpr = dpr
        el.width = Math.round(w * dpr)
        el.height = Math.round(h * dpr)
        this.updateCamera()
      }

      setGraph(graph) {
        this.nodes = (graph && graph.nodes || []).slice()
        this.edges = (graph && graph.edges || []).slice()
        const laid = layoutGraph(this.nodes, this.edges)
        this.pos = laid.pos
        this.cloudR = laid.cloudR
        this.adj = new Map()
        for (const e of this.edges) {
          if (!this.adj.has(e.from)) this.adj.set(e.from, new Set())
          if (!this.adj.has(e.to)) this.adj.set(e.to, new Set())
          this.adj.get(e.from).add(e.to)
          this.adj.get(e.to).add(e.from)
        }
        const ids = new Set(this.nodes.map((n) => n.id))
        if (this.selected && !ids.has(this.selected)) this.selected = null
        this.updateCamera()
        this.applyHighlight()
      }

      updateCamera() {
        const R = this.cloudR || 220
        const base = Math.min(this.size.w, this.size.h * 0.94)
        if (!base) return
        const focal = base * 1.12 * this.zoom
        const want = base * 0.40
        this.dist = Math.max(140, (focal * R) / want - R)
      }

      setSelected(id) {
        this.selected = id || null
        this.applyHighlight()
      }

      applyHighlight() {
        if (!this.selected) { this.highlight = null; return }
        const set = new Set([this.selected])
        for (const n of this.adj.get(this.selected) || []) set.add(n)
        this.highlight = set
      }

      setQuery(q) { this.query = String(q || '').trim().toLowerCase() }
      setAutoRotate(v) { this.autoRotate = !!v }
      resetView() { this.yaw = 0.62; this.pitch = -0.24; this.zoom = 1; this.updateCamera() }
      zoomBy(f) { this.zoom = clamp(this.zoom * f, 0.45, 3.4); this.updateCamera() }

      localPoint(ev) {
        const rect = this.canvas.getBoundingClientRect()
        return { x: ev.clientX - rect.left, y: ev.clientY - rect.top }
      }

      pick(ev) {
        const p = this.localPoint(ev)
        let best = null
        let bestD = 1e9
        for (const [id, q] of this.proj) {
          if (q.alpha < 0.2) continue
          const d = Math.hypot(p.x - q.x, p.y - q.y)
          const limit = Math.max(10, q.r * 2)
          if (d > limit) continue
          if (d < bestD - 0.5 || (Math.abs(d - bestD) <= 0.5 && best && q.depth < best.depth)) {
            best = { id, depth: q.depth }
            bestD = d
          }
        }
        return best ? best.id : null
      }

      bind() {
        const c = this.canvas
        this.onDown = (ev) => {
          if (ev.pointerType === 'mouse' && ev.button !== 0) return
          try { c.setPointerCapture(ev.pointerId) } catch { /* ignore */ }
          this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
          if (this.pointers.size === 2) {
            const pts = Array.from(this.pointers.values())
            this.pinch = { d: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1, zoom: this.zoom }
            this.drag = null
          } else {
            this.drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, moved: 0 }
          }
        }
        this.onMove = (ev) => {
          if (!this.pointers.has(ev.pointerId)) {
            if (ev.pointerType === 'mouse') {
              const hit = this.pick(ev)
              if (hit !== this.hover) {
                this.hover = hit
                c.style.cursor = hit ? 'pointer' : 'grab'
                this.handlers.onHover && this.handlers.onHover(hit)
              }
            }
            return
          }
          this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
          if (this.pointers.size === 2 && this.pinch) {
            const pts = Array.from(this.pointers.values())
            const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1
            this.zoom = clamp(this.pinch.zoom * (d / this.pinch.d), 0.45, 3.4)
            this.updateCamera()
            return
          }
          if (!this.drag || this.drag.id !== ev.pointerId) return
          const dx = ev.clientX - this.drag.x
          const dy = ev.clientY - this.drag.y
          this.drag.moved += Math.abs(dx) + Math.abs(dy)
          this.drag.x = ev.clientX
          this.drag.y = ev.clientY
          this.yaw += dx * 0.0062
          this.pitch = clamp(this.pitch + dy * 0.005, -1.24, 1.24)
          c.style.cursor = 'grabbing'
        }
        this.onUp = (ev) => {
          const had = this.pointers.delete(ev.pointerId)
          if (this.pointers.size < 2) this.pinch = null
          if (this.drag && this.drag.id === ev.pointerId) {
            const moved = this.drag.moved
            this.drag = null
            if (had && moved < 6) {
              const hit = this.pick(ev)
              this.handlers.onPick && this.handlers.onPick(hit)
            }
          }
          if (!this.pointers.size) c.style.cursor = 'grab'
        }
        this.onWheel = (ev) => {
          ev.preventDefault()
          this.zoomBy(Math.exp(-ev.deltaY * 0.0012))
        }
        c.addEventListener('pointerdown', this.onDown)
        c.addEventListener('pointermove', this.onMove)
        c.addEventListener('pointerup', this.onUp)
        c.addEventListener('pointercancel', this.onUp)
        c.addEventListener('wheel', this.onWheel, { passive: false })
        c.style.cursor = 'grab'
      }

      unbind() {
        const c = this.canvas
        if (!c) return
        c.removeEventListener('pointerdown', this.onDown)
        c.removeEventListener('pointermove', this.onMove)
        c.removeEventListener('pointerup', this.onUp)
        c.removeEventListener('pointercancel', this.onUp)
        c.removeEventListener('wheel', this.onWheel)
      }

      loop(now) {
        if (!this.running) return
        this.raf = requestAnimationFrame(this.loop)
        if (document.hidden) return
        this.resize()
        if (this.autoRotate && !this.drag) this.yaw += 0.0016
        this.draw(now)
      }

      draw(now) {
        const ctx = this.ctx
        const { w, h } = this.size
        if (!w || !h || !ctx) return
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
        ctx.clearRect(0, 0, w, h)

        const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 20, w * 0.5, h * 0.5, Math.max(w, h) * 0.78)
        bg.addColorStop(0, GRAPH.bg0)
        bg.addColorStop(0.55, GRAPH.bg1)
        bg.addColorStop(1, GRAPH.bg2)
        ctx.fillStyle = bg
        ctx.fillRect(0, 0, w, h)

        for (const s of this.stars) {
          const tw = 0.28 + 0.42 * (0.5 + 0.5 * Math.sin(now * 0.0005 * s.sp + s.ph))
          ctx.fillStyle = `rgba(${GRAPH.star},${tw * 0.5})`
          ctx.beginPath()
          ctx.arc(s.u * w, s.v * h, s.r, 0, TAU)
          ctx.fill()
        }

        const cam = { yaw: this.yaw, pitch: this.pitch, zoom: this.zoom, dist: this.dist, w, h, offsetY: this.offsetY }
        const q = this.query
        const sel = this.selected
        const chain = this.highlight
        const pulse = 0.5 + 0.5 * Math.sin(now * 0.0035)
        const matches = (n) => !q || n.name.toLowerCase().includes(q)
          || (n.kind === 'memory' && String(n.ref.content || '').toLowerCase().includes(q))
          || (n.kind === 'entity' && JSON.stringify(n.ref.attributes || {}).toLowerCase().includes(q))

        this.proj = new Map()
        const drawList = []
        for (const node of this.nodes) {
          const p = this.pos.get(node.id)
          if (!p) continue
          const q4 = projectPoint(p, cam)
          if (!q4) continue
          let alpha = node.archived ? 0.4 : 1
          if (q && !matches(node)) alpha = (sel === node.id || (chain && chain.has(node.id))) ? 0.85 : 0.1
          const deg = node.degree || 0
          const boost = node.kind === 'entity' ? Math.sqrt(node.useCount || 0) * 0.6 : Math.sqrt(node.recalls || 0) * 0.8
          const r = (5 + Math.min(7.5, Math.sqrt(deg) * 1.7 + boost)) * clamp(q4.s, 0.5, 2.2)
          const entry = { id: node.id, node, x: q4.x, y: q4.y, r, s: q4.s, depth: q4.depth, alpha, color: node.color }
          this.proj.set(node.id, entry)
          drawList.push(entry)
        }
        drawList.sort((a, b) => b.depth - a.depth)

        const edgeList = []
        for (const e of this.edges) {
          const a = this.proj.get(e.from)
          const b = this.proj.get(e.to)
          if (!a || !b) continue
          const inChain = chain ? chain.has(e.from) && chain.has(e.to) : false
          const touchingSel = sel ? e.from === sel || e.to === sel : false
          let alpha = inChain ? 0.6 : touchingSel ? 0.48 : 0.16
          alpha *= Math.min(a.alpha, b.alpha)
          if (alpha < 0.02) continue
          edgeList.push({ e, a, b, alpha, depth: (a.depth + b.depth) / 2, inChain })
        }
        edgeList.sort((x, y) => y.depth - x.depth)

        for (const item of edgeList) {
          const { a, b, alpha, inChain } = item
          ctx.strokeStyle = hexA(a.color, inChain ? Math.min(0.95, alpha + 0.25) : alpha)
          ctx.lineWidth = inChain ? 1.5 : 0.8
          ctx.setLineDash(inChain ? [] : [3.5, 4.5])
          ctx.beginPath()
          ctx.moveTo(a.x, a.y)
          ctx.lineTo(b.x, b.y)
          ctx.stroke()
          ctx.setLineDash([])
        }

        // flowing particles along the highlighted edges — "this fact is about
        // that thing", made visible as motion rather than a static line.
        if (this.autoRotate || sel) {
          for (const item of edgeList) {
            const { e, a, b, alpha, inChain } = item
            if (!inChain && alpha < 0.16) continue
            const t = ((now * 0.00016 + hashStr(e.key)) % 1 + 1) % 1
            const px = a.x + (b.x - a.x) * t
            const py = a.y + (b.y - a.y) * t
            const rr = clamp(1.7 * Math.min(a.s, b.s), 0.9, 2.6)
            ctx.fillStyle = hexA(GRAPH.particle, Math.min(0.9, alpha * 1.7))
            ctx.beginPath()
            ctx.arc(px, py, rr, 0, TAU)
            ctx.fill()
          }
        }

        ctx.textAlign = 'center'
        const labelBoxes = []
        for (const p of drawList) {
          const isSel = sel === p.id
          const isHover = this.hover === p.id
          const inChain = chain ? chain.has(p.id) : false
          const a = clamp(p.alpha, 0, 1)
          if (a < 0.05) continue
          const r = p.r * (isSel ? 1.45 : inChain ? 1.18 : 1)
          const color = p.node.archived ? GRAPH.archived : p.color

          if (r > 1.2) {
            const glowR = r * (isSel ? 4.6 : 3.2)
            const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glowR)
            g.addColorStop(0, hexA(color, (p.node.archived ? 0.12 : 0.34) * a))
            g.addColorStop(0.42, hexA(color, (p.node.archived ? 0.04 : 0.11) * a))
            g.addColorStop(1, hexA(color, 0))
            ctx.fillStyle = g
            ctx.beginPath()
            ctx.arc(p.x, p.y, glowR, 0, TAU)
            ctx.fill()
          }

          if (p.node.kind === 'entity') {
            // a diamond: "a thing", drawn apart from the round "fact" nodes
            const d = r * 1.15
            ctx.beginPath()
            ctx.moveTo(p.x, p.y - d)
            ctx.lineTo(p.x + d, p.y)
            ctx.lineTo(p.x, p.y + d)
            ctx.lineTo(p.x - d, p.y)
            ctx.closePath()
            if (p.node.archived) {
              ctx.strokeStyle = hexA(color, 0.85 * a)
              ctx.lineWidth = 1.2
              ctx.stroke()
            } else {
              ctx.fillStyle = hexA(color, 0.9 * a)
              ctx.fill()
              ctx.beginPath()
              ctx.arc(p.x, p.y, r * 0.34, 0, TAU)
              ctx.fillStyle = `rgba(${GRAPH.core},${0.8 * a})`
              ctx.fill()
            }
          } else if (p.node.archived) {
            ctx.strokeStyle = hexA(color, 0.85 * a)
            ctx.lineWidth = 1.2
            ctx.setLineDash([2.5, 2.5])
            ctx.beginPath()
            ctx.arc(p.x, p.y, r, 0, TAU)
            ctx.stroke()
            ctx.setLineDash([])
          } else {
            ctx.beginPath()
            ctx.arc(p.x, p.y, r, 0, TAU)
            ctx.fillStyle = hexA(color, 0.92 * a)
            ctx.fill()
            ctx.beginPath()
            ctx.arc(p.x, p.y, r * 0.44, 0, TAU)
            ctx.fillStyle = `rgba(${GRAPH.core},${0.82 * a})`
            ctx.fill()
          }

          // a standing instruction wears a gold ring, like a decided node in the
          // dependency graph: "this one rides in front of everything".
          if (p.node.pinned) {
            ctx.strokeStyle = hexA(GRAPH.pinned, 0.62 * a)
            ctx.lineWidth = 1.1
            ctx.beginPath()
            ctx.arc(p.x, p.y, r + 2.6, 0, TAU)
            ctx.stroke()
          }

          if (isSel) {
            ctx.strokeStyle = `rgba(${GRAPH.selRing},${0.85 + 0.15 * pulse})`
            ctx.lineWidth = 1.4
            ctx.setLineDash([4, 3])
            ctx.beginPath()
            ctx.arc(p.x, p.y, r + 7, now * 0.0012, now * 0.0012 + TAU)
            ctx.stroke()
            ctx.setLineDash([])
          } else if (inChain) {
            ctx.strokeStyle = `rgba(${GRAPH.selRing},0.45)`
            ctx.lineWidth = 1
            ctx.beginPath()
            ctx.arc(p.x, p.y, r + 4, 0, TAU)
            ctx.stroke()
          }

          const showLabel = isSel || isHover || inChain || !q || matches(p.node) || p.s > 1.05
          if (showLabel && a > 0.28) {
            const fs = clamp(10.5 * clamp(p.s, 0.72, 1.35), 9.5, 15)
            ctx.font = `${isSel ? 600 : 400} ${fs}px ui-sans-serif,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif`
            ctx.textAlign = 'center'
            const label = p.node.name.length > 22 ? `${p.node.name.slice(0, 21)}…` : p.node.name
            const ly = p.y + r + fs + 1
            const width = ctx.measureText(label).width
            const box = { x: p.x - width / 2 - 2, y: ly - fs, w: width + 4, h: fs + 3 }
            let clash = false
            if (!isSel && !isHover) {
              for (const b of labelBoxes) {
                if (box.x < b.x + b.w && box.x + box.w > b.x && box.y < b.y + b.h && box.y + box.h > b.y) { clash = true; break }
              }
            }
            if (clash) continue
            labelBoxes.push(box)
            ctx.fillStyle = `rgba(2,4,10,${0.62 * a})`
            ctx.fillText(label, p.x + 0.6, ly + 0.6)
            ctx.fillStyle = isSel ? '#ffffff' : `rgba(${GRAPH.label},${0.9 * a})`
            ctx.fillText(label, p.x, ly)
          }
        }
      }
    }

    /* ----------------------------- graph view ------------------------------ */

    /**
     * The star-chart tab: the canvas plus its DOM chrome (legend, HUD, controls)
     * and a detail drawer. The drawer reuses Entry / EntityCard verbatim, so every
     * CRUD action the list view offers is available here too — and inherits the
     * contrast work already done on those components. The canvas is dark on both
     * themes; the chrome and drawer adapt through C.
     */
    function GraphView({ entries, entities, q, onPin, onArchive, onEdit, onRemove, onRemoveEntity }) {
      const canvasRef = React.useRef(null)
      const engineRef = React.useRef(null)
      const [selected, setSelected] = useState(null)
      const [rotate, setRotate] = useState(true)
      const [, force] = useState(0)

      const graph = useMemo(() => buildMemoryGraph(entries, entities), [entries, entities])

      useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas || !canvas.getContext) return undefined
        let engine
        try {
          engine = new GraphEngine(canvas, {
            onPick: (id) => setSelected(id || null),
            onHover: () => {},
          })
        } catch { return undefined }
        engineRef.current = engine
        engine.setGraph(graph)
        return () => { engine.destroy(); engineRef.current = null }
        // The engine is created once; data flows in through the effect below.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      useEffect(() => {
        const engine = engineRef.current
        if (!engine) return
        engine.setGraph(graph)
        force((n) => n + 1)
      }, [graph])

      useEffect(() => { engineRef.current && engineRef.current.setQuery(q) }, [q])
      useEffect(() => { engineRef.current && engineRef.current.setSelected(selected) }, [selected])
      useEffect(() => { engineRef.current && engineRef.current.setAutoRotate(rotate) }, [rotate])

      const selNode = selected ? graph.nodes.find((n) => n.id === selected) : null
      useEffect(() => { if (selected && !selNode) setSelected(null) }, [selected, selNode])

      const memCount = graph.nodes.filter((n) => n.kind === 'memory').length
      const entCount = graph.nodes.filter((n) => n.kind === 'entity').length

      // The glass chrome floats over the *dark* canvas on both themes, so its
      // effective surface is the card fill composites over near-black, not the
      // card alone. At 88% opacity that lands on #dcdcdc on the light theme, and
      // the secondary ink (C.dim, tuned for the #fafafa card) drops to 4.25:1
      // there — under the 4.5:1 bar. 95% keeps the effective surface near the
      // card (#f0f0f0 light / #1f1f1f dark) so C.dim clears 5.0:1 / 11.4:1, while
      // 5% translucency + the blur still read as glass. Checked on both themes by
      // test/client.test.mjs, which composites the glass over the canvas base.
      const glass = {
        background: `color-mix(in srgb, var(--dsw-alias-card-fill, #fafafa) ${GLASS_MIX}%, transparent)`,
        border: `1px solid ${C.line}`,
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        boxShadow: '0 8px 30px rgba(0,0,0,0.28)',
      }

      const legendDot = (color, shape) => h('span', {
        style: {
          width: 9, height: 9, display: 'inline-block', flexShrink: 0,
          background: shape === 'diamond' ? 'transparent' : color,
          border: shape === 'diamond' ? `1.5px solid ${color}` : 'none',
          borderRadius: shape === 'diamond' ? 1 : 999,
          transform: shape === 'diamond' ? 'rotate(45deg)' : 'none',
          boxShadow: `0 0 6px ${color}`,
        },
      })

      return h('div', {
        style: {
          position: 'relative', width: '100%',
          height: 'clamp(380px, 56vh, 620px)',
          borderRadius: 12, overflow: 'hidden',
          border: `1px solid ${C.line}`, background: GRAPH.bg2,
        },
      },
        h('canvas', {
          ref: canvasRef,
          style: { position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block', touchAction: 'none' },
        }),

        graph.nodes.length === 0
          ? h('div', {
              style: {
                position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', gap: 8, textAlign: 'center',
                color: 'rgba(226,235,250,0.82)', fontSize: 13, padding: 24, pointerEvents: 'none',
              },
            },
              h('div', { style: { fontSize: 15, fontWeight: 600, color: '#ffffff' } }, '星空还没点亮'),
              h('div', null, '聊点实际的，或点右上角「＋ 新增」写一条记忆——'),
              h('div', null, '它会化作一颗星，提到的实体也会被连成线。'),
            )
          : null,

        // HUD: counts + how to drive it. DOM text on a glass card → theme-adaptive.
        h('div', {
          style: {
            position: 'absolute', top: 10, left: 10, ...glass,
            borderRadius: 9, padding: '7px 11px', fontSize: 11, color: C.dim, lineHeight: 1.7,
            maxWidth: 'calc(100% - 20px)',
          },
        },
          h('div', { style: { color: C.text, fontWeight: 600, fontSize: 12 } },
            `记忆之星 ${memCount} · 实体 ${entCount} · 连线 ${graph.edges.length}`),
          h('div', null, '拖动旋转 · 滚轮缩放 · 点击星点查看详情'),
        ),

        // controls
        h('div', { style: { position: 'absolute', top: 10, right: 10, display: 'flex', gap: 6 } },
          h('button', {
            type: 'button', onClick: () => setRotate((v) => !v),
            title: rotate ? '暂停自动旋转' : '开启自动旋转',
            style: {
              ...glass, borderRadius: 7, padding: '4px 9px', fontSize: 11,
              color: C.text, cursor: 'pointer',
            },
          }, rotate ? '⏸ 旋转' : '▶ 旋转'),
          h('button', {
            type: 'button', onClick: () => { engineRef.current && engineRef.current.resetView() },
            title: '回到初始视角',
            style: {
              ...glass, borderRadius: 7, padding: '4px 9px', fontSize: 11,
              color: C.text, cursor: 'pointer',
            },
          }, '重置视角'),
        ),

        // legend
        h('div', {
          style: {
            position: 'absolute', bottom: 10, left: 10, ...glass,
            borderRadius: 9, padding: '7px 11px', fontSize: 10.5, color: C.dim,
            display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', maxWidth: 'calc(100% - 20px)',
          },
        },
          ...STORE_ORDER.map((key) => h('span', {
            key, style: { display: 'inline-flex', alignItems: 'center', gap: 5 },
          }, legendDot(GRAPH.store[key]), h('span', { style: { color: C.text } }, STORE_META[key].label))),
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5 } },
            legendDot(GRAPH.entity.技术, 'diamond'), h('span', { style: { color: C.text } }, '实体卡')),
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5 } },
            h('span', {
              style: {
                width: 9, height: 9, borderRadius: 999, display: 'inline-block',
                border: `1.5px solid ${GRAPH.pinned}`, boxShadow: `0 0 6px ${GRAPH.pinned}`,
              },
            }),
            h('span', { style: { color: C.text } }, '钉住')),
        ),

        // detail drawer — reuses the list view's own cards, so CRUD is identical.
        selNode
          ? h('div', {
              style: {
                position: 'absolute', top: 10, right: 10, bottom: 10, width: 'min(360px, calc(100% - 20px))',
                ...glass, borderRadius: 11, padding: 12, overflowY: 'auto',
                display: 'flex', flexDirection: 'column', gap: 8,
              },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                h('div', { style: { flex: 1, fontSize: 12, fontWeight: 700, color: C.text } },
                  selNode.kind === 'memory' ? `记忆 #${selNode.ref.id} · ${selNode.dim}` : `实体卡 · ${selNode.type}`),
                h('button', {
                  type: 'button', onClick: () => setSelected(null),
                  style: {
                    border: `1px solid ${C.line}`, background: 'transparent', color: C.dim,
                    borderRadius: 6, padding: '2px 9px', fontSize: 11, cursor: 'pointer',
                  },
                }, '关闭'),
              ),
              selNode.kind === 'memory'
                ? h(Entry, {
                    entry: selNode.ref, onPin, onArchive, onEdit,
                    onRemove: (id) => { onRemove(id); setSelected(null) },
                  })
                : h(EntityCard, {
                    entity: selNode.ref,
                    onRemove: (id) => { onRemoveEntity(id); setSelected(null) },
                  }),
              selNode.kind === 'memory' && (selNode.ref.content || '').length > 0
                ? h('div', { style: { fontSize: 10.5, color: C.dim, lineHeight: 1.6 } },
                    `这条记忆提到了 ${graph.edges.filter((e) => e.from === selNode.id).length} 个实体——图上与它相连的菱形就是。`)
                : null,
            )
          : null,
      )
    }

    /* -------------------------------- page --------------------------------- */

    function MemoryPage() {
      const [data, setData] = useState(null)
      const [status, setStatus] = useState(null)
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(true)
      const [q, setQ] = useState('')
      const [storeFilter, setStoreFilter] = useState('all')
      const [showArchived, setShowArchived] = useState(false)
      const [adding, setAdding] = useState(false)
      const [newText, setNewText] = useState('')
      const [newDim, setNewDim] = useState('笔记')
      const [newStore, setNewStore] = useState('memory')
      const [busy, setBusy] = useState(false)
      /** 'entries' or 'entities' — two different questions, two views. */
      /** 'graph' (the star chart, the default landing view), 'entries' or 'entities'. */
      const [tab, setTab] = useState('graph')
      const [scanNote, setScanNote] = useState('')

      const load = useCallback(async () => {
        try {
          const [entries, st] = await Promise.all([
            getJson('/api/memory/entries'),
            getJson('/api/memory/status'),
          ])
          setData(entries)
          setStatus(st)
          setError('')
        } catch (e) {
          setError(e.message || String(e))
        } finally {
          setLoading(false)
        }
      }, [])

      useEffect(() => { void load() }, [load])

      const act = async (fn) => {
        setBusy(true)
        try {
          await fn()
          await load()
        } catch (e) {
          setError(e.message || String(e))
        } finally {
          setBusy(false)
        }
      }

      const onPin = (id, pinned) => act(() => postJson('/api/memory/update', { id, pinned }))
      const onArchive = (id, archived) => act(() => postJson('/api/memory/update', { id, archived }))
      const onRemove = (id) => act(() => postJson('/api/memory/remove', { id }))
      const onRemoveEntity = (id) => act(() => postJson('/api/memory/entity/remove', { id }))
      const onEdit = async (id, content, mode) => {
        if (mode === 'merge') await postJson('/api/memory/merge', { id, content })
        else await postJson('/api/memory/update', { id, content })
        await load()
      }

      const add = async () => {
        const content = newText.trim()
        if (!content) return
        setBusy(true)
        try {
          await postJson('/api/memory/create', { content, dim: newDim, store: newStore })
          setNewText('')
          setAdding(false)
          await load()
        } catch (e) {
          setError(e.message || String(e))
        } finally {
          setBusy(false)
        }
      }

      const entries = (data && data.entries) || []
      const entities = (data && data.entities) || []
      const filtered = useMemo(() => {
        const needle = q.trim().toLowerCase()
        return entries
          .filter((e) => (showArchived ? true : !e.archived))
          .filter((e) => (storeFilter === 'all' ? true : e.store === storeFilter))
          .filter((e) => (!needle ? true : e.content.toLowerCase().includes(needle) || e.dim.includes(needle)))
          .sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
            return (b.score || 0) - (a.score || 0)
          })
      }, [entries, q, storeFilter, showArchived])

      const grouped = useMemo(() => {
        const out = { memory: [], work: [], self: [] }
        for (const e of filtered) (out[e.store] || out.memory).push(e)
        return out
      }, [filtered])

      const shownEntities = useMemo(() => {
        const needle = q.trim().toLowerCase()
        return entities
          .filter((e) => (!needle
            ? true
            : e.name.toLowerCase().includes(needle)
              || e.type.includes(needle)
              || JSON.stringify(e.attributes || {}).toLowerCase().includes(needle)))
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      }, [entities, q])

      const scan = async () => {
        setBusy(true)
        setScanNote('')
        try {
          const r = await postJson('/api/memory/sweep', {})
          const res = (r && r.result) || {}
          setScanNote(`扫到 ${res.scanned || 0} 个会话，其中 ${res.queued || 0} 个有未整理的内容，已排队处理。`)
          await load()
        } catch (e) {
          setError(e.message || String(e))
        } finally {
          setBusy(false)
        }
      }

      if (loading) {
        return h('div', { style: { padding: 32, color: C.dim, fontSize: 13 } }, '正在读记忆…')
      }

      if (error && !data) {
        return h('div', { style: { padding: 32, color: C.danger, fontSize: 13 } },
          h('div', { style: { marginBottom: 8, fontWeight: 600 } }, '读取失败'),
          h('div', { style: { color: C.dim, fontFamily: 'monospace', fontSize: 12 } }, error),
          h('div', { style: { marginTop: 12, color: C.dim, fontSize: 12 } },
            '如果这里是 404，说明插件的路由没挂上——检查它的 inject 列表里有没有 connection。'),
        )
      }

      const stats = (data && data.stats) || { memory: 0, work: 0, self: 0, total: 0, archived: 0 }
      const budgets = (data && data.budgets) || { memory: 350000, work: 200000, self: 100000, standing: 20000 }
      const last = status && status.lastConsolidation
      const fails = (status && status.fails) || {}
      const failRows = Object.entries(fails).filter(([, v]) => v && Number(v.count) > 0)
      const pending = (data && data.sessions) || []
      const pendingCount = Array.isArray(pending)
        ? pending.filter((s) => !s.done).length
        : Number(pending && pending.scanned ? pending.scanned - pending.done : 0)

      // Token estimate mirrors the renderer: ascii / 4, wide chars × 1.5.
      const estTokens = (rows) => rows.reduce((sum, e) => {
        const s = String(e.content)
        const ascii = (s.match(/[\x20-\x7e]/g) || []).length
        return sum + Math.ceil(ascii / 4 + (s.length - ascii) * 1.5)
      }, 0)

      const live = entries.filter((e) => !e.archived)
      const storeTokens = {
        memory: estTokens(live.filter((e) => e.store === 'memory')),
        work: estTokens(live.filter((e) => e.store === 'work')),
        self: estTokens(live.filter((e) => e.store === 'self')),
      }
      const standingTokens = estTokens(live.filter((e) => e.pinned))

      // The budget card and the last-run card are pulled out so the star chart
      // can sit directly under the tabs as the landing view, with these two as
      // supporting detail below it. In the list views they stay on top, where
      // they read as the summary they are. Same JSX, two positions.
      const budgetsCard = h('div', {
        style: { marginTop: 14, padding: 12, borderRadius: 8, background: C.card, border: `1px solid ${C.line}` },
      },
        standingTokens > 0
          ? h('div', { style: { marginBottom: 10 } },
              h('div', { style: { fontSize: 11, color: C.accentText, marginBottom: 5, fontWeight: 600 } },
                `钉住的规则 · ${live.filter((e) => e.pinned).length} 条 · 排在所有事实之前`),
              h(Bar, { value: standingTokens, cap: budgets.standing, color: C.accentFill }),
            )
          : null,
        h('div', { style: { display: 'flex', gap: 20, flexWrap: 'wrap' } },
          ...STORE_ORDER.map((key) => {
            const meta = STORE_META[key]
            return h('div', { key, style: { flex: 1, minWidth: 200 } },
              h('div', { style: { fontSize: 11, color: C[meta.color], marginBottom: 5, fontWeight: 600 } },
                `${meta.label} · ${stats[key] || 0} 条`),
              h(Bar, { value: storeTokens[key], cap: budgets[key], color: C[meta.color] }),
            )
          }),
        ),
        h('div', { style: { marginTop: 9, fontSize: 11, color: C.dim, lineHeight: 1.6 } },
          '预算只是保险上限，不是目标——几百条记忆也就几千 token。超过上限的条目会从注入块里掉出去，但不会从磁盘上消失。',
        ),
        stats.archived > 0
          ? h('div', { style: { marginTop: 4, fontSize: 11, color: C.warnText } },
              `已归档 ${stats.archived} 条：不注入，但还在磁盘上，可随时恢复。`)
          : null,
      )

      const lastRunCard = last ? h('div', {
        style: {
          marginTop: 10, padding: '9px 12px', borderRadius: 8, fontSize: 11.5,
          background: last.ok ? C.goodTint : C.warnTint,
          border: `1px solid ${last.ok ? C.goodBorder : C.warnBorder}`,
          color: C.dim, lineHeight: 1.65,
        },
      },
        h('span', { style: { color: last.ok ? C.goodText : C.warnText, fontWeight: 600 } },
          last.ok ? '上次整理成功' : '上次整理未完成'),
        last.skipped ? h('span', null, ` · 跳过原因：${last.skipped}`) : null,
        last.applied
          ? h('span', null,
              ` · 新增 ${last.applied.added}、改写 ${last.applied.updated}、合并 ${last.applied.merged}`,
              last.applied.failed ? `、失败 ${last.applied.failed}` : '',
              ` · 读了 ${last.messages} 条消息`)
          : null,
        typeof last.promptChars === 'number' ? h('span', null, ` · 送审 ${last.promptChars.toLocaleString()} 字符`) : null,
        last.note ? h('div', { style: { marginTop: 3, color: C.warnText } }, last.note) : null,
        last.answerHead
          ? h('div', {
              style: {
                marginTop: 5, paddingTop: 5, borderTop: `1px solid ${C.line}`,
                fontFamily: 'monospace', fontSize: 10.5, color: C.dim,
                whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 90, overflowY: 'auto',
              },
            }, last.answerHead)
          : null,
      ) : null

      return h('div', {
        style: { padding: '18px 22px', color: C.text, fontSize: 13, overflowY: 'auto', height: '100%', boxSizing: 'border-box' },
      },
        // ---- header ----
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 4, flexWrap: 'wrap' } },
          h('div', { style: { fontSize: 17, fontWeight: 700, letterSpacing: 0.2 } }, '长期记忆'),
          h('div', { style: { fontSize: 11, color: C.dim } },
            '三份记忆每轮都随请求整块发出 · 不是检索结果'),
          failRows.length > 0
            ? h('span', {
                title: failRows.map(([id, v]) => `${id}: ${v.count} 次 · ${v.reason || ''}`).join('\n'),
                style: {
                  fontSize: 11, fontWeight: 600, padding: '1px 7px', borderRadius: 999,
                  background: C.dangerTint, border: `1px solid ${C.dangerBorder}`, color: C.danger,
                },
              }, `整理失败 ${failRows.length} 个会话`)
            : null,
          h('div', { style: { flex: 1 } }),
          h('button', {
            type: 'button', onClick: () => void scan(), disabled: busy,
            title: '扫描所有会话日志，把还没整理过的排进队列',
            style: {
              border: `1px solid ${C.line}`, background: 'transparent', color: C.dim,
              borderRadius: 6, padding: '3px 10px', fontSize: 11,
              cursor: busy ? 'default' : 'pointer',
            },
          }, '补扫历史'),
          h('button', {
            type: 'button', onClick: () => void load(), disabled: busy,
            style: {
              border: `1px solid ${C.line}`, background: 'transparent', color: C.dim,
              borderRadius: 6, padding: '3px 10px', fontSize: 11, cursor: 'pointer',
            },
          }, '刷新'),
          h('button', {
            type: 'button', onClick: () => { setAdding((v) => !v); setNewText('') },
            style: {
              border: 'none', background: C.accentFill, color: C.onAccent, fontWeight: 600,
              borderRadius: 6, padding: '3px 12px', fontSize: 11, cursor: 'pointer',
            },
          }, adding ? '收起' : '＋ 新增'),
        ),

        scanNote
          ? h('div', { style: { marginTop: 8, fontSize: 11.5, color: C.goodText } }, scanNote)
          : null,

        failRows.length > 0
          ? h('div', {
              style: {
                marginTop: 10, padding: '8px 11px', borderRadius: 6, fontSize: 11.5,
                background: C.dangerTint, border: `1px solid ${C.dangerBorder}`, color: C.danger,
                lineHeight: 1.65,
              },
            },
            h('div', { style: { fontWeight: 600, marginBottom: 3 } }, '这些会话整理失败了，内容还没进记忆：'),
            ...failRows.slice(0, 5).map(([id, v]) =>
              h('div', { key: id, style: { fontFamily: 'monospace', fontSize: 10.5 } },
                `${id} · ${v.count} 次 · ${String(v.reason || '').slice(0, 160)}`)),
            failRows.length > 5 ? h('div', null, `…还有 ${failRows.length - 5} 个`) : null,
            h('div', { style: { marginTop: 4, color: C.dim } },
              '失败不会推进进度，下次补扫会重试同一段。原因写在 failures.json 里。'),
          )
          : null,

        pendingCount > 0
          ? h('div', { style: { marginTop: 10, fontSize: 11.5, color: C.dim, lineHeight: 1.65 } },
              h('span', { style: { color: C.warnText, fontWeight: 600 } }, `${pendingCount} 个会话还没整理`),
              ' · 后台每两分钟自动扫一次；想立刻处理就点「补扫历史」。')
          : null,

        error ? h('div', {
          style: {
            marginTop: 10, padding: '7px 10px', borderRadius: 6, fontSize: 12,
            background: C.dangerTint, border: `1px solid ${C.dangerBorder}`, color: C.danger,
          },
        }, error) : null,

        // ---- add form ----
        adding ? h('div', {
          style: {
            marginTop: 12, padding: 12, borderRadius: 8,
            background: C.card, border: `1px solid ${C.line}`,
          },
        },
          h('textarea', {
            value: newText,
            onChange: (e) => setNewText(e.target.value),
            placeholder: '一条要长期记住的事实。写成独立的一句话，比如「用户的笔记本是 Ubuntu 26.04，主机名 lan105」。',
            rows: 3,
            style: {
              width: '100%', boxSizing: 'border-box', resize: 'vertical',
              background: C.bg, color: C.text, border: `1px solid ${C.line}`,
              borderRadius: 6, padding: '7px 9px', fontSize: 13, fontFamily: 'inherit',
            },
          }),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('select', {
              value: newStore,
              onChange: (e) => {
                const v = e.target.value
                setNewStore(v)
                setNewDim(v === 'self' ? '身份' : v === 'work' ? '事' : '笔记')
              },
              style: { background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 6, padding: '3px 8px', fontSize: 12 },
            },
              h('option', { value: 'memory' }, '关于用户'),
              h('option', { value: 'work' }, '工作记录'),
              h('option', { value: 'self' }, '关于它自己'),
            ),
            h('select', {
              value: newDim,
              onChange: (e) => setNewDim(e.target.value),
              style: { background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 6, padding: '3px 8px', fontSize: 12 },
            }, (newStore === 'self'
              ? ['身份', '成长', '关系', '世界观', '好奇', '创意', '价值', '情感', '预测', '存在']
              : newStore === 'work'
                ? ['序', '事', '判']
                : ['称呼', '身份', '性格', '沟通', '偏好', '学习', '工作方式', '目标', '环境', '纠正', '安全', '重要', '笔记']
            ).map((d) => h('option', { key: d, value: d }, d))),
            h('div', { style: { flex: 1 } }),
            h('button', {
              type: 'button', onClick: add, disabled: busy || !newText.trim(),
              style: {
                background: newText.trim() ? C.accentFill : C.card2, color: newText.trim() ? C.onAccent : C.dim,
                border: 'none', borderRadius: 6, padding: '4px 14px', fontSize: 12,
                cursor: newText.trim() ? 'pointer' : 'default', fontWeight: 600,
              },
            }, busy ? '写入中…' : '写入'),
          ),
        ) : null,

        // ---- budgets + last run (on top in the list views; below the chart) ----
        tab !== 'graph' ? budgetsCard : null,
        tab !== 'graph' ? lastRunCard : null,

        // ---- tabs + filters ----
        h('div', { style: { display: 'flex', gap: 8, margin: '14px 0 10px', alignItems: 'center', flexWrap: 'wrap' } },
          ...[['graph', '星图'], ['entries', `记忆 · ${entries.length}`], ['entities', `实体卡 · ${entities.length}`]].map(([v, label]) =>
            h('button', {
              key: v,
              type: 'button',
              onClick: () => setTab(v),
              style: {
                border: 'none', borderBottom: `2px solid ${tab === v ? C.accent : 'transparent'}`,
                background: 'transparent', color: tab === v ? C.text : C.dim,
                padding: '4px 2px', fontSize: 12.5, fontWeight: tab === v ? 700 : 500,
                cursor: 'pointer', marginRight: 6,
              },
            }, label)),
          h('div', { style: { flex: 1 } }),
          h('input', {
            value: q,
            onChange: (e) => setQ(e.target.value),
            placeholder: tab === 'entities' ? '搜索实体名、类型或属性…'
              : tab === 'graph' ? '搜索记忆或实体，匹配的星点会亮起…'
              : '搜索记忆内容或维度…',
            style: {
              flex: '0 1 260px', minWidth: 160, background: C.bg, color: C.text,
              border: `1px solid ${C.line}`, borderRadius: 6, padding: '5px 9px', fontSize: 12,
            },
          }),
          tab === 'entries'
            ? h('label', {
                style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: C.dim, cursor: 'pointer' },
              },
                h('input', {
                  type: 'checkbox', checked: showArchived,
                  onChange: (e) => setShowArchived(e.target.checked),
                }),
                '含已归档',
              )
            : null,
        ),

        tab === 'entries'
          ? h('div', { style: { display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' } },
              ...[['all', '全部'], ['memory', '关于用户'], ['work', '工作记录'], ['self', '它自己']].map(([v, label]) =>
                h('button', {
                  key: v,
                  type: 'button',
                  onClick: () => setStoreFilter(v),
                  style: {
                    border: `1px solid ${storeFilter === v ? C.accent : C.line}`,
                    background: storeFilter === v ? C.accentTint : 'transparent',
                    color: storeFilter === v ? C.accentText : C.dim,
                    borderRadius: 6, padding: '3px 10px', fontSize: 11, cursor: 'pointer',
                  },
                }, label)),
            )
          : null,

        /* ------------------------------ star chart --------------------------- */
        tab === 'graph'
          ? h('div', null,
              h(GraphView, {
                entries, entities, q,
                onPin, onArchive, onEdit, onRemove, onRemoveEntity,
              }),
              budgetsCard,
              lastRunCard,
            )
          : null,

        /* ------------------------------ entities ----------------------------- */
        tab === 'entities'
          ? (shownEntities.length === 0
              ? h('div', {
                  style: {
                    padding: '40px 20px', textAlign: 'center', color: C.dim,
                    border: `1px dashed ${C.line}`, borderRadius: 8, lineHeight: 1.9,
                  },
                },
                h('div', { style: { fontSize: 13, marginBottom: 6, color: C.text } }, '还没有实体卡。'),
                h('div', null, '实体卡记的是「东西」：人、地点、项目、任务、技术、结论，以及失败过的做法。'),
                h('div', null, '整理器在读对话时会顺带把它们分出来，同名的会并成一张，属性越攒越全。'),
              )
              : h('div', {
                  style: { display: 'flex', gap: 18, alignItems: 'flex-start', flexWrap: 'wrap' },
                },
                ...ENTITY_TYPES.map((type) => {
                  const rows = shownEntities.filter((e) => e.type === type)
                  if (rows.length === 0) return null
                  return h('div', { key: type, style: { flex: '1 1 320px', minWidth: 0 } },
                    h('div', {
                      style: {
                        fontSize: 11, color: entityColor(type), fontWeight: 600, marginBottom: 7,
                        display: 'flex', alignItems: 'center', gap: 6,
                      },
                    }, `${type} · ${rows.length}`),
                    ...rows.map((e) => h(EntityCard, { key: e.id, entity: e, onRemove: onRemoveEntity })),
                  )
                }),
              ))
          : null,

        // ---- entries: empty ----
        tab === 'entries' && filtered.length === 0
          ? h('div', {
              style: {
                padding: '40px 20px', textAlign: 'center', color: C.dim,
                border: `1px dashed ${C.line}`, borderRadius: 8, lineHeight: 1.9,
              },
            },
            q || storeFilter !== 'all'
              ? h('div', null, '没有匹配的记忆。')
              : h('div', null,
                  h('div', { style: { fontSize: 13, marginBottom: 6, color: C.text } }, '还是一张白纸。'),
                  h('div', null, '聊点实际的——你的机器、你的偏好、你不希望它做的事。'),
                  h('div', null, '一轮对话结束后，后台整理会把值得记的写进来；也可以点右上角「＋ 新增」直接写一条。'),
                ),
          )
          : null,

        // ---- entries: three stores, side by side ----
        tab === 'entries' && filtered.length > 0
          ? h('div', { style: { display: 'flex', gap: 18, alignItems: 'flex-start', flexWrap: 'wrap' } },
              ...STORE_ORDER
                .filter((key) => storeFilter === 'all' || storeFilter === key)
                .map((key) => {
                  const meta = STORE_META[key]
                  const rows = grouped[key] || []
                  return h('div', { key, style: { flex: '1 1 340px', minWidth: 0 } },
                    h('div', {
                      style: {
                        fontSize: 11, color: C[meta.color], fontWeight: 600, marginBottom: 7,
                        display: 'flex', alignItems: 'center', gap: 6,
                      },
                    }, `${meta.label} · ${rows.length} 条`,
                       h('span', { style: { color: C.dim, fontWeight: 400 } }, meta.dims)),
                    rows.length === 0
                      ? h('div', { style: { fontSize: 12, color: C.dim, padding: '12px 0' } },
                          key === 'work'
                            ? '（还没有工作记录——它还没写下做过什么、判过什么）'
                            : key === 'self'
                              ? '（这个 store 还是空的——它还没写下关于自己的话）'
                              : '（这个 store 还是空的）')
                      : rows.map((e) => h(Entry, {
                          key: e.id, entry: e, onPin, onArchive, onEdit, onRemove,
                        })),
                  )
                }),
            )
          : null,

        // ---- footer note ----
        h('div', {
          style: {
            marginTop: 22, paddingTop: 12, borderTop: `1px solid ${C.line}`,
            fontSize: 11, color: C.dim, lineHeight: 1.75,
          },
        },
          h('div', { style: { marginBottom: 4 } },
            h('b', { style: { color: C.text } }, '星图'), '：每条记忆是一颗星，按三本 store 聚成青/琥珀/紫三团星云；',
            '实体卡是菱形亮节点。一条记忆提到了某个实体，它们之间就连成流线——事实围着它所说的事物转。',
            '钉住的规则戴金环，归档的星暗淡。拖动旋转、滚轮缩放、点星点查看详情并就地编辑。'),
          h('div', null,
            h('b', { style: { color: C.text } }, '怎么进来的'), '：一轮对话结束后，后台整理器直接读会话日志文件，',
            '把值得记的写成 add / update / merge——它没有删除能力。这个动作不依赖会话开着，',
            '所以关掉窗口、重启进程之后照样会补上；「补扫历史」就是立刻做一次。'),
          h('div', { style: { marginTop: 4 } },
            h('b', { style: { color: C.text } }, '查回'), ' 是它真的去查了这条；',
            h('b', { style: { color: C.text } }, '随行'), ' 是这条被塞进了某次请求。只有「查回」参与排序——',
            '把「被展示」算成「被使用」会让注入集合变成自我投票，早期赢家永远赢。'),
          h('div', { style: { marginTop: 4 } },
            h('b', { style: { color: C.text } }, '纠正'), ' 维度只追加不改写：要纠正就写一条新的，旧的继续说着它原本说的话。',
            h('b', { style: { color: C.text, marginLeft: 6 } }, '钉住'), ' 的条目会单独排成【Standing instructions】放在所有事实之前。'),
        ),
      )
    }

    /* -------------------------------- apply -------------------------------- */

    /**
     * The sidebar glyph.
     *
     * A panel becomes reachable from the sidebar list only when it registers a
     * `sidebar.panellist` row; `main` alone gives a page nothing links to. The
     * pair is registered together, inside the `main` injection, so the two
     * cannot get out of step — a page with no glyph is invisible, and a glyph
     * with no page throws on click.
     */
    function SidebarIcon() {
      return h('svg', {
        'data-dsh-plugin': 'dsh-memory',
        'data-dsh-part': 'sidebar-icon',
        viewBox: '0 0 16 16',
        width: 16,
        height: 16,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        // A stack of pages: the archive, and the two stores it holds.
        h('path', { d: 'M8 1.8 2.2 4.6 8 7.4l5.8-2.8L8 1.8Z' }),
        h('path', { d: 'M2.2 8 8 10.8 13.8 8' }),
        h('path', { d: 'M2.2 11.2 8 14 13.8 11.2' }),
      )
    }

    function apply(ctx) {
      // A published trace, not a debug leftover.
      //
      // `apply()` running and the panel being reachable are different facts, and
      // from the outside they look the same when the panel is missing. Writing
      // down that this module applied — and whether the seats it needs were
      // there — turns "I cannot see it" into an answerable question:
      // `window.__dshMemory.applies === 0` means the bundle never ran;
      // `applies > 0` with `hasSlots` false means it ran without its seat.
      //
      // `applies` counts rather than reports, because a live patch reload calls
      // apply() again without unloading: a reset to 1 would read as a first boot.
      try {
        const w = typeof window !== 'undefined' ? window : null
        if (w) {
          const prev = w.__dshMemory
          w.__dshMemory = {
            applies: (prev && typeof prev.applies === 'number' ? prev.applies : 0) + 1,
            hasSlots: !!(ctx && ctx.slots),
            hasLayout: !!(ctx && ctx.layout),
            at: Date.now(),
          }
        }
      } catch { /* a diagnostic must never be the reason apply fails */ }

      // `main` gives the page; `sidebar.panellist` gives the row that opens it.
      // Nesting the second injection inside the first is what the host's own
      // panels do: the glyph only appears once the seat it points at exists.
      //
      // Returned, not just called: the injection's disposer is what releases
      // both seats when the plugin unloads. Dropping it leaves a sidebar row
      // that opens a page the runtime has already torn down.
      return ctx.slots.inject('main', () => ctx.slots.inject('sidebar.panellist', () => {
        const stopMain = ctx.slots.register({ name: 'main', key: PANEL_ID }, MemoryPage)
        let stopIcon
        try {
          stopIcon = ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 52,
            label: () => '长期记忆',
          }, SidebarIcon)
        } catch (err) {
          // A glyph without a page is worse than no glyph: the click throws.
          stopIcon?.()
          stopMain()
          throw err
        }
        return () => {
          stopIcon?.()
          stopMain()
        }
      }))
    }

    exports.apply = apply
    exports.inject = inject
    exports.name = 'dsh-memory'
    /*
     * Exposed for tests only.
     *
     * The palette is a contrast decision, and a contrast decision that is only
     * checked by eye drifts back to pretty-but-illegible the moment someone
     * edits a hex value. These let the test recompute the ratio instead of
     * trusting the comment above the table.
     */
    exports.__palette = { DIM_COLOR, DIM_FALLBACK, ENTITY_COLOR, ENTITY_TYPES, STORE_META, DIM_MIX, dimColor, entityColor }
    exports.__theme = C
    /*
     * The star chart's pure half, exposed for the same reason as the palette: a
     * layout or a projection that is only checked by eye drifts. buildMemoryGraph
     * (the mention rule, the degrees), layoutGraph (deterministic, finite, centred)
     * and projectPoint (the camera math the render loop and the hit-test share)
     * are all testable without a canvas. GRAPH is the canvas-only cosmic palette;
     * its node colours are checked against the dark background as graphical
     * objects (3:1), a different bar from the DOM chips' 4.5:1.
     */
    exports.__graph = {
      GRAPH, graphStoreColor, graphEntityColor, mulberry, hashStr, hexA, clamp,
      memoryLabel, buildMemoryGraph, layoutGraph, projectPoint, GLASS_MIX, CANVAS_BASE,
    }
    return module.exports
  },
})
