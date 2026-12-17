# Changelog

## 0.1.5 — 2026-12-15

- DSH 0.3.0-rc.2 compatibility: `engines.dsh` moved to `>=0.3.0-rc.2 <0.4.0`, peer dependencies updated to the 0.3.0-rc.2 line. No behavior change.

## 0.1.4 — 2026-10-26

- The wallpaper actually renders on DSH 0.2.x. DSH 0.2.x changed how the shell
  layer mounts, so the 0.1.3 metadata fix alone left a blank background.
- Light/dark detection goes through the theme service
  (`getTheme().active.colorScheme`) rather than reading `body`'s background
  colour — with a wallpaper applied `body` is transparent, so the old probe
  always reported the wrong scheme.

## 0.1.3 — 2026-10-26

- Fixed DSH 0.2.x load blockers in `package.json`: a dangling
  `dsh.client.inject` edge to the removed `@deepseek-ai/dsh-client-runtime`, and
  `peerDependencies` that tripped the version gate.

## 0.1.0

- First release: fullscreen image wallpaper (PNG / JPG / WebP / GIF up to 8MB)
  or short-video wallpaper (up to 100MB, 2K and 5–10s clips work).
- Importing a video switches the app to dark mode automatically; video audio is
  an explicit toggle in the settings row.
- The file is kept locally and referenced through `localStorage`; nothing is
  uploaded.
