# Changelog

## 0.1.6 — 2026-11-22

**The panel gets a star chart.** The list views worked and were legible, but the
front end was plain — three columns of cards. This round adds a new landing view,
「星图」, that draws the whole memory as a 3D constellation in the visual language
of the dependency sandbox's graph: a self-contained deep-space canvas with a
radial navy gradient, twinkling stars, glowing nodes with white-hot cores, and
edges with flowing particles. It is the default tab; the list views are unchanged
and one click away.

- **Every memory is a star, every entity a diamond.** The 192 memories cluster
  into three nebulae by store — cyan `memory`, amber `work`, violet `self` — and
  the 132 entity cards are hollow-diamond nodes coloured by type. A memory links
  to each entity it mentions by name (297 edges on the live corpus), so facts
  orbit the things they are about. Pinned standing instructions wear a gold ring;
  archived memories draw dim and hollow.
- **It is interactive.** Drag to rotate, wheel (or pinch) to zoom, click a node to
  open a detail drawer. The drawer reuses the list view's own `Entry` /
  `EntityCard` verbatim, so every CRUD action — pin, edit, merge, archive, delete
  — is available right there and inherits the contrast work already done on those
  components. Selecting a node pulses a white ring and lights up its connected
  edges; the search box dims everything that does not match.
- **The canvas is dark on both themes; the chrome adapts.** A planetarium window
  does not turn white when the room lights come on. The canvas keeps its cosmic
  identity regardless of host theme, while the header, tabs, legend, HUD and
  drawer are DOM and read the host's `--dsw-alias-*` tokens, so the panel still
  passes the same 4.5:1 bar on light and dark.

### A defect the browser pass caught: glass chrome under the contrast bar

The HUD / legend / drawer float on a translucent card over the *dark* canvas, so
the surface a label sits on is the card fill composites over near-black — not the
card alone. At 88% glass opacity that lands on `#dcdcdc` on the light theme, and
the secondary ink (`C.dim`, tuned for the `#fafafa` card) fell to **4.25:1** on
three elements (the HUD hint, the drawer's 关闭 button, the drawer's mention
note). Raising the glass to **95%** (`GLASS_MIX`) keeps the effective surface near
the card (`#f0f0f0` light / `#1f1f1f` dark) so the ink clears 5.0:1 / 11.4:1, while
5% translucency plus the blur still read as glass.

### Verification

- **202 tests** green on Windows and Linux — a new `test/graph.test.mjs` (23
  tests) covers the pure half exposed as `exports.__graph`: the mention rule and
  degree counts, a deterministic / finite / centred layout, the perspective
  projection the render loop and hit-test share, the helpers, and the cosmic
  palette as graphical objects (3:1 on the dark canvas, WCAG 1.4.11). A 24th test
  in the client suite composites the glass over the canvas base on both themes so
  the opacity cannot drift back under the bar.
- **Real browser:** the chart renders 192 memories + 132 entities + 297 edges;
  pause / wheel-zoom / drag-rotate each change the rendered pixels (verified by
  canvas fingerprint with auto-rotation paused); click opens the drawer; a pin →
  unpin round-trip persisted server-side and restored the original state; the
  search box dims non-matches. Contrast: **light 47 elements min 4.52:1, dark 47
  elements min 6.06:1, 0 failures each** (drawer open). The list views still
  render all 192 entries and 132 entities.

## 0.1.5 — 2026-11-21

**The panel is now readable on the dark theme, not just the light one.** The
contrast work in 0.1.2 measured the light theme only (44/44 ≥ 4.5:1) and left
dark explicitly untested. This round read the host's actual dark token values
(`ui-theme/src/styles/design-platform.css`, `body[data-ds-dark-theme]`) and
measured the panel against them. Three things failed on dark:

- **All 33 dimension and entity chip colours.** `DIM_COLOR`/`ENTITY_COLOR` are
  deep hex literals chosen for a white page; on the dark card they measure
  1.7–3.3:1 — chips you cannot read. They are now mixed toward the theme's
  `label-primary` (`DIM_MIX = 30`), the same adaptation the status colours use:
  deep on light, lifted on dark. 30% is tuned against the *worst* surface a chip
  sits on — `card2`, which archived rows use — including the chip's own 13%
  self-tint, which pulls the background toward the text and costs contrast.
