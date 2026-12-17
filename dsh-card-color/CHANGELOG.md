# Changelog

## 0.1.5 — 2026-12-15

- DSH 0.3.0-rc.2 compatibility: `engines.dsh` moved to `>=0.3.0-rc.2 <0.4.0`, peer dependencies updated to the 0.3.0-rc.2 line. No behavior change.

## 0.1.4 — 2026-10-26

**The colours actually apply now.**

- The host half is a no-op loader; the work is in the browser half, which
  injects the card style itself onto `[data-chat-flow-kind="assistant-step"]`.
  DSH 0.2.x no longer reads the `--dsh-card-*` CSS variables and assistant
  replies are not card containers, so v0.1.3's metadata-only fix had no visible
  effect.
- Light/dark resolution goes through the theme service
  (`getTheme().active.colorScheme`) instead of probing `body`'s background
  colour. A wallpaper makes `body` transparent, which made the probe return the
  wrong scheme.
- Persistence is `localStorage`, so the chosen preset survives a restart.

## 0.1.3 — 2026-10-26

- Fixed two DSH 0.2.x incompatibilities that blocked loading: a dangling
  `dsh.client.inject` edge to the removed `@deepseek-ai/dsh-client-runtime`, and
  `peerDependencies` that tripped the 0.2.x version gate. Metadata only — the
  colour still did not apply until 0.1.4.

## 0.1.0

- First release: five soft-pastel presets (米白 / 浅蓝 / 浅绿 / 浅紫 / 浅灰),
  auto-switching with the light/dark theme toggle.
