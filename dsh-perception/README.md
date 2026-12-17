# dsh-perception · Perception Tree

[简体中文](README.zh.md)

Adds a **self-growing environment map** to DeepSeek Harness (DSH): everything worth remembering about this machine hangs on a tree with a fixed grammar. Only the **title skeleton** goes into the system prompt (refreshed every turn); details stay behind a tool for on-demand reading.

The design comes from the "Perception Archive" feature (`PerceptionStore`) in the `lin渊` Android app; this is a rewrite of the same design on DSH: **not a data migration and not linked to the phone**, just a port of the "4 forms / 4-level grammar / one node format / three archive questions" design.

## What it does

| Part | Behavior |
|---|---|
| `_framework` node | Seeded automatically on tree creation with the full text of "Perception Archive General Framework v3.0 (environment-neutral)", **read-only for everyone** (cannot rename / delete / add children); an older tree is upgraded once on first load, and each generation's original text stays in the data directory as `framework.v<major>.bak.txt` |
| System prompt | Injects the title skeleton `#1 _framework` `#2 hosts` … every turn; when over budget it **explicitly** appends `… (+N more nodes not shown here …)`, never silently truncating |
| `perception` tool | 7 actions: `tree` / `read` / `add` / `update` / `delete` / `archive` / `restore` |
| Frontend page | Left rail "More" → "Perception Archive", a full main-area page: **Graph** (default) / **List** views + details + search + archive drawer |
| Delete semantics | `delete` only snapshots the subtree **into the archive**, restorable via `restore`; permanent destruction must use the UI's "Delete permanently" with a typed confirmation word |

## Install

```bash
# install from a local directory (writes into the profile's dsh.profile.bundles and links)
pnpm dsh plugin --profile web add /path/to/dsh-perception

systemctl restart dsh-web     # or your web process
```

Verify:

```bash
pnpm dsh plugin --profile web list | tail -3
pnpm dsh --profile web --dump-config | sed -n '/== dsh-perception/,+8p'
```

## Entry and UI

The left rail "More (⋯)" menu gains a line **Perception Archive · Knowledge Tree** — this is the only entry and does not occupy a left-panel icon slot.

Opening it is a full page (`main` slot, panel id `dsh-perception`). The top has a **Graph / List** switch; both views share the same data and operations:

**Graph (default)** — draws the whole tree as a horizontal layout so parent-child relations and levels are visible at a glance:

- Layout: depth determines columns (parent left, child right), leaves are stacked top to bottom, each parent is vertically centered over its children; links are cubic Bézier curves
- Selecting a node highlights its **entire ancestor chain from the root** in bold blue; other links stay gray
- A floating detail card on the right (bottom drawer on narrow screens); the canvas automatically reserves space for the card so nodes are never squeezed under it
- Wheel zoom, drag pan, and `+ / − / Fit` buttons; window resize or card open/close refits once, then stops interfering with manual panning
- Nodes show "type color bar + title + child-count badge"; **clicking the child-count badge** expands/collapses that subtree in place; orange numbers mean folded nodes below
- The `_framework` node is marked with amber + a lock icon and cannot be renamed/deleted

**List** — classic indented tree, good for scanning titles and double-click renaming:

- Left: tree (indent, collapse, child count, double-click rename)
- Right: details (title + type badge + body editor + Save / New child / Move to… / Archive)
- Top: search (title + body, 220ms debounce), New, archive drawer
- Bottom: node count, archive count, skeleton usage / cap
- Shortcuts: `Ctrl+S` save, `Ctrl+F` search, `Esc` close overlay
- ≤767px switches to top/bottom split automatically (tree 46% top, details bottom), header wraps to two lines

On narrow screens (<720px) the graph expands only two levels by default (root + first-level children) with deeper subtrees folded; click badges to expand — otherwise the whole tree would be squeezed until unreadable.

Type badges are parsed directly from the body's `- type: object|state|event|task` without storing an extra field (following the phone convention).

## Tool

```
perception({ action: 'tree' })
perception({ action: 'read', id: 2 })
perception({ action: 'add', parent: 2, title: 'WX', content: '- type: object\n- summary: ...' })
perception({ action: 'update', id: 5, title: '...', content: '...' })
perception({ action: 'delete', id: 5 })            # → goes to archive
perception({ action: 'archive', limit: 20 })
perception({ action: 'restore', archive_id: 1 })
```

Adding a top-level node attaches `filing_standard` (the full framework text) and `filing_standard_note`, so the first tree build has the standard to follow.

## Data and configuration

Stored by default at `$DSH_HOME/perception/tree.json` (atomic write: write `.tmp` then rename).

```yaml
# cordis.patch.yml
- insert:
    - id: perception
      name: dsh-perception
      config:
        dataDir: ''              # empty = $DSH_HOME/perception
        skeletonMaxNodes: 5000
        skeletonBudgetTokens: 20000
        promptOrder: 55
        treeMaxNodes: 5000
```

The skeleton budget estimates tokens as "ASCII/4 + fullwidth×1.5"; whichever of `skeletonMaxNodes` or `skeletonBudgetTokens` is hit first truncates, and the skeleton states how many nodes were hidden.

## Tests

```bash
npm test        # node --test, 25 cases, no DSH runtime dependency
```

Covers: framework node read-only, CRUD, move cycle prevention, subtree archive / restore / permanent delete, skeleton budget and explicit truncation, 8 HTTP routes, tool 7 actions.

## Layout

```
lib/index.js      host entry (prompt section + tool + fetch routes)
lib/store.js      JSON store: tree / archive / skeleton / search
lib/prompt.js     system-prompt skeleton block
lib/tools.js      perception tool
lib/http.js       /api/perception/* 8 exact Fetch routes
lib/client.js     browser side: main panel + "More" menu row
lib/framework.txt full text of "Perception Archive General Framework v3.0 (environment-neutral)"
```

## Three departures from the phone version

1. **Storage**: the phone uses SQLite (`PerceptionStore` + Room); here it is a single JSON file — external plugins need not parse DSH's storageDomain/zod dependencies, lowest deployment cost; node volume (thousands) is enough.
2. **Permanent deletion**: the phone only has archive/restore; this adds `purge` per request, only in the UI, requiring typing "删除".
3. **Neutralized filing standard (v3.0)**: grammar unchanged (4 forms / 4 levels / unified format / three questions / extension rules). v1 used phone illustrations, v2 switched to server illustrations, v3 returns to the framework's own promise — **one standard serves every environment**: the L1 hints are a superset and explicitly say "scaffold, not a closed set" (`hosts / services / projects / apps.<app> / persons / events / tasks / files / inbox`), examples take one mold per environment, `source` is a neutral superset (`manual|agent|ssh|scan|log|screenshot`, use the one matching the environment); **never write credential values in nodes**; **appendix examples are illustrations, not observations, and never cause nodes to be created**. Older trees (v1 phone / v2 server / earlier system/device layout) remain valid and need not move; each generation's standard text is backed up by major version.

## Compatibility

v1.4.0 adapts to DSH 0.3.0-rc.2 (`engines.dsh >=0.3.0-rc.2 <0.4.0`); behavior unchanged.
