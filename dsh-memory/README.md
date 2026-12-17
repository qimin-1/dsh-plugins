# dsh-memory

[简体中文](README.zh.md)

Long-term memory for DeepSeek Harness, in the shape a companion assistant needs
rather than the shape a search index needs.

Three stores ride in **every** request as a prompt section — what is known about
you, what the agent did and decided, and what it wrote down about itself. Pinned
entries are lifted into a `【Standing instructions】` block ahead of all of them.
A background pass reads finished session logs **from disk** and turns them into
`add` / `update` / `merge` operations. There is no delete.

```
┌───────────────────────────────────────────────────────────┐
│ 【Standing instructions】 pinned rules, read first          │
├───────────────────────────────────────────────────────────┤
│ memory  — facts about you                                 │
│   称呼 身份 性格 沟通 偏好 学习 工作方式 目标 环境             │
│   纠正 安全 重要 笔记                                       │
├───────────────────────────────────────────────────────────┤
│ work    — the record of the work                          │
│   序 conventions and rules · 事 what happened · 判 decisions│
├───────────────────────────────────────────────────────────┤
│ self    — the agent's own notes, first person              │
│   身份 成长 关系 世界观 好奇 创意 价值 情感 预测 存在          │
├───────────────────────────────────────────────────────────┤
│ entity cards — 人物 地点 项目 任务 技术 结论 失败经验         │
└───────────────────────────────────────────────────────────┘
              ↑ injected whole, every turn
              ↓ written by a background pass + the memory tool
```

Two stores were not enough. "We already tried that and it failed" is neither a
fact about you nor a private feeling, and a build that ran this way for months
kept it in four of its own books (序 / 事 / 判 / 自述) for exactly that reason.

## Why not retrieval

A memory the agent has to search for is a memory it may fail to search for. The
whole point of a companion is that it already knows, so every store goes in
whole and the token budget is a **safety cap, not a target**. A few hundred
entries cost a few thousand tokens; the cap only matters for someone who has
been talking to it for years.

Retrieval exists in this plugin in exactly one place: `action=search` on the
tool, for when the agent wants to check something specific without reading the
block it already has.

## The two counters are not the same thing

```
exposures  the entry rode along in a prompt because everything does   → measurement
recalls    the agent actually looked this entry up                    → counts toward ordering
```

This distinction is the difference between a memory that ages well and one that
rots. If being shown counted as being used, every entry would gain score every
turn, the early winners would stay winners, and anything that ever fell out of
the budget could never climb back — a self-voting loop that quietly freezes
older knowledge out. Exposure is recorded so you can inspect it, and it changes
nothing.

Ordering is `importance × 0.5 + recency × 0.3 + frequency × 0.2`, recency on a
monthly half-life and frequency saturating, so no entry becomes permanently
unbeatable. Pinned entries come first regardless.

## Corrections are append-only

`纠正` is the one dimension the consolidator may not rewrite. When you say the
agent got something wrong, the lesson goes in as a **new** entry with its date,
and the older one keeps saying what it said. A correction that silently mutates
is worse than no correction: the agent would keep the lesson and lose when and
why it learned it. `update` and `merge` both refuse this dimension and say so.

## Nothing deletes itself

The consolidator's entire output vocabulary is `add`, `update`, `merge`.
`delete` is parsed and **dropped** — not coerced into something else, not
silently ignored. The only path to removal is `memory action=remove`, and it
**moves the entry to the recycle bin** with its flags and counters intact; only
a person clicking 彻底删除 in the panel's bin erases anything.

This is not a limitation to be lifted later. A language model reading a
transcript is confidently wrong often enough that "it decided this was
obsolete" is not an acceptable basis for losing a fact.

## What reaches the consolidator

Only the conversation. The harness appends several user-role messages every turn
that are *not* the user — workspace instructions, the skill catalog, a time
sample, other plugins' context — and on a measured live session those were 99.9%
of the transcript by character count. They are filtered out by the provenance the
harness records on each message (`source.kind`), so the model reads what was said
rather than the scaffolding around it.

