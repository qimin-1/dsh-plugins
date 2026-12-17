# dsh-mobile-mode

[简体中文](README.zh.md)

A plugin that adds a phone layout to the **DeepSeek Harness (DSH) web UI**. Previously this was done by editing core source files (four files in `ui-layout` / `ui-settings-general`) and was wiped on every DSH upgrade; this plugin packages the same effect as an **independent plugin**, so upgrading DSH no longer requires re-patching source.

## Effects (active only below a 768px viewport)

- **Single-column shell & sidebar drawer**: provided by DSH core since 0.2.3 (`data-sidebar-drawer`, backdrop z-index 70, `selectPanel` auto-collapse); this plugin **no longer re-implements it** and no longer overrides `sidebarCol` — early versions did, which hid the core collapse button and caused "click does nothing, only the screen dims".
- Settings panel becomes **fullscreen + a horizontally scrollable top tab strip** (no longer an 800px-wide desktop dialog squeezed into a phone).
- Phone touch layer: every button/tab/menu item gets a minimum 36px hit area (40px for tabs), and 9–10.5px micro-text in dense panels is raised to 11.5px. **Active only with `pointer: coarse` and below 768px.**
- Desktop (≥768px) is **completely unaffected**.

## How it works (why upgrades don't lose it)

No core source is touched; everything uses public extension points:

1. `package.json` declares `dsh.client` (`platform: web`); the DSH web host loads `lib/client.js` as a client module (the official [Client module](https://github.com/deepseek-ai/deepseek-harness) mechanism, `/plugins/??<pkg>/client.js` route).
2. The client module's `apply(ctx)` uses `ctx.slots.inject("shell.overlay")` + `ctx.slots.register(...)` to register a component into the root-scope **`shell.overlay`** slot.
3. That component only injects a `<style>` block; it renders no UI and does not own drawer state:

   ```js
   ctx.slots.inject("shell.overlay", () => ctx.slots.register(
     { name: "shell.overlay", id: "mobile-mode", order: 100 },
     MobileShell   // only returns <style data-dsh-mobile-mode>
   ))
   ```

4. The settings panel uses the core's stable anchor `[data-shortcut-modal="settings"]` for fullscreen, not hash-based class names.
5. The phone touch layer uses generic selectors (`button` / `[role=tab]` / `[role=menuitem]` / `a[href]`) to enlarge hit areas, so it applies to **all plugins**, including the third-party plugin market.

Only two core DOM anchors are relied on:
`[data-shortcut-modal="settings"]` and `[data-shell-overlay]`.

## Install

```bash
# 1. Put this directory on the DSH machine, e.g. /path/to/mobile-mode-plugin
# 2. Register it as a dependency (link: local dir) and add it to bundles in the Web profile
#    ~/.dsh/profiles/web/package.json:
#      "dependencies":   { "dsh-mobile-mode": "link:/path/to/mobile-mode-plugin" }
#      "dsh.profile.bundles": [ ..., "dsh-mobile-mode" ]
# 3. Install dependencies
cd ~/.dsh/profiles/web && pnpm install --no-frozen-lockfile
#    (profile lockfile lacks this link dependency; without the flag frozen-lockfile stops it;
#     in no-TTY environments also add --config.confirmModulesPurge=false or run with CI=true)
# 4. Restart
systemctl restart dsh-web
```

The official CLI also works: `dsh plugin --profile web add dsh-mobile-mode` (once published to npm).

## Verify

1. Switch a phone / browser devtools to 390×844:
   - chat area is full width, core's own collapse button is at top-left;
   - click it → sidebar drawer slides out + backdrop; click backdrop to close;
   - open settings → panel fills the screen, tabs at the top.
2. Switch back to 1440×900: sidebar is 280px as normal, no regression.

## Relation to source patches

- This plugin **replaces** `patch-9/10/11/12` (which directly edited `ui-layout` and `ui-settings-general` source). Since 2026-10-26 those four source edits have been reverted and rebuilt; do not enable both (they stack two copies of CSS).
- If a DSH upgrade changes `[data-shortcut-modal="settings"]` (unlikely), the plugin silently degrades — no error, just the settings panel is no longer fullscreen.

## What to do after upgrading DSH

Nothing. The plugin lives in the profile, not in the source tree; `pnpm build` and source upgrades do not touch it. Only two cases need action: ① the profile's `node_modules` was reinstalled (rerun install); ② the settings-panel anchor changed.

**Measured**: DSH `0.2.1-rc.2`, `0.2.1-rc.3` and `0.2.3-alpha.2` all worked directly.

## Version history

### 0.3.0 — 2026-12-15

DSH 0.3.0-rc.2 compatibility: `engines.dsh` changed to `>=0.3.0-rc.2 <0.4.0` (also in `dsh.engines`); behavior unchanged.

### 0.2.1 — Phone touch layer

Added only one `@media (max-width:767px) and (pointer:coarse)` block: buttons/tabs/menu items get a 36px (tabs 40px) minimum hit area, link badges 24px, and dense-panel 9–10.5px text is raised to 11.5px.
Real 390×844 cold-start measurement: Superagent small targets 19 → 0; plugin market 199 → 9 (remaining 9 are 12px repo badge links); Bot small text 35 → 1.

### 0.2.0 — Giving the drawer back to core

Since DSH 0.2.3 core has its own phone drawer (below 768px: `data-sidebar-drawer`, sidebar absolute z71, backdrop z70, `selectPanel` auto-collapse).
0.1.x kept its own drawer and overrode `sidebarCol` to `display:none` recognizing only its own attribute — **that was the root cause of "the official collapse button does nothing, only the screen dims"**: core state became "expanded" while the plugin's `display:none` made the sidebar width 0.
0.2.0 removed the custom drawer, half-circle handle, `coreToggle`, duplicate backdrop and z-index overrides, keeping only the fullscreen settings panel.

### 0.1.1 — Fixed phone "More → Plugins" only dimming

Raised the sidebar layer above the core backdrop, removed the duplicate scrim, and closed the drawer after selecting a menu item/plugin. (After 0.2.0 this whole area is handled by core; kept as history only.)

```bash
npm test
```

## License

MIT
