# dsh-wallpaper-plus

[简体中文](README.zh.md)

Fullscreen wallpaper for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): import an **image or short video** as the app background, with auto dark-mode on video import and a video-audio toggle.

## Features

- 🖼️ Image wallpaper (PNG/JPG/WebP/GIF up to 8MB)
- 🎬 Video wallpaper (up to 100MB — supports 2K / 5–10s clips)
- 🌙 Auto-switches to dark mode when you import a video (bright clip reads best under the dim)
- 🔊 Optional video audio (toggle in the settings row)
- 💾 Persists across restarts (localStorage)

## Install

```bash
dsh plugin --profile web add dsh-wallpaper-plus
```

Then open **Settings → General → Wallpaper** to import.

## Screenshots


## Development

```bash
npm install
npm run check      # node --check lib/index.js lib/client.js
npm publish --registry https://registry.npmjs.org
```

## License

MIT

## Publish

```bash
npm version patch
npm publish --registry=https://registry.npmjs.org/
```

## Compatibility

Originally written for DSH 0.1.x. v0.1.3 fixes two 0.2.x incompatibilities (metadata only; the behavioural fixes land in v0.1.4, see the note at the end): a dangling `dsh.client.inject` edge to the removed `@deepseek-ai/dsh-client-runtime`, and `peerDependencies` that trip the 0.2.x version gate. See `README.zh.md` for details.

## Compatibility (v0.1.4, 2026-10-26)

v0.1.3 only fixed metadata; on DSH 0.2.x the wallpaper still never appeared, because every level of the shell paints an opaque background and hid the `z-index:-1` layer. v0.1.4 makes those surfaces see-through (`body > div:has([class*="frame"])` and `[class*="frame"] [class*="root"]` included), lays a translucent veil over the image so text stays legible, keeps cards and the composer translucent with a backdrop blur, and mirrors the active theme onto `<html data-dsh-wallpaper-dark>` so the veil flips between white and black.

## Compatibility (v0.1.5, 2026-12-15)

v0.1.5 adds DSH 0.3.0-rc.2 support: `engines.dsh` is now `>=0.3.0-rc.2 <0.4.0` and peer dependencies move to the 0.3.0-rc.2 line (`react` ^19.3.1, `@deepseek-ai/cordis` ~4.2.0, `@deepseek-ai/dsh-client-locale` 0.3.0-rc.2). No behavior change.