## Where the transcript comes from

Directly from the session log on disk:
`<sessions>/<workspace>/<session>/session.v*.jsonl.zstd`.

This is the one architectural decision in the plugin that was made twice. The
first version read a transcript through a **live agent**
(`agent.session.deriveMessages()`), which works only while a session is open —
and a background pass almost never runs while one is open. On a real machine the
result was `"skipped": "session is no longer live"` on every recorded run, an
empty archive, and a panel that looked perfectly healthy. Reading the file also
makes history from before the plugin existed eligible.

Two traps in the format are worth stating, because both fail *silently*:

- **It is not one zstd frame.** The host appends a frame per write, so a busy
  session is dozens of concatenated frames. Measured here: one 144,584-byte log
  holds 461,651 characters across 15 frames. `zstdDecompressSync(wholeBuffer)`
  returns the first frame and stops — 225 characters, no error. A decompress
  *stream* fed the whole buffer also returns 225. A shortest-decodable-prefix
  search returns 0, because Node emits partial output for a truncated frame
  instead of throwing, so "it decoded" carries no information. What works is to
  slice between consecutive 4-byte frame magics and decode each slice whole; a
  slice that fails is counted, and an incomplete read is retried rather than
  recorded as done.
- **There are two event generations.** Current logs splice the human into
  `agent/inbox/spliced → data.inserted[]`; older ones write a finished
  `user/message`. Assistant prose is either `assistant/message` or accumulated
  `assistant/chunk` `text-delta`. Reading one generation loses half a machine's
  history.

## How a conversation becomes a memory

```
turn stops, or a sweep finds work
  → noteActivity(sessionId), debounced by idleMs (default 30 s)
  → locate the session log on disk, decompress every frame
  → take the turns after this session's seq mark
  → read the span (harness injections already dropped)
  → send the whole existing archive + the span to the model
  → parse add / update / merge, plus entity cards
  → apply
  → only then advance the mark
  → write last-run.json saying what was decided
```

Five properties worth knowing, because each one fails silently if broken:

- **A finished span is read once.** Progress is a seq high-water mark beside the
  memories, and it advances only after the writes land. A crash costs a retry,
  not a hole.
- **A failure changes nothing but a counter.** Refusal, malformed answer,
  network error — the mark stays, the memory stays, and `failures.json` records
  the count and the reason, so "never got to it" is distinguishable from "tried
  and failed".
- **Nothing runs inside a turn.** Consolidation is scheduled after the turn
  stops: reading a transcript while it is still being appended would summarise
  half a thought, and competing with the turn for the model is what users notice
  as "it got slow".
- **"Nothing worth keeping" is a normal answer.** An empty op list is a complete
  answer and does advance the mark; an *unparseable* answer does not, so that
  span gets retried rather than quietly skipped.
- **Every run leaves a report.** `last-run.json` records what the run decided —
  including the runs that added nothing, and the ones that were skipped and why.
  A memory system that cannot tell you why it forgot is not one you can trust.

The sweep runs every two minutes and on boot. It is what catches a restart, a
machine that slept through its timer, and every conversation written before the
plugin was installed. The panel's 补扫历史 button runs the same sweep on demand.

The consolidator's model is resolved in this order: the provider/model chosen in
the panel (written to `settings.json` beside the archive; the next run uses it,
no restart), then an explicitly configured provider/model, then the route the last
real turn used, then the user's own default model. The first two are deliberate
choices; the rest are fallbacks. An auxiliary call is not a place to invent a
provider.

## Install

The plugin ships as a bundle patch. Enabling it is one row in
`~/.dsh/profiles/web/package.json`:

```json
{
  "dependencies": { "dsh-memory": "link:/path/to/dsh-memory" },
  "dsh": { "profile": { "bundles": [/* … */, "dsh-memory"] } }
}
```

and a `cordis.patch.yml` naming the package so its `engines` can be validated:

