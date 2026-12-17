# Changelog

## 0.3.0 — 2026-12-15

- DSH 0.3.0-rc.2 compatibility: `engines.dsh` moved to `>=0.3.0-rc.2 <0.4.0`. No behavior change.

## 0.2.1

**Touch and size layer for phones, applied to every plugin including third-party
ones.**

- Every button, tab and menu item gets a 36px minimum hit area (40px for tabs),
  and the 9–10.5px micro-text found in dense panels is raised to 11.5px. This
  uses generic selectors (`button`, `[role=tab]`, `[role=menuitem]`, `a[href]`)
  so it reaches plugins this repository does not own — the plugin market panel
  went from 199 undersized targets to 9.
- Only active when `pointer: coarse` **and** the viewport is under 768px. A
  desktop with a touchscreen at a wide window is unaffected.

## 0.2.0

- Removed the duplicated drawer implementation. DSH 0.2.3 ships the phone
  drawer itself (`data-sidebar-drawer`, mask at z-index 70, `selectPanel` closes
  automatically); the plugin had been re-implementing it **and** covering
  `sidebarCol` with `display: none !important`. That override was the root cause
  of the reported "the collapse button does nothing, the screen just dims": the
  core's own button was being hidden while its mask still responded.
- What remains is what core does not provide: the full-screen settings panel.

## 0.1.0

- First release: full-screen settings panel with a horizontally scrollable tab
  strip, replacing the 800px desktop dialog squeezed into a phone viewport.
- Everything is implemented through public extension points — the
  `shell.overlay` slot plus a single injected `<style>`, anchored on
  `[data-shortcut-modal="settings"]`. No core source is modified, so a DSH
  upgrade does not overwrite the plugin.
