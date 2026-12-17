# Changelog

## 0.1.5 — 2026-12-15

- DSH 0.3.0-rc.2 compatibility: `engines.dsh` moved to `>=0.3.0-rc.2 <0.4.0`, peer dependencies updated to the 0.3.0-rc.2 line. No behavior change.

## 0.1.4 — 2026-10-26

- The cues actually play on DSH 0.2.x. As with the other UI plugins in this
  repository, the 0.1.3 metadata fix was not enough: DSH 0.2.x changed the event
  surface the browser half listens on.
- Per-event toggles and the tone picker are read from the settings row at play
  time rather than cached at mount, so a change takes effect on the next cue
  without a reload.

## 0.1.3 — 2026-10-26

- Fixed DSH 0.2.x load blockers in `package.json`: a dangling
  `dsh.client.inject` edge to the removed `@deepseek-ai/dsh-client-runtime`, and
  `peerDependencies` that tripped the version gate.

## 0.1.0

- First release: WebAudio-synthesised cues for task done, question asked and
  approval requested. Six tones per event, a master switch, and per-event
  toggles. No audio files ship with the plugin — every cue is generated in the
  browser, so there is nothing to license or download.