```yaml
- insert:
    - id: memory
      name: dsh-memory
      config:
        memoryBudget: 350000      # about the user
        workBudget: 200000        # 序 / 事 / 判
        selfBudget: 100000        # about itself
        standingBudget: 20000     # pinned rules, ahead of every fact
        idleMs: 30000             # wait after a turn before reading it
        sweepMs: 120000           # background sweep period
        maxTokens: 32000          # output cap for one consolidation
        maxTurnsPerRun: 300       # turns one run may send, by count
        temperature: 0.1          # extraction, not conversation
        reasoningEffort: ''       # '' = leave the route's own default
```

Restart the web app. With no `provider`/`model` set, the consolidator tries the
route the last real turn used, then your configured default model, and only then
asks the LLM registry. The panel header's 整理模型 button edits the same choice
without touching this file: it lists the host's registered providers and models
and saves to `settings.json`, which wins over the config above.

`sweepMs` and `maxTokens` are worth one sentence each, because the defaults were
taught by a real machine: the **sweep** catches restarts, sleep, and every
conversation written before the plugin existed; and at **`maxTokens` 4096 a
reasoning model spends the whole budget thinking and writes nothing** — which
surfaces as "no answer from the model" and looks exactly like a broken route. It
was not; the cap was too small. Android's build settled on 110000 for the same
reason.

`maxTurnsPerRun` and `temperature` come from the same reference build. The turn
cap bounds a run by *count* where `maxSpanChars` bounds it by size, and the two
disagree on shape: sixty short exchanges fit comfortably in 120k characters but
ask one answer to cover sixty separate events. `temperature: 0.1` because this is
extraction against a fixed schema, where variety is noise — and a route default
that samples freely is how a JSON answer comes back with prose around it.

## The `memory` tool

| action | what it does |
|---|---|
| `add` | record a durable fact; refuses an exact duplicate (returns the existing entry) and refuses when the store is full, handing back low-score entries to relieve first |
| `list` | entries, highest score first, with counts, per-store usage and budgets — **this counts as a recall** |
| `search` | substring match, for checking one thing — also a recall |
| `entities` | look up entity cards by name, by attribute value, or by type |
| `update` | rewrite in place — refused for 纠正 |
| `merge` | fold text into an entry — refused for 纠正 |
| `pin` | keep it at the top of the block |
| `archive` | stop injecting an entry without deleting it (`archived:false` restores it) — the non-destructive way to relieve a full store |
| `remove` | move to the recycle bin (restorable, keeps its id); only when the user asked |
| `stats` | store and entity counts, per-store usage against all four budgets, last consolidation |

The tool description tells the model not to add memories on its own initiative,
because the background pass already does it and a second writer just
duplicates. Two guards back that up in code, not just prose: `add` will not
create an exact duplicate within a store, and when a store already fills its
injection budget it refuses the add and returns the lowest-score entries to
archive, merge or remove first. Archiving is the pressure valve — the fact stays
on disk and searchable, it simply stops riding in every request — so relieving
pressure never requires destroying a memory.

Recall accounting is deliberately split. Injection increments `exposures`, which
appears in the panel and **does not affect ordering** — everything is injected, so
counting it would let the injected set vote for itself and freeze older entries
out. Only a tool lookup increments `recalls`, and only `recalls` feeds the ranking:
the agent going and asking is the one real signal of use this plugin can observe.

## The panel


Reachable from the sidebar as 长期记忆. The landing view is a **star chart
(星图)**: a 3D constellation drawn on a self-contained deep-space canvas, in the
visual language of the dependency sandbox's graph — radial navy gradient,
twinkling stars, glowing nodes with white-hot cores, edges with flowing
particles. Every memory is a star clustered into three nebulae by store (cyan
`memory`, amber `work`, violet `self`); every entity card is a diamond node
coloured by type. A memory links to each entity it mentions by name, so facts
orbit the things they are about. Pinned standing instructions wear a gold ring;
archived memories draw dim. Drag to rotate, wheel/pinch to zoom, click a node to
open a detail drawer that reuses the list view's own card — so pin / edit / merge
/ archive / delete all work right there. The search box dims non-matches. The
canvas is dark on both host themes (its identity); the surrounding chrome and the
drawer adapt to the theme and clear the same 4.5:1 contrast bar.

