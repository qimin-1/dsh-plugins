# dsh-event-sounds

Event notification sounds for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), synthesized with **WebAudio** (no audio assets): play a cue when a task completes, a question is asked, or an approval is requested.

## Features

- Task-done / question / approval cues
- Master switch + per-event toggle and tone picker (6 tones)
- No audio files — all synthesized in-browser
- Persists across restarts (localStorage)

## Install

```bash
dsh plugin --profile web add dsh-event-sounds
```

Then open **Settings → General → Event Sounds**.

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

v0.1.3 only fixed metadata; on DSH 0.2.x the sounds never fired, because the 0.1.x event names are gone. v0.1.4 listens to `api-session/status` through `ctx.remote.$on` — the Host emits that event and only the remote bridge delivers it, a plain `ctx.on` stays silent — and detects questions/approvals through the `data-question-key` / `data-approval-key` DOM anchors.
