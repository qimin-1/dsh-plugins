/**
 * Contract for the graph canvas' wheel zoom.
 *
 * The binding used to live in a `useEffect(..., [mode])` that read
 * `graphWrapRef.current`. The panel mounts while the tree is still loading, so
 * on the first (and only) effect pass the canvas does not exist yet and the
 * effect returned early — it never ran again because `mode` did not change.
 * Buttons kept working (React handlers) and the wheel was dead until the user
 * toggled 列表 / 图谱, which remounted the canvas and re-ran the effect. This
 * is a shape of registration, not render output, so it is tested as a shape:
 * the listener must be attached by the canvas ref callback, which fires when
 * the node actually mounts.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const pluginDir = path.resolve(here, '..')
const clientFile = path.join(pluginDir, 'lib', 'client.js')

test('wheel zoom binds to the canvas when the canvas mounts', () => {
  const source = fs.readFileSync(clientFile, 'utf8')

  assert.match(
    source,
    /ref:\s*attachGraphWrap/,
    'the graph canvas must use the attachGraphWrap ref so the listener follows the node',
  )
  assert.equal(
    (source.match(/addEventListener\('wheel'/g) || []).length,
    1,
    'the canvas is the only wheel target',
  )

  const start = source.indexOf('const attachGraphWrap')
  assert.ok(start > 0, 'attachGraphWrap must exist')
  const end = source.indexOf('}, [])', start)
  assert.ok(end > start, 'attachGraphWrap must be a useCallback with no changing deps')
  const body = source.slice(start, end)

  assert.match(body, /graphWrapRef\.current = el/, 'fitGraph still reads graphWrapRef')
  assert.match(body, /addEventListener\('wheel', onWheel, \{ passive: false \}\)/, 'wheel must be non-passive so preventDefault works')
  assert.match(body, /removeEventListener\('wheel', onWheel\)/, 'a detached canvas must drop its listener')
  assert.match(body, /e\.deltaMode === 1/, 'line/page deltas need pixel normalisation')

  // Touch is bound in the same ref callback, for the same lifecycle reason.
  // One finger pans; two fingers pinch around their midpoint and can pan with
  // it. The one-finger path has a slop threshold and only then preventDefaults
  // so a tap still reaches the node's click handler.
  assert.match(body, /addEventListener\('touchstart', onTouchStart, \{ passive: false \}\)/)
  assert.match(body, /addEventListener\('touchmove', onTouchMove, \{ passive: false \}\)/)
  assert.match(body, /addEventListener\('touchend', onTouchEnd\)/)
  assert.match(body, /removeEventListener\('touchmove', onTouchMove\)/)
  assert.match(body, /e\.touches\.length >= 2/, 'pinch needs a two-touch branch')
  assert.match(body, /Math\.hypot\(a\.clientX - b\.clientX, a\.clientY - b\.clientY\)/, 'pinch distance')
  assert.match(body, /Math\.hypot\(dx, dy\) < 6/, 'one-finger drag needs a tap/pan slop threshold')

  for (const ev of ['wheel', 'touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    assert.equal(
      (source.match(new RegExp(`addEventListener\\('${ev}'`, 'g')) || []).length,
      1,
      `${ev} must have exactly one binding`,
    )
  }
})