The **记忆** tab is the list view: three stores side by side rather than one
merged list — "what it knows about me", "what it did and decided", and "what it
wrote about itself" are different things, and a merged list would hide the
distinction. Each entry carries its dimension, ordering score, recall and
exposure counts, and age. The budget rows report the cap honestly; filling one is
not an achievement.

A third tab shows **entity cards**, grouped by type. Entities are the *things* a
conversation mentions — a person, a project, a technique, a failed approach —
whose attributes accumulate; they answer a different question from a memory and
so get their own view rather than a fake dimension.

The header carries the two facts a memory panel most needs to be honest about:
**N sessions not yet consolidated**, and a failure badge listing each failing
session with its reason. 补扫历史 runs the same sweep the timer does, which is
what makes "history from before the plugin existed" something you can act on
rather than wait for.

Add, edit, merge, pin, archive/restore and delete all work, with the destructive
ones behind a confirmation. **A `纠正` entry has no edit button** — only a greyed
"不可改写" — because the server refuses to rewrite it and a panel should not offer
a button that must fail.

Two more conveniences: **导入 / 导出** in the header write and read a single JSON
backup (archived entries included; an import merges by store+content and skips
duplicates rather than overwriting), and with 含已归档 switched on the archived
rows get checkboxes plus a batch bar (全选归档 / 恢复选中 / 删除选中). A ★ 只看置顶
toggle narrows the list, and completed actions answer with one short toast line.

**注入预览** is read-only: it shows the exact block the next request carries,
per-store tokens and included/total counts, how many entries the budget cut, and
four self-checks (duplicates, too-short entries, over-budget stores, consolidation
failures). It does not call the model and does not touch exposure counters — a
visit to the preview must not reorder the archive. **回收站** lists every entry and
entity card moved out of the archive and offers 恢复 (same id) or 彻底删除;
清空回收站 is the only bulk erase. `remove` moves into this bin — that is what makes
"delete" safe to offer at all.

Every mutation goes through the same `MemoryStore` methods the `memory` tool
uses, so the two write paths cannot drift apart.

## Routes

Seventeen: `GET /api/memory/{entries,status,entities,models,preview,export}`,
`GET|POST /api/memory/{settings,trash}`, and
`POST /api/memory/{create,update,merge,remove,consolidate,sweep,entity/update,entity/remove,import}`.

Registration is **per-connection and idempotent**. `patchReload: "live"` applies
the bundle a second time, and the host keys routes by path and throws on a
duplicate. The first call on a connection owns the table; a later call reports
reuse and leaves it alone — rather than swallowing the error, which would leave
two live tables fighting each other.

Each boot appends one line to `memory/routes.log` saying how many routes went
live. On this machine `logger.info` produced nothing in the service log, and a
half-registered table looks exactly like a routing bug — which cost three
deploys.

## Data

```
$DSH_HOME/memory/            (default ~/.dsh/memory)
  memories.json   entries, ids, counters, pins — all three stores
  entities.json   entity cards, upserted by name
  cursors.json    per-session seq high-water marks
  progress.json   last seen size/mtime per session log, so a sweep skips finished files
  failures.json   consecutive failure count and reason per session
  last-run.json   what the most recent consolidation decided
  routes.log      route registration result per boot (diagnostic, capped at 64 KiB)
```

Writes are atomic (temp file + rename). A corrupt `memories.json` degrades to an
empty store rather than throwing, and a half-written one is repaired field by
field — a hand edit or a partial restore should not cost you the archive. Editing
the file under a running process is safe too: the store notices the change and
picks it up instead of overwriting it with its cached copy.

## Status: what is verified

