# dsh-plugins

[简体中文](README.md) · [Contributing](CONTRIBUTING.md) · [Architecture](ARCHITECTURE.md) · [Security](SECURITY.md)

Eight plugins for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH), all installed as **cordis patches**: DSH core source is untouched, DSH upgrades do not overwrite them, and each plugin can be installed or removed on its own.

Most of these are small — card colors, notification sounds, wallpaper; install and go. **Three carry real weight**: they let an agent remember a person, understand its environment, and know what it will break before touching anything.

---

## Three plugins that change how the agent works

| Plugin | Version | One line |
|---|---|---|
| [dsh-depgraph](dsh-depgraph/) | 1.12.0 | **Dependency sandbox**: scans the machine's real dependency graph into a 3D star map and gives the agent a "what breaks if I change this" ruler |
| [dsh-memory](dsh-memory/) | 0.3.0 | **Long-term memory**: three memories injected in full every turn, consolidated from session logs in the background, and **never deleted** |
| [dsh-perception](dsh-perception/) | 1.4.0 | **Perception archive**: a self-growing environment knowledge tree; only the title skeleton is injected, details are read on demand |

### dsh-depgraph — don't break things while changing things

Environments have invisible dependencies: tunnels point at ports, domains point at vhosts, agent configs point at a relay. Nobody keeps them all in their head, so a change always breaks something "nobody remembered was connected".

The usual approach is a hand-maintained list, which rots within a week. This plugin does the opposite:

> **Reality is the only source of truth; the graph is a rebuildable cache.**

It scans the machine directly (local, remote, containers, nginx, certificates), draws the result as a 3D star field, and gives the agent an impact tool that **must be called before a change**, plus a "rehearse: if this changes, who gets hurt" simulation.

The technically interesting part: node IDs are built only from **facts that survive a restart** (`host:name`, `svc:host/unit`, `port:host/port`), and each node also carries a `stableKey`. Every rescan can therefore be diffed directly — a restart does not produce "all removed + all added", so alerts stay meaningful.

Prerequisites (all optional):

- Scanning local dependencies **needs no extra privileges**
- Scanning remote hosts needs passwordless SSH (local-only also works)
- The root-side snapshot under `/var/lib/depgraph` fills in ports / cgroups that ordinary users cannot read
- The `laya` relation classifier needs a Python interpreter to judge relations the scan could not confirm (purely local, never uploaded)

### dsh-memory — it remembers you, not keywords

Designed for a **companion assistant**, not a search engine. Three memories are sent in full with every request — facts about you, work notes, and its own notes; pinned entries are split into a `【Standing instructions】` block placed first.

Background consolidation **reads session logs straight from disk** and turns them into `add` / `update` / `merge` operations. **Nothing is deleted**: the model cannot drop a memory because it "feels out of date"; `remove` is used only when the user explicitly asks.

One counter-intuitive premise: **a memory you have to search for is a memory it may fail to find.**

### dsh-perception — a self-growing environment map

Everything worth remembering about this machine hangs on a tree with a fixed grammar. Only the **title skeleton** is injected into the system prompt every turn; details stay behind a tool for on-demand reading — so the tree can grow large without eating the context budget. Over budget it explicitly appends `… (+N more nodes not shown here …)`, never silently truncating.

The `_framework` node is seeded at tree creation, stores the grammar notes for the tree, and is read-only for everyone. The `perception` tool provides 7 actions: `tree` / `read` / `add` / `update` / `delete` / `archive` / `restore`.

The design comes from the "Perception Archive" feature in the `lin渊` Android app; this is a rewrite of the same design on DSH — **not a data migration and not linked to the phone**.

---

## Five UI enhancements

All small, active as soon as installed, essentially no configuration.

| Plugin | Version | What it does |
|---|---|---|
| [dsh-card-color](dsh-card-color/) | 0.1.5 | AI reply-card colors: soft macaron presets that follow light/dark themes automatically |
| [dsh-event-sounds](dsh-event-sounds/) | 0.1.5 | Event sounds: play a cue on task done / question / approval request (WebAudio synthesis, no audio files) |
| [dsh-usage-monitor](dsh-usage-monitor/) | 0.1.1 | Floating usage panel: stays in a corner of the window, showing Go / DeepSeek / New API usage |
| [dsh-wallpaper-plus](dsh-wallpaper-plus/) | 0.1.5 | Fullscreen wallpaper: image or short video background; importing a video switches to dark mode; video sound toggle |
| [dsh-mobile-mode](dsh-mobile-mode/) | 0.3.0 | Web phone layout: single-column chat, slide-in sidebar drawer, fullscreen settings panel (active below 768px viewport, zero desktop impact) |

---

## Install

Each plugin is an independent package. The common install command is:

```bash
dsh plugin --profile web add <plugin-name>
```

For example:

```bash
dsh plugin --profile web add dsh-depgraph
dsh plugin --profile web add dsh-memory
```

After installing, find the corresponding switch in DSH settings (e.g. `Settings → General → Reply Card Color`).

**For each plugin's specific configuration, permission requirements and known limits, read its own README**: `README.md` is English and `README.zh.md` is Chinese.

## Repository layout

Every subdirectory is an independent npm package containing:

| Content | Notes |
|---|---|
| `package.json` | Package metadata, including `license` and the `files` allow-list |
| `cordis.patch.yml` | Patch declaration deciding where it installs into DSH |
| `lib/` | **Prebuilt output, ready to use** — no build needed |
| `README.md` / `README.zh.md` | The plugin's own documentation (English / Chinese) |
| `CHANGELOG.md` | The plugin's change history |
| `LICENSE` | MIT |
| `test/` | Unit tests (some plugins), run `npm test` inside the directory |

Plugins have no dependency on each other; you can install just one.

## Development and contributing

- Each plugin is developed independently with no root workspace: `cd dsh-<name>` then run the check command declared in its own `package.json` (`npm test` or `npm run check`).
- See **[CONTRIBUTING.md](CONTRIBUTING.md)** for adding a plugin, changing an existing one, and the commit rules.
- See **[ARCHITECTURE.md](ARCHITECTURE.md)** for how DSH loads plugins, the host/browser responsibility boundary, and why DSH upgrades do not overwrite them.
- See **[SECURITY.md](SECURITY.md)** for reporting security issues and the design's security commitments.
- All tests run offline: no real server, account or key required.

## Versions and compatibility

Each plugin declares the verified DSH range in `engines.dsh` in `package.json`:

| Plugin | DSH range |
|---|---|
| `dsh-card-color` / `dsh-event-sounds` / `dsh-wallpaper-plus` | `>=0.3.0-rc.2 <0.4.0` |
| `dsh-memory` / `dsh-perception` / `dsh-depgraph` / `dsh-mobile-mode` | `>=0.3.0-rc.2 <0.4.0` |

DSH versions outside the declared range may not work; if a plugin does nothing after a DSH upgrade, check this first.

## License

All MIT; see `LICENSE` in each subdirectory.
