# Contributing to dsh-plugins

Thanks for the interest. This repository holds eight independent DeepSeek Harness
plugins. All of them install as **cordis patches** — they never modify DSH core
source, so an upstream upgrade cannot overwrite them.

## Prerequisites

| Tool | Version | Why |
|---|---|---|
| DeepSeek Harness | `>=0.2.1-rc.2` for the UI plugins, `>=0.2.1-rc.3` for depgraph / memory / perception | declared in each `package.json` under `engines.dsh` |
| Node.js | 20 or newer | the test runner uses the built-in `node --test` |
| npm | ships with Node | used only for publishing |

No private services, API keys or dashboards are required: every test in this
repository runs offline.

## Local workflow

Each plugin is self-contained — there is no root-level workspace, no hoisted
`node_modules`, no build step. Work inside one directory:

```bash
cd dsh-depgraph
npm test          # node --test test/*.test.mjs
```

Plugins that have no test suite use a syntax gate instead:

```bash
cd dsh-card-color
npm run check     # node --check lib/index.js && node --check lib/client.js
```

The single aggregate check for one plugin is whichever of the two commands above
its `package.json` declares. Run it before opening a pull request; a PR that
cannot pass its own plugin's check will not be merged.

## How to add a plugin

1. Create a directory named `dsh-<topic>/`.
2. Add `package.json`, `README.md`, `README.zh.md`, `LICENSE`, `cordis.patch.yml`
   and `lib/`. The patch file is what DSH applies; `lib/index.js` is the host
   half and `lib/client.js` the browser half.
3. Declare `dsh.plugin` metadata (`schemaVersion`, `category`, `displayName`,
   `summary` in both `en` and `zh-CN`) so the plugin shows up correctly in the
   DSH plugin list.
4. Add a row to the root `README.md` table and an entry to the plugin's own
   `CHANGELOG.md`.
5. Open one pull request containing the whole plugin.

## How to change an existing plugin

- Bump `version` in that plugin's `package.json`. These packages are published to
  npm individually, so an unchanged version cannot be republished.
- Add a `CHANGELOG.md` entry describing what changed and why.
- Keep the change inside one plugin directory unless the change genuinely spans
  several; a cross-plugin PR needs a note in the description explaining why.

## Commit and PR conventions

- One logical change per commit; Conventional Commit prefixes (`feat:`, `fix:`,
  `docs:`, `refactor:`, `test:`, `chore:`).
- One logical change per pull request. Large architectural shifts: open an issue
  first.
- Describe the behaviour change, not the diff. Screenshots help for UI plugins.

## Security and privacy

Never commit secrets, personal paths, server addresses or internal logs. The
repository is scanned before publication with a content-class scanner
(credentials, personal identity, environment traces, asset inventory). Examples
in tests and docs must use reserved documentation values:

- IPs: `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`
- hosts: `example.com`, `example.org`
- credentials: obviously fake values such as `sk-test-not-a-real-credential`

See [SECURITY.md](SECURITY.md) for how to report a vulnerability.

## License

Contributions are accepted under the MIT license (see [LICENSE](LICENSE)).