| | |
|---|---|
| unit + integration tests | **236**, green on Windows and Linux (incl. 23 star-chart math tests + a glass-contrast regression test) |
| live probe (both platforms) | **11/11** — section registered at order 60, tool registered, all three stores rendered, correction dated, pinned entry lifted, budgets reported, delete op dropped |
| prompt section in a real session | **verified** — the block appears in a real session's system prompt at the documented position, all three stores and all three vocabularies present |
| **automatic consolidation, real machine** | **verified** — 68 real session logs read from disk with no live agent, **68 of 68 sessions, 0 failing**: **192 memories** (memory 63, work 107 — 事 59 / 判 29 / 序 19, self 22) and **132 entity cards** (技术 37, 项目 34, 失败经验 28, 地点 16, 任务 11, 人物 3, 结论 3). 66,126 characters, 344 per entry, 0 exact duplicates, all 22 `self` entries first person |
| entity lookup from the agent | **verified** on the live archive — `memory action=entities` returned 132 cards, filtered to 28 失败经验, and found 6 cards for `frp` by attribute value |
| multi-frame decoding | **verified** — 15/15 frames, 461,651 characters, byte-identical to `zstdcat`; a 23.8 MiB / 55,470-frame log decodes in 1.27 s |
| the eleven routes | **200** through the real auth flow (session cookie); `routes.log` reports `11/11 route(s) live` on every boot |
| panel (real browser) | **verified** — sidebar row opens the page; three store columns, entity tab, failure badge, budget rows and last-run banner all render; add / edit / merge / pin / archive / restore / delete each exercised by clicking, with on-disk state following |
| panel legibility | **both themes, real browser** — light: 1414 text elements (200 chips), minimum **4.52:1**, 0 failures; dark: 1414 elements, minimum **6.06:1**, 0 failures. Every chip/status/label clears WCAG AA on bg, card and card2 |
| star chart (0.1.6, real browser) | **verified** — renders 192 memories + 132 entities + 297 mention edges as three glowing nebulae + diamond nodes; pause / wheel-zoom / drag-rotate each change the rendered pixels; click opens the detail drawer; a pin→unpin round-trip persisted server-side and restored state; search dims non-matches; list views still render all 192 entries + 132 entities |
| star-chart chrome legibility (0.1.6) | **both themes, real browser** — light 47 elements min **4.52:1**, dark 47 elements min **6.06:1**, 0 failures (drawer open). Glass opacity raised 88→95% after the browser pass caught `C.dim` at 4.25:1 on the glass-over-canvas surface |
| DSH live activation | plugin row loads; the data directory is created on boot; the only entry that fails to activate is `experimental-inspector`, unrelated to this plugin |
| dark theme (0.1.5) | **fixed + verified** — dimension/entity chips, the filled-button label and the danger label were unreadable on dark; chips now adapt toward the theme foreground (`DIM_MIX=30`), `onAccent` uses `label-primary-inverted`, danger 82→70%. Measured against the host's real dark tokens |
| consolidator merge (0.1.4) | **fixed + repaired** — a merge op now replaces the entry with the full merged text (as Android does), instead of folding it onto itself; the 5 entries this had bloated were collapsed (14 repeated sentences removed, 0 remaining), backup kept |

## Compared with the Android build it came from

This plugin was ported from a mature implementation, so a line-by-line
comparison is routine rather than suspicion. Three buckets came out of it:
**already aligned**, **added in this round**, and **deliberately not done**.

**Aligned** (semantics identical, each one checked): thirteen user dimensions /
ten self dimensions / three working dimensions (序·事·判); attribution by
grammatical subject; corrections append-only and neither editable nor mergeable;
the consolidator offers only add/update/merge (`delete` is parsed and discarded);
full injection with no relevance retrieval; partitioning by whose fact it is
rather than by topic; English storage with proper nouns kept verbatim; the
inventory line format `id | store | dim | content`; the 5000-line inventory cap;
30 s idle trigger plus a fixed 2-minute retry with no backoff, with per-session
failure counts and visible reasons and no mark advance on failure; serial
scheduling, one conversation at a time; seven entity types upserted by name; a
standing block for pinned entries.