- **The filled button's label.** `accentFill` mixes the link toward
  `label-primary`, so on dark it lifts to a pale blue; white on pale blue is
  2.0:1. `onAccent` now uses `label-primary-inverted` (white on light, a dark tone
  on dark) instead of the host's `label-on-color`, which stays white on both.
- **The danger label on archived rows.** At 82% the dark-theme red is 4.44:1 on
  `card2`; 70% lifts it to 5.1:1.

### Verification

- **178 tests** green on Windows and Linux — the client suite grew from 11 to 13
  with two dark-theme tests that resolve the panel's real colour expressions
  against the host's actual light *and* dark token tables and measure WCAG
  contrast on every surface (bg / card / card2), chip self-tint included.
- **Real browser, dark theme:** 1414 panel text elements measured (200 chips),
  minimum contrast **6.06:1**, **0 failures**. Light theme re-measured for
  regression: 1414 elements, minimum **4.52:1**, 0 failures.
- A measurement bug was caught and fixed along the way: the browser resolves
  `color-mix` to the modern `color(srgb …)` syntax, which a naive `rgba()` parser
  silently drops — it first reported the filled button as 1.51:1 when the button
  actually renders at 6.04:1. The parser now handles both syntaxes.

## 0.1.4 — 2026-11-21

**A code-level audit against the Android source, not just its design doc.** The
previous round compared the 692-line design note. This round read the actual
Java — `MemoryConsolidator.java`, `AiClient.consolidateMemories` (the full
prompt and parser), `MemoryDim.java`, `AssistantMemory.java`,
`MemoryExtractor.java`, `CompactionPrompt.java`, and the database/injection
layers — and diffed each behaviour against the plugin code. One real defect
surfaced that no amount of doc reading could show, because it lives in the gap
between two callers of the same method.

### The defect: a consolidator `merge` doubled the entry it merged

`store.merge(id, text)` **folds a fragment onto the end** of an entry
(`content = content + " " + text`). That is correct for the panel's "并入" button
and the `memory action=merge` tool, where a human or the agent supplies a small
addition — the panel even promises "会自动拼接，不替换原文", and tests guard it.

But the **consolidator's** prompt asks the model for something different: a merge
op must carry "the merged full text" / "complete replacement content"
(`lib/extract.js`). `service.js` routed that full text through the same
`store.merge()`, so the complete merged text — which already contains the old
sentences — was appended to an entry that already held them. Every merged memory
grew a second copy of itself.

Android's `merge` is `db.updateMemoryContent(id, content)` — a **replace**, identical
to its `update`. The plugin's consolidator now matches: a merge op replaces the
entry (keeping id, recall history and dimension, still refusing 纠正), while the
panel/tool fragment-folding path is untouched.

**Live proof it had happened:** on the real archive, entry 53 (`memory/环境`,
source `consolidator`) had grown to 2287 characters carrying **six
verbatim-repeated sentences** — "Windows desktop DESKTOP-CHN4QI1 is reachable…"
twice, the WorkBuddy directory sentence twice, the seal-site handover sentence
twice. A scan found **5 of 192 entries affected, 14 repeated sentences in total**.
The earlier "0 exact duplicates" check counted duplicate *entries*, not repetition
*within* an entry, so it had missed this.

### Fixed

- `lib/service.js`: the consolidator's `merge` branch (and the matching `applyOps`
  path) now call `store.update(id, fullText)` — replace, not fold. Two regression
  tests added: a merge replaces with the full text and keeps id/dimension; a merge
  on a 纠正 entry is refused like an update.
- **Existing data repaired**: the 5 bloated entries were collapsed by removing only
  sentences that appear verbatim more than once within an entry (first occurrence
  and order kept; no unique sentence dropped). A backup was written first
  (`memories.json.bak-merge-repair`). Result: entry 53 2287→1693, entry 86
  1107→681, **0 entries still carrying repeats**, archive still 192 entries.

