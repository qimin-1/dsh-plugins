# Architecture

Eight plugins, one repository. There is deliberately no shared workspace, no
root `node_modules` and no build pipeline: each directory is an independently
installable npm package that DSH loads through its own `cordis.patch.yml`.

## Why one repository instead of eight

The plugins are small and versioned separately on npm, but they are developed
together and reviewed by the same person. A monorepo keeps a single issue
tracker and a single place to look; publishing still happens per directory
(`cd dsh-<name> && npm publish`). Nothing at the root is required at install
time — a user installs one package, not the repository.

## How a plugin is loaded

DSH applies a **cordis patch** rather than running our code as a separate
process. A plugin ships two halves:

```
dsh-<name>/
├── cordis.patch.yml    # what DSH merges into its plugin graph
├── package.json        # dsh.plugin metadata + engines.dsh range
└── lib/
    ├── index.js        # host half (Node side)
    ├── client.js       # browser half (React/Preact UI)
    └── types/          # hand-written .d.ts for both halves
```

- **Host half** (`lib/index.js`) registers services, reads and writes persisted
  state, and calls into DSH host APIs.
- **Browser half** (`lib/client.js`) renders UI inside the DSH web client. It
  reaches the host through `ctx.remote`, never through a direct import of
  another plugin.
- The two halves never share mutable state in memory; anything that must survive
  a reload goes through the host or through `localStorage` for purely visual
  preferences.

This is why upgrading DSH does not break the plugins: we only touch the patch
surface, and `engines.dsh` declares the range we have verified against.

## Plugin inventory and dependency direction

| Plugin | Kind | Depends on |
|---|---|---|
| `dsh-card-color` | UI only | locale, settings-general |
| `dsh-event-sounds` | UI only | locale, settings-general |
| `dsh-wallpaper-plus` | UI only | locale, settings-general, theme |
| `dsh-usage-monitor` | UI + shell-provided data | client-runtime, locale, ui-slots |
| `dsh-mobile-mode` | UI only | core-provided drawer + settings |
| `dsh-memory` | Host + UI | DSH session logs, model calls |
| `dsh-perception` | Host + UI | filesystem tree, model calls |
| `dsh-depgraph` | Host + UI | SSH, containers, nginx, certificates, model calls |

The dependency arrow always points **from the plugin to DSH**, never sideways
between plugins. Two plugins in this repository must not import each other; if
they need to exchange data, that is a signal the shared piece belongs upstream
in DSH, or the two plugins should be merged.

## The three substantial plugins

The six UI plugins are thin — they read and write presentation state. The three
worth reading are:

### dsh-depgraph

Scans the real machine (local, remote, containers, nginx, certificates) and
builds a dependency graph. Two invariants carry the whole design:

- **Reality is the only source of truth; the graph is a rebuildable cache.**
  Nothing is hand-maintained. A stale graph is corrected by rescanning, not by
  editing.
- **Node ids are built only from facts that survive a restart** — host name,
  systemd unit, port, container name, fqdn, frp proxy name. Every node also
  carries a `stableKey`, so a rescan can be diffed directly instead of reporting
  "everything removed, everything added".

The agent-facing surface is an impact tool plus a simulation ("if I change this,
who breaks?").

### dsh-memory

Three memory stores are injected as a whole block on every turn. A background
consolidator reads session logs from disk (multi-frame zstd, not the sync API)
and rewrites the stores without ever deleting entries — deletion is a separate,
user-initiated action with a recycle bin.

The lesson encoded here: a consolidator that depends on a live agent reading the
transcript will silently never run. It must read the persisted log directly.

### dsh-perception

A layered environment knowledge tree. Only the title skeleton is injected; the
model asks for details on demand. The tree grows from what the model actually
observes, and examples in the seed file are illustrations — never a reason to
create a node.

## Testing

- `dsh-depgraph`, `dsh-memory`, `dsh-perception`, `dsh-mobile-mode` ship
  `node --test` suites (`npm test`).
- The UI-only plugins ship a syntax gate (`npm run check`).
- Tests must run offline. No test may reach a real server, a real account or a
  real credential; fixtures use documentation IP ranges and obviously fake keys.

## Known boundaries

- These plugins target DSH `0.3.0-rc.2` (`>=0.3.0-rc.2 <0.4.0`). A `0.4.0` release may change the patch
  surface; the `engines.dsh` range is what prevents a silent break.
- `dsh-depgraph` needs SSH access to the hosts it should scan. Without
  credentials it still builds a local-only graph — that is a normal mode, not a
  failure.
- `dsh-usage-monitor` needs the DSH desktop shell to supply the dashboard URL;
  in a plain browser it shows a "desktop only" hint.