**Fixed in 0.1.5, dark-theme contrast**: the panel had only been measured on
light. Reading the host's real dark tokens showed all 33 dimension/entity chip
literals fail on the dark card (1.7–3.3:1), the filled button's white label sits
on a pale fill (2.0:1), and the danger label is 4.44:1 on archived rows. Chips now
mix toward `label-primary` (30%, tuned against the worst surface including the
chip's own self-tint), `onAccent` uses `label-primary-inverted`, and danger drops
to 70%. Verified in a real browser on both themes (dark min 6.06:1, light min
4.52:1, 0 failures each).

**Fixed in 0.1.4, from a code-level audit** (reading the Android Java, not only
its design doc): the consolidator's `merge` op was routed through `store.merge()`,
which folds a fragment onto the end — but the prompt asks the model for the
*complete merged text*, so each merged entry was appended to itself and doubled.
Android's merge is a replace (`updateMemoryContent`); the consolidator now matches,
while the panel/tool fragment-folding path is unchanged. The 5 affected entries on
the live archive were repaired (only verbatim-repeated sentences removed). Reading
the code also confirmed several behaviours already aligned by sturdier means:
subject fallback (`inferStore` ≈ `looksFirstPerson`, plus Chinese 「我」), correction
dates derived at render time rather than trusted to the model, entity attributes
unioned rather than overwritten, and string-aware JSON brace matching.

**Added this round** (the previous build had missed them): consolidator
temperature 0.1 and reasoning effort passed through; `重要` weighted at 0.8 (only
纠正 and 安全 had it, so a renewal date ranked below a passing remark); a **turn**
cap of 300 per run (only a character cap existed, and the two bound different
shapes); exposure time split from recall time into two fields (with one shared
timestamp, an entry injected every turn looked as stale as one nobody had opened
since it was written).

**Deliberately not done**, each with its reason:

| The Android build has | Why it is not here |
|---|---|
| L1.5 compaction (six-section handoff summary, `@@UPTO` resume point) | The host ships a `compaction` capability family, enabled by default (automatic compaction, `/compact`, tool-output trimming). Reimplementing it would duplicate work and the two summaries would disagree. |
| `search_sessions` full-text session search | The host ships `session-query` (SQLite-backed). This plugin's `memory search` covers long-term memory only; the two are complementary. |
| A knowledge base (chunking + vector recall every turn) | That is external long-document retrieval, not "remembering this person". Mixing it in would turn the injected block into search results and break the premise that injection is complete. |
| Document library / diary | Same: external long text, not memory. |
| Phone perception (`phone_*` fact tables, perception tree) | Platform-specific input source; DSH has no such feed. |
| Group-chat three-layer memory, assistant's four books | Those model multiple agents and a second persona. DSH has neither structure. |

## Known limits

1. **No retrieval, by design.** Past the budget cap entries are dropped from the
   block, not from disk. There is no relevance search feeding the prompt.
2. **No compaction of memories.** The archive grows monotonically; nothing
   summarises ten related entries into one. `merge` is manual or
   consolidator-driven, never automatic at scale. Android's build had the same
   limit and it has not been a problem in practice.
3. **The consolidator sees the whole inventory.** Cost grows with archive size
   per run. Bounded by `MAX_EXISTING_LINES`, but not by relevance.
4. **One writer per store.** If another plugin also writes memory, they will
   duplicate each other's facts. This plugin assumes it owns the archive.
5. **A model flip is possible.** The consolidator re-reads a span once; if it
   answers differently on a retry than it would have on the first pass, the
   retry wins. There is no stability guard comparable to the one in
   `dsh-depgraph`.
6. **Entity cards are not injected.** They are written, browsable and merged, but
   the prompt block does not carry them — a card has to be looked up with
   `memory action=entities` rather than already known. That is deliberate for now
   (an unbounded card list would compete with the memories for the same budget)
   and is the next thing to design rather than patch. The tool description says so
   explicitly, so the agent knows to look rather than assume it knows nothing.

## Compatibility

v0.3.0 (2026-12-15) adds DSH 0.3.0-rc.2 support: `engines.dsh` is now `>=0.3.0-rc.2 <0.4.0`; `agentDefaultModel` is read as a service through `currentSelection()` with a fallback for older hosts. Behavior is otherwise unchanged.