### Confirmed aligned by reading the code (no change needed)

- **Subject fallback when the model omits `store`**: Android's `looksFirstPerson`
  (I/me/my → self) is the plugin's `inferStore`, which also recognises Chinese
  「我」 and deliberately never infers `work`.
- **Correction dates**: Android asks the model to date each correction in the
  text; the plugin derives the date from `createdAt` at render time
  (`prompt.js renderLine` → `[纠正 YYYY-MM-DD]`), which the model cannot forget or
  misdate. Same outcome, sturdier means.
- **Entity attributes**: Android overwrites a card's attributes by name; the plugin
  unions the keys (`{...old, ...new}`), matching its own prompt ("merged into the
  existing card") and keeping attributes a later mention did not restate. A
  deliberate superset, not a divergence to fix.
- **JSON extraction**: the plugin's string-aware brace matching is stricter than
  Android's first-`{`/last-`}`, which breaks on content containing braces.
- **Dimension normalisation**: `画像→性格`, `工作→工作方式`, `经验/其他→笔记` match;
  Android's `学习→身份` line is dead code (`学习` is already a valid dimension) and
  is correctly absent.

### Verification

- **176 tests** green on Windows (Node 24.19) and Linux (Node 24) — 174 + 2 new.
- Deployed to the laptop (md5 identical both ends), service restarted,
  `routes.log` reports `11/11 route(s) live`; the restart loads the repaired
  archive fresh from disk.

## 0.1.3 — 2026-11-21

**The consolidator had never run.** Not "ran badly" — never. On the machine it
was developed against, `memory/memories.json` held zero entries and
`memory/last-run.json` said `"skipped": "session is no longer live"` on every
attempt, while the panel, the `memory` tool and the prompt block all looked
healthy. Everything in 0.1.0–0.1.2 was correct except the part that was supposed
to fill it.

This release fixes that, finishes the architecture it was supposed to be, and
records the four defects that only a real run on real data could expose.

### The root cause

The consolidator read transcripts through **a live agent**
(`agent.session.deriveMessages()`). That works while a session is open, and a
background pass almost never runs while a session is open — it fires after the
turn stops, often after the tab closed or the process restarted. So the lookup
returned undefined every time and the run was skipped, silently, with a reason
nobody read.

The host already writes every session to disk. Reading the file instead of
asking a process buys three things the live path could not: history from before
the plugin existed, sessions whose agent was disposed hours ago, and a stable
unit of progress.

### Changed

- **The transcript now comes from `<sessions>/<workspace>/<session>/session.v*.jsonl.zstd`**
  (`lib/sessions.js`, `lib/sessionio.js`). Progress is a seq high-water mark that
  moves only after the writes land.
- **Multi-frame zstd, decoded properly.** A session log is not one zstd frame —
  the host appends a frame per write. Measured on this machine, one 144,584-byte
  log holds **461,651 characters across 15 frames**, and all three obvious
  implementations lose almost all of it *without raising*:
  `zstdDecompressSync(whole)` returns 225 characters, a decompress stream fed
  the whole buffer also returns 225, and a shortest-decodable-prefix search
  returns 0 because Node emits partial output for a truncated frame instead of
  throwing. What works: slice between consecutive 4-byte frame magics and decode
  each slice whole — verified 15/15 frames, matching `zstdcat` exactly. A slice
  that fails is **counted**, and `complete: false` makes the run a retry rather
  than a truncated success.
- **Both event generations are read.** Current logs splice the human into
  `agent/inbox/spliced → data.inserted[]`; older ones write `user/message`.
  Assistant prose is `assistant/message` or accumulated `assistant/chunk`
  `text-delta`. Reading one generation silently loses half of a machine's
  history.
- **Harness plumbing is dropped by provenance, not by pattern**
  (`message.source.kind !== 'user'`). Measured on a real session it was 53,430
  of 53,503 characters — 99.9%.
- **A third store: `work`** with dimensions 序 / 事 / 判. Two stores left the
  agent's working life homeless: what it tried, how it turned out, and which
  decision changed a rule. None of those are facts about the user and none are
  private feelings. `work` gets its own budget (200000) and its own block.
  Existing archives migrate by inference — a bare `dim` outside the work ladder
  is not coerced into it, so nothing is misfiled.
- **Pinned entries are lifted into a `【Standing instructions】` block** ahead of
  every fact, with their own budget (20000). They are instructions, not facts,
  and must not be the part a cap cuts. They appear once — not also in their
  store.
- **Entity cards** (`entities.json`): 人物 / 地点 / 项目 / 任务 / 技术 / 结论 /
  失败经验, upserted by name so a second mention completes a card instead of
  creating a second one. 失败经验 earns its own type because "we tried this and
  it did not work, here is why" fits neither a fact about the user nor a note
  about the assistant, and it is the most valuable thing a working agent can
  remember.
- **A serial queue, a sweep every two minutes, and a real retry.** Failures are
  counted per session with their reason in `failures.json`; the mark does not
  advance, so the span is retried. The sweep is what catches restarts, sleep,
  and history from before the plugin existed.
- **The panel shows all of it**: three store columns, an entities tab grouped by
  type, a failure badge with each session's reason, a "N sessions not yet
  consolidated" line, and a 补扫历史 button that runs the same sweep the timer
  does.

### Fixed — four defects only a real run exposed

Each of these survived 150 unit tests, because each is in the seam between the
plugin and the host.

1. **`chunk.reason` is an object, not a string.** `StreamChunk.finish.reason` is
   `{ kind: 'stop' }`. The code compared it to `'stop'`, which is always true, so
   **every successful call was discarded** and returned null: 64 real sessions
   failed with "no answer from the model" while the model had answered every
   one. Now reads `kind`, and `kind === 'tool-calls'` is a legitimate empty
   answer rather than an error.
2. **`ctx.get('agentDefaultModel')` returned undefined** because the name was
   never in `inject`. Every background run then had no route: 62 sessions
   recorded "no route". The exact same mistake as the 0.1.0 `connection` bug, one
   layer down.
3. **A `max-tokens` stop was treated as a dead provider.** Discovery struck the
   one provider that worked after its answer was cut short, so the remaining
   sessions all went back to "no route". A provider that answers and is
   truncated is not a provider that fails.
4. **The output cap was 4096.** A reasoning model spends most of that thinking
   before it writes a character of JSON, so the answer was `max-tokens` with zero
   text — indistinguishable from a broken route. Now 32000 (Android's build uses
   110000 for the same reason).

A fifth, found by a test rather than by production: **a log whose every user
message is plumbing never advanced its mark**, so every sweep re-decompressed it
forever. The mark now moves past noise.

### Verified

On a real machine with 68 session logs:

- reader: 68 logs, 0 unreadable, 0 undecodable frames, 902 turns (403 human),
  361,161 characters, 50 sessions containing assistant prose, 0 plumbing leaks
- one 23.8 MiB / 55,470-frame log decodes in **1.27 s**; all 57 local logs in 2.2 s
- **automatic consolidation produced real memories.** The first pass covered 20 of
  68 sessions while the rest queued; the 补扫历史 button then drained the queue and
  the run finished on **68 of 68 sessions, 0 failing**:

  | | first pass | after backfill |
  |---|---|---|
  | entries | 102 | **192** |
  | `memory` (关于用户) | 40 | **63** |
  | `work` (序 / 事 / 判) | 52 | **107** — 事 59, 判 29, 序 19 |
  | `self` (关于它自己) | 10 | **22** |
  | entity cards | 59 | **132** — 技术 37, 项目 34, 失败经验 28, 地点 16, 任务 11, 人物 3, 结论 3 |

  66,126 characters of memory, 344 per entry on average. Zero exact-prefix
  duplicates. Five high-token-overlap pairs, and all five are four *different*
  phone E2E sessions (`req-a`, `public-test`, `bind-a2`, `bind-a`) that happen to
  share a shape — the "similar words, far apart in time, get their own entry" rule
  doing what it was written for. All 22 `self` entries are first person.
- the content is genuinely consolidated rather than summarised — one `ali245` card
  carries the frp port, the nft `default ACCEPT` risk and the pending security
  updates in one place, which is the thing a working agent most needs to not
  rediscover. A `失败经验` card records that `/root/.hermes/config.yaml` pointed at
  `https://api.example.com` without `/v1`, which is why a role produced no reply at all.
- panel verified in a real browser on that machine: three store columns, the
  entity tab grouped by type with expandable attributes, the failure badge with
  its reason, the pending-session line — ending at **记忆 · 192 / 实体卡 · 132**
  and "上次整理成功 · 跳过原因：nothing new"
- 174 tests, 168 after the read-side work, 150 before this release

### The read side, which the write path had outrun

Writing memories nobody can consult is only half a memory system. Three gaps,
found by auditing the read path against the 192 entries and 132 cards the real
run produced:

1. **`noteRecall` had no caller outside the tests.** The ranking formula weights
   recall frequency, and nothing in production ever incremented it, so that term
   was constant zero for every entry forever. A `memory` `list`/`search` is the
   only genuine recall this plugin can observe — the agent went and asked — so
   that is where it is now recorded. Injection still only counts as an exposure,
   which deliberately does not score: counting "was shown" as "was used" makes the
   injected set vote for itself.
2. **Entity cards had no read path at all.** 132 cards were written, browsable in
   the panel, and unreachable from the agent. New `memory` action `entities`, with
   `q` matching attribute *values* as well as names (you remember something about
   a machine, not its exact name) and `type` filtering. The tool description says
   plainly that cards are not injected, so lookup is the only way to see them, and
   that reading them first beats claiming ignorance about a machine, project or
   past mistake.
3. **The tool's `store` enum offered two of three stores**, and `add` defaulted
   every store to the `memory` ladder's 笔记. `work` was therefore write-only from
   the consolidator; an agent could not add or list a work record. The enum now
   lists all three, and each store has its own default dimension, because a
   default of 笔记 in the work ladder would have been silently normalised to 事 and
   changed the caller's meaning.

### Comparing against the reference implementation, line by line

The port came from a mature build, so the whole design document was re-read
against the code rather than trusting a first pass. Five more differences turned
up, four of them things this plugin had simply missed:

1. **No consolidator sampling controls.** The reference pins temperature 0.1 and a
   mid thinking level for this exact job — extraction against a fixed schema,
   where variety is noise. Both were left unset, so the route's defaults applied
   and a reasoning model could spend its whole output budget on thinking. Now
   `temperature: 0.1`, with `reasoningEffort` passed through when configured and
   **omitted entirely when empty** (`0` stays a real temperature; `''` must not
   become one).
2. **`重要` was weighted at 0.5.** 纠正 and 安全 had 0.8, because losing them costs
   the most — but so does losing a renewal date or a person's name. A dimension
   literally named 重要 ranking below a passing remark is the bug. Now 0.8.
3. **Only a character cap, no turn cap.** `maxSpanChars` bounds a request by size;
   the reference also caps a run at 300 messages. The two disagree on shape: sixty
   short exchanges fit in 120k characters and still ask one answer to cover sixty
   separate events. Added `maxTurnsPerRun: 300`.
4. **One timestamp doing two jobs.** The ranking uses `lastRecalledAt ||
   createdAt`, so an entry injected every single turn but never looked up decayed
   as if it had been forgotten at birth. `noteExposure` now records
   `lastExposedAt` as well, and the panel shows both ("随行于 / 写于"). Exposure
   still does not score — that split is the whole point of the counters.

The fifth was a real defect with nothing to do with the comparison:

5. **A partial read wrote the whole-file stamp.** `progress.json` records
   `{bytes, mtimeMs}` and `#alreadyAhead` skips a session whose stamp matches and
   whose mark is non-zero. The consolidator wrote that stamp after *any* successful
   run — including one truncated by `maxSpanChars` — so the untried turns were
   retired: the sweep saw "same file, mark set, nothing to do" and skipped them.
   They only came back if the log grew again, which for an abandoned session is
   never. The comment said "the rest is read next time"; it now is. A new test
   drives exactly that loop (partial run → sweep → drain → done).

And one found by measurement rather than review:

6. **The exposure counter rewrote the entire archive on every request.** The
   prompt section's `text()` is called once per turn, and `noteExposure` ended in
   `#save()` — 133 KB of synchronous disk I/O per turn at 192 entries, to bump a
   number that does not affect ordering. The write is now deferred (10 s timer,
   flushed by any real mutation, by `dispose`, and by session end). Verified on the
   live archive: two renders move the in-memory counts to 192/192 and leave the
   disk untouched; one real turn through the panel wrote `exposures: 1` on all 192
   with `lastExposedAt` set.

## 0.1.2 — 2026-11-21

The panel. 0.1.1 made the memory work; it was still invisible, because a memory
system you cannot look at is indistinguishable from one that forgot. This release
adds the interface, and records the four defects that only a rendered page could
reveal.

### Added

- **A memory panel, reachable from the sidebar** (`lib/client.js`, no build step,
  no CSS framework). Two stores side by side rather than one merged list — the
  distinction between "what it knows about me" and "what it wrote about itself"
  is the design, and merging them would hide it. Each entry carries its
  dimension, ordering score, recall and exposure counts, and age; the budget rows
  report the cap honestly rather than as a progress bar. Add, edit, merge, pin,
  archive, restore and delete all go through the same `MemoryStore` methods the
  `memory` tool uses, so the two write paths cannot drift. `纠正` entries say
  "不可改写" instead of offering an edit the server would refuse.
- **Five write routes** beside the two reads: `create`, `update`, `merge`,
  `remove`, `consolidate`. Seven in total. Registration is per-connection and
  idempotent, because `patchReload: "live"` applies the bundle twice: the first
  call on a connection owns the table and a later call is a no-op that reports
  reuse, instead of colliding on `connection: exact Fetch route … is already
  registered` and dying partway through.
- **`memory/routes.log`** — one line per boot saying how many routes went live.
  `logger.info` produced nothing in the service log on this machine, which made a
  half-registered table look like a routing bug for three deploys. Capped at
  64 KiB, trimmed on a line boundary.
- **`test/client.test.mjs`** — 11 contract tests over the registration shape, the
  manifest, and the palette's contrast.

### Fixed

All four were invisible to the test suite and to the source: each one needed the
page to be rendered and measured.

- **The panel registered a page but no sidebar row.** `main` alone gives a page
  nothing links to. The row is a separate `sidebar.panellist` registration and
  the host only renders it when it is produced *inside* the `main` injection;
  registered at the top level it is accepted by `register()` and never drawn — a
  silent no-op. Diagnosed with `window.__dshMemory` (`applies: 1`, `hasSlots:
  true`) plus a DOM read of a sibling panel that does appear. The pair is now
  registered nested, and `apply()` returns the disposer so unloading releases
  both seats.
- **The theme asked for variables the host does not publish.** The panel read
  `--dsh-bg`, `--dsh-text` and friends with dark fallbacks. The host publishes
  `--dsw-alias-*`; unknown properties resolve to nothing, so the dark defaults
  won and the panel drew `#e6edf7` text on the product's white page. Every token
  now names a real host property, and every fallback assumes the light theme the
  product ships.
- **`C.accent + '18'` became invalid the moment a token replaced a literal.**
  Hex-alpha concatenation only works on hex. Tints and borders now use
  `color-mix(in srgb, …)`, which takes a token and an alpha as two typed
  arguments and keeps working either way. This one would have shipped as
  transparent backgrounds on every chip.
- **The palette measured 1.9–2.8:1.** The dimension colours were pastels chosen
  against an imagined dark panel; as 11px text on white they were unreadable
  (`偏好` 1.92:1, `只追加` 2.15:1, `笔记` 2.56:1, `纠正` 2.77:1). Replaced with
  deeper tones of the same hues, 5.48–7.58:1. The host's own status colours also
  fail as small text (`#dd8629` 2.79:1, `#4176e6` 4.23:1, `#ec1313` 4.4965:1),
  so text-weight tokens mix them toward the theme foreground — which darkens on a
  light theme and lightens on a dark one, instead of hard-coding a second guess.
  A disabled button was drawn in the border colour at 1.25:1, which reads as
  broken rather than deliberate; it is now dimmed one step.

Verified in a real browser, not by eye: **44 of 44** text elements inside the
panel measure ≥ 4.5:1 against their composited background, minimum **4.56:1**,
recomputed after every change. `test/client.test.mjs` resolves `color-mix` the
way the browser does and fails the build if the ratio drops.

### Changed

- `package.json` 0.1.1 → 0.1.2; `dsh.client` (`platform: web`, `immediately`,
  injects `ui-slots` + `ui-layout`), `"./client"` export, `category: "ui"`.
- `window.__dshMemory { applies, hasSlots, hasLayout, at }` replaces the ad-hoc
  `__dshMemoryApply` counter. It is a published trace, not a debug leftover:
  `applies === 0` means the bundle never ran, `applies > 0` with `hasSlots:
  false` means it ran without its seat, and those two look identical from
  outside when the panel is missing.

## 0.1.1 — 2026-11-21

Three defects found by running the plugin against a real session instead of
against the test suite. All three were silent: the plugin reported success while
doing less than it claimed.

### Fixed

- **The consolidator read harness boilerplate as conversation.** Every turn the
  harness appends user-role messages that are not the user — workspace
  instructions, the skill catalog, a time sample, other plugins' context. On a
  real session those were 53,430 of 53,503 transcript characters (99.9%), against
  two characters of human speech. Two consequences: the model was asked to mine
  memories out of harness documentation, and `maxSpanChars` truncation discarded
  the real conversation to make room for text that repeats verbatim next turn.
  `transcriptFrom` now filters on `message.source.kind`, keeping only `'user'`
  for the user role. A message with no declared source is kept, so hand-built
  transcripts behave as before. Measured after the fix on that same session:
  53,503 → 9 characters.

- **`/api/memory/*` answered 404 for every path.** `registerMemoryRoutes` reads
  `ctx.get('connection')`, which is undefined during `apply()` unless the plugin
  declares it — and `inject` listed only `tools` and `systemPrompt`. The guard
  `if (!connection) return` then skipped all three routes without a log line.
  Fixed by declaring `connection` and by warning loudly if it is ever missing
  again. Verified against a live server: status/entries 200, and a working
  sibling plugin's routes as the control.

- **A hand edit was silently overwritten.** The store served its in-memory copy
  forever, so a file edited under a running process came back reverted on the
  next write — while the README promised a hand edit is repaired rather than
  punished. The store now re-reads when the file's mtime moves (one `statSync`
  per read) and reloads before every write.

