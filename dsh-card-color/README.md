# dsh-card-color

Assistant **reply-card color** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): choose a soft-pastel color preset for the AI reply cards, with auto-follow-theme (light uses the light pair, dark uses the dark pair).

## Features

- 5 soft-pastel presets: 米白 / 浅蓝 / 浅绿 / 浅紫 / 浅灰
- Auto-switch with the light/dark theme toggle
- Persists across restarts (localStorage)
- Sets CSS vars (`--dsh-card-bg-*` / `--dsh-card-border-*`) that reply cards consume

## Install

```bash
dsh plugin --profile web add dsh-card-color
```

Then open **Settings → General → Reply Card Color**.

## Screenshots



## Development

```bash
npm run check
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

v0.1.3 only fixed metadata; on DSH 0.2.x the colors still had no effect, because the core no longer reads the `--dsh-card-*` variables and assistant replies are not card containers. v0.1.4 injects the card style itself onto `[data-chat-flow-kind="assistant-step"]`, and resolves light/dark through the theme service (`getTheme().active.colorScheme`) instead of probing `body`'s background color, which a wallpaper makes transparent.
