import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

test('0.2.0 leaves the phone drawer to the DSH shell', () => {
  // The previous version re-implemented the drawer and overrode the core column.
  // That override is what made the core's own opener look dead: the shell marked
  // itself expanded while our display:none held the column at zero width.
  assert.doesNotMatch(source, /class\*="sidebarCol"/)
  assert.doesNotMatch(source, /html\[data-dsh-mobile-drawer/)
  assert.doesNotMatch(source, /dsh-mobile-handle/)
  assert.doesNotMatch(source, /coreToggle/)
  // No fixed positioning or z-index of our own: the shell owns mask and drawer.
  assert.doesNotMatch(source, /position:\s*fixed/)
  assert.doesNotMatch(source, /z-index:\s*\d+\s*;/)
})

test('0.2.0 keeps the full-screen settings modal', () => {
  assert.match(source, /\[data-shortcut-modal="settings"\]/)
  assert.match(source, /height: 100dvh !important/)
  assert.match(source, /flex-direction: column !important/)
  assert.match(source, /flex-direction: row !important/)
})

test('0.2.0 scopes every rule to phone width', () => {
  const css = source.match(/const CSS = `([\s\S]*?)`;/)
  assert.ok(css)
  const body = css[1].replace(/\/\*[\s\S]*?\*\//g, '')
  assert.match(body, /@media \(max-width: 767px\)/)
  // After removing comments, the whole sheet must sit inside the phone query.
  const outside = body.replace(/@media \(max-width: 767px\) \{[\s\S]*\}\s*$/, '').trim()
  assert.equal(outside, '')
})

test('0.2.0 registers only a stylesheet, no UI of its own', () => {
  assert.match(source, /h\("style", \{ "data-dsh-mobile-mode": "" \}, CSS\)/)
  assert.doesNotMatch(source, /h\(\s*"button"/)
  assert.match(source, /exports\.inject = inject/)
})

test('0.2.1 adds a coarse-pointer touch layer without touching layout', () => {
  assert.match(source, /@media \(max-width: 767px\) and \(pointer: coarse\)/)
  assert.match(source, /min-height: 36px/)
  assert.match(source, /\[role="tab"\],\s*\n\s*\[role="menuitem"\]/)
  // The touch layer must not position anything or paint above the shell.
  const layer = source.match(/pointer: coarse\) \{([\s\S]*?)\n\}/)
  assert.ok(layer)
  assert.doesNotMatch(layer[1], /(^|[;{\s])position:/)
  assert.doesNotMatch(layer[1], /(^|[;{\s])z-index:/)
  assert.doesNotMatch(layer[1], /(^|[;{\s])(left|right|top|bottom):/)
})

test('package version is 0.2.1', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.version, '0.2.1')
})