### Added

- **`last-run.json`** next to the archive: every consolidation run writes what it
  decided — `ok`, `hadAnswer`, applied counts, prompt size, and the first 500
  characters of the answer. Previously a run that correctly found nothing to keep
  left exactly the same trace as a run that never fired (a moved cursor and no
  entries), which made the plugin unfalsifiable from the outside. Best effort by
  design: a failure to write the report never fails the run.
- **`test/e2e_live.mjs`** — consolidation against a real model, configured from
  the environment and skipped with a reason when it is not. Refuses non-http(s)
  and loopback/private endpoints, since it may carry a real key.
- **`test/replay_span.mjs`** — replays a decompressed session log through the
  plugin's own transcript builder, splitting harness injections from human text.
  This is the tool that found the first defect.
- **`test/wiring.test.mjs`** — 8 contract tests for `inject`, route registration,
  the "missing connection warns" path, and `resolveTarget` precedence.

### Verified

- 123 tests, green on Windows (Node 24.19) and Linux (Node 24).
- Live probe 9/9 on both platforms.
- **Assembled prompt in a real session**: the memory block appears in a real
  session's system prompt at the documented position, both stores rendered, both
  vocabularies listed.
- **Consolidation end-to-end against a live model** (`xg-deepseek-v4.1-flash`):
  7/7 — two memories written from a five-message conversation, the narration
  line dropped, no harness plumbing in any memory, cursor advanced.
- **Routes reachable through the real auth flow**: launch token → session cookie
  → 200 on both read paths.

## 0.1.0 — 2026-11-21

First cut. Two stores, full injection, a consolidator with no delete branch.

### Added

- **Two long-term stores**, injected whole into every request as prompt
  section `memory.longterm` at order 60: `memory` (13 dimensions about the
  user) and `self` (10 dimensions the agent writes about itself in the first
  person).
- **Dimension ladders with normalisation** (`lib/dims.js`). Labels outside the
  ladder fold into `笔记` / `身份` rather than growing the vocabulary. The
  subject of the sentence decides the store when the caller omits it: first
  person (`I` / `me` / `my`, `我` but not `我们`) is the agent's own note;
  everything else belongs to the user.
- **`lib/store.js`**, the archive. Atomic writes, field-by-field repair of a
  half-written file, empty store on a corrupt one. Three write operations, and
  `remove` reachable only through the tools layer.
- **Corrections are append-only.** `update` and `merge` both refuse the `纠正`
  dimension and say why. Default importance is 0.8 for `纠正` and `安全`, 0.5
  for everything else.
- **Ordering with separate counters.** `recalls` (the agent looked it up) drives
  the score; `exposures` (it rode along in a prompt) is recorded and changes
  nothing. Conflating them would make the injected set a self-voting loop.
  Score = `importance × 0.5 + recency × 0.3 + frequency × 0.2`, recency on a
  30-day half-life, frequency saturating at `log10(recalls+1)/2`.
- **`lib/extract.js`**, the consolidator's prompt and parser. String-aware brace
  matching so content with `{}` inside it parses. `delete` and every other
  invented op are rejected with a reason, not coerced. An unparseable answer
  reports `hadAnswer: false` so the span is retried; an empty op list is a
  complete answer.
- **`lib/service.js`**, the scheduler. Debounced by `idleMs` (30 s), one
  consolidation per session at a time, per-session seq cursor persisted and
  advanced only after the writes land. Oversized spans are truncated for the
  request while the cursor only advances past what was actually sent.
- **`memory` tool** with `add` / `list` / `search` / `update` / `merge` / `pin` /
  `remove` / `stats`.
- **Read-only routes**: `/api/memory/entries`, `/api/memory/status`, and
  `POST /api/memory/consolidate` for a manual trigger.
- **`test/live_probe.mjs`** — assembles a real prompt through the plugin and
  asserts the block's contents, the tool's registration and the absence of a
  delete path.

### Notes

- The prompt section is registered through `ctx.systemPrompt.section()`, the
  tool through `ctx.tools.register()`, the background work through
  `ctx.on('agent/turn-stopping')`. Everything is effect-scoped: unloading the
  plugin removes all of it and leaves the data files alone.
- The consolidator finds a live agent with `agents.get(id)` first and falls back
  to `agents.list()`. Upstream removed `agents.roots()` before rc.5, and an
  installed memory plugin on this machine was failing on exactly that call —
  this plugin does not depend on it.
- `inject` lists only `tools` and `systemPrompt`; `llm` is resolved lazily.
  Without a model the stores still inject and the tool still works, and the
  background pass reports "no model available" instead of taking the archive
  offline.

### Verified

- 107 tests, green on Windows (Node 24.19) and Linux (Node 24).
- Live probe 8/8 on both platforms.
- Plugin row loads in DSH 0.2.2-rc.5; `~/.dsh/memory/` is created on boot.
- Not verifiable from a shell: the assembled prompt inside a real browser
  session, and consolidation end-to-end against a live model. Both routes are
  session-cookie authed and consolidation needs a real turn to fire.
