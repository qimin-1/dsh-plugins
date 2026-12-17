# dsh-depgraph

[简体中文](README.zh.md)

**Dependency Sandbox for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)** — a dependency graph of your real estate that is *scanned* rather than maintained, drawn as a 3D starfield, and queryable by the agent through a tool it must call before touching anything.


## The problem it solves

Every environment accumulates invisible dependencies: a tunnel points at a port, a domain points at a vhost, an agent's config points at a relay. Nobody holds them all in their head, so changes break things that nobody remembered were connected.

The usual fix — a hand-written inventory — rots within a week. The fix used here is different:

> **Reality is the only source of truth. The graph is a rebuildable cache.**

So the plugin never asks you to maintain the graph. It scans the machine, rebuilds the whole graph from scratch, and diffs it against the previous scan. If the machine changed, the graph says so; if the graph is wrong, rescanning fixes it.

## Five rules it follows

| Rule | How it shows up |
|---|---|
| Reality is the only truth source | Every node comes from a scan or a config file. Nothing is invented. |
| The graph is the *output* of a scan, never an input | There is no "remember to update the graph" step, because there is nothing to update. |
| One fact, one copy | A tunnel's `localPort` is parsed once and referenced by id; the port service is one node, not two copies. |
| Linkage = rule + tool, not attention | The hard rule lives in the system prompt *and* as a tool the agent must call. |
| Data without a consumer rots | The graph is read by the agent (`depgraph` tool) and by you (the 3D page). |

## Design boundary — what this plugin is not

The optimization docs this plugin was reviewed against also describe a far larger vision: an autonomous "digital butler" with a unified executor, time-limited credentials, and an L0–L5 world model that acts on the machine by itself. That is **out of scope for a DSH plugin**, and deliberately so:

- The gate is **advisory and never executes**. `gate` / `plan` / `simulate` rehearse on a clone and return a verdict; nothing in the plugin runs a change on the machine. Execution stays with the agent and the user, behind the host's own approval.
- There is no credential issuance, no autonomous policy loop, no self-directed action. The laya model only ever offers a *guess* about a soft relation or an ordering of candidates — never a fact, never a command.
- The world model here is the **scanned dependency graph**: a rebuildable cache of reality, not persistent autonomous-agent state.

What the docs ask for that *does* fit a plugin — logical identity, an impact engine, change rehearsal, a deterministic gate, choice memory with convention promotion, a residual-relation classifier, and a 3D view — is already implemented. The 1.8.0 pass fixed the defects found by auditing that implementation against the docs and the official plugin tutorial (see CHANGELOG), rather than rebuilding it. The 1.9.0 pass added the doc-aligned pieces that fit the same boundary: pre-publish secret/structure validation, result-based demotion of conventions (feedback), a graph-freshness guard, per-step verify/rollback guidance with a handling order, a rollback-verified report flag, a host-clustering overview projection, and the frontend to surface them (gate markers on nodes, a quality panel, an overview/full toggle, convention feedback buttons). Still out of scope: a minimal-change-set *search* (it needs a goal specification the plugin does not have), a full drill-down layout engine, risk-semantics edges, and scoped conventions.

The 1.10.0 pass reads a third document — *Super-agent + dependency sandbox: an automated personal butler* — which casts depgraph as the "reality base" under an orchestrator. It does only what that document's §8.2 itself recommends ("add the missing structured fields"), turning depgraph into a **contract base an upper-layer butler can call**: ① an **event source** (`lib/events.js` + the `events` tool action + `/api/depgraph/events` + an Events panel + `ctx.emit('depgraph/event')`) — each scan's proved changes become structured, idempotent candidate events (observe mode, never auto-executed); ② **graph_revision** — a content hash of the graph's structural identity, carried in every return so an orchestrator can bind a mandate to a snapshot and detect drift; ③ **resource touches** — plan/gate expose the read/write logical-node set a future executor would lock. The Super-agent orchestration backbone, a unified executor with auto-write, laya as an autonomy arbiter, and *enforcement* of resource locks remain out of scope (separate projects / safety red lines).

## What it scans

On this machine: no subprocesses, no shelling out, no `ps`/`netstat`/`ss` — everything is read from the kernel and from config files:

| Source | What comes out |
|---|---|
| `/proc/net/tcp`, `/proc/net/tcp6` | Every LISTEN socket, its port, bind address, owning uid and socket inode |
| `/proc/<pid>/fd` + `/proc/<pid>/cgroup` | Which process owns a socket; whether it is a systemd unit or a container |
| `ps -A` (remote only) | When the kernel hides the socket table — Android does this to apps — the process list is the inventory instead, and the host says `socketTable: unavailable` rather than looking empty |
| `/var/lib/depgraph/{ports,cgroup,agents}` (optional, a root timer every 5 min) | Root-owned port ownership a normal user cannot read, and the base URLs and model names from agent configs under `/root`; **never a key**, and absent or stale simply falls back to the unprivileged scan |
| `/etc/os-release`, `/proc/meminfo`, `/proc/cpuinfo`, `statfs` | Host identity: OS, kernel, CPU, cores, memory, disk usage |
| frpc TOML (`frpc.toml`, `frpc-*.toml`) | Tunnels: local port → remote server:port, custom domains, TLS — plus **`serverAddr`**, the far end of a cross-machine link |
| ssh host list (default `~/.ssh/config`; point `sshConfig` elsewhere) | Remote hosts, and after a TCP probe, whether they are reachable |
| nginx `nginx.conf` / `conf.d` / `sites-enabled` | vhosts, their server names, `proxy_pass` targets, `listen` ports — and **`upstream` groups resolved**, so `proxy_pass http://backend` lands on the real service. A server-level `root` is recorded as the site's document root |
| systemd units + their working dir | proxy bindings: "this front door forwards to that service" |
| `/var/lib/docker/containers/*/config.v2.json` + `/proc/<pid>/net/tcp` | Containers: name, **published host port → container port**, and listeners inside the container's network namespace |
| TLS certificates on disk | Subject, issuer, SHA-256 fingerprint, days until expiry |
| Certificate files (`~/.acme.sh`, `/etc/letsencrypt/live`, `/etc/nginx/ssl`) | Certificate → site name (from the directory in a per-site layout, from the file in a flat one) and days until expiry |
| Remote: real files in `/etc/systemd/system/*.service` | Projects that listen on nothing (tunnel clients, bots, scheduled workers) still become service nodes, with `state` and `Description` |
| Agent configs (codex, opencode, codebuddy, zcode, claude, dsh, …) | Which base URL and model each agent is bound to, and where its config lives |
| `~/.ssh`, `~/.config`, `~/.codex`, … | Key *locations* — path, size, mtime. Never the contents. |
| `declared.json` | The one hand-written layer: what no scan can see (e.g. "this tunnel exists for that purpose") |

**Whole-machine proxy binding**, not just systemd units. Anything readable from a config that says
"this forwards to that" becomes an edge: nginx `proxy_pass` / `upstream`, container published ports,
reverse proxies in a front-door config. A published port belongs to the **container**, not to whichever
`docker-proxy` process happens to hold the socket — otherwise a container restart changes the port's
owner and the diff cries wolf every day.

### Remote machines

Hosts in the ssh host list are no longer only probed: if ssh gets in, they are **scanned** (`lib/remote.js`).
One fixed read-only command brings back the same `/proc` facts, frpc, nginx and systemd units, and they
run through the same `buildGraph` — so remote services enter the graph, get a blast radius, and a
cross-machine chain no longer depends on someone declaring it.

- **No key material is touched.** ssh uses your own key (`BatchMode=yes`); the plugin never opens, reads or copies a private key. Aliases pass an allowlist regex before spawn, and there is no shell interpolation.
- **A dead machine is not an error.** Unreachable, key refused or timed out all become `status: unreachable|auth|timeout` in `meta.remoteStatus` — never in `warnings`, never affecting the local result. One or two alive out of a dozen is normal.
- **The budget goes to the machines that answer.** A single run is capped and chunked (8 hosts, 3 at a time by default), and probing happens before the cap: live hosts take the slots first and dead ones only fill what is left. Capping by file order lets years of dead entries crowd out the live ones.
- **We are not our own remote.** An entry pointing back at this machine (its address or hostname) is skipped; scanning it would return a duplicate host node carrying a second copy of every local service.
- Non-POSIX hosts such as `win` are always skipped.

Anything that cannot be parsed is not guessed. It lands in the `warnings` list as an explicit "I could not read this" entry.

## The graph model

**Nodes** are typed and carry **stable ids** — never container ids, pids or IP addresses, because those change on every restart and would make the diff meaningless. A pid lives in `attrs.pid`; the id is built from names and ports only.

| Type | Label | Colour | Meaning |
|---|---|---|---|
| `host` | 设备 | blue | A machine (this one, or a configured remote) |
| `service` | 服务 | cyan | A systemd unit, a container, or a process |
| `port` | 端口 | sky | A listening socket with no visible owner |
| `tunnel` | 隧道 | teal | An frpc tunnel |
| `relay` | 中转 | purple | A relay / upstream binding |
| `endpoint` | API | violet | A base URL an agent or config talks to |
| `agent` | 智能体 | amber | An agent (dsh, codex, opencode, …) |
| `domain` | 域名 | green | A vhost name |
| `cert` | 证书 | light green | A certificate |
| `keyref` | 密钥 | grey | A *reference* to a key file — path only |
| `note` | 备注 | slate | A declared note |

**Edges** are typed and carry a hardness flag:

- **hard** — parsed from a config file or read from the kernel. A fact.
- **guessed** — inferred by matching a name or a port. A lead, never a promise.

Edge types: `runs_on` (service → host), `routes_to` (tunnel/domain → service), `proxies_to` (front door → the service behind it, nginx and containers included), `served_by` (domain → the listen port it lands on), `tunnels_via` (tunnel → its frpc server, the cross-machine hop), `binds` (agent → endpoint), `resolves_to` (endpoint → domain), `secures` (cert → domain), `lives_on` (cert/keyref → host), `depends_on` (declared).

Host nodes carry a `status`: `local`, `remote` (scanned), `reachable` (answers but was not scanned), `unreachable`, `external` (only named in someone's config, e.g. an frps server this machine has no credentials for), `known` (referenced by something in this scan, but not scanned). The panel shows these in words, and opening a host says in one sentence what the status means, how it was determined and what it might imply — "unreachable" should not be a spell that has to be decoded. The local node also carries `sshConfig` (which list decided these hosts) plus `reachableHosts`/`unreachableHosts`.

**The graph is the size of the fleet, not of the host list.** An ssh config is a history: it keeps every machine ever written down, and most of those stop answering long before anyone deletes the entry. A machine therefore earns a node by one of four things, and none of them is "being mentioned in a file":

- it answered the probe (reachable),
- it is declared `intermittent` in `hostProfiles` (off by design, still real),
- it is configured by hand and has no ssh alias at all (`fromProfile`),
- something real depends on it — a tunnel dials it, an endpoint resolves to it. That still creates the node, through the same `ensureKnownHost` path, with `status: unreachable` if it is down.

Everything else — a record that neither answers nor is declared nor is referenced — gets no node. It is still *named*: the local node lists it under `ignoredHosts`, so "why is that server not in the graph?" has an answer on the node itself. Without this, a fleet of six machines read as twenty, and ten entries that had been dead for months were drawn as grey dots and counted as outages every single round.

This machine's own ssh aliases are not machines either. An alias whose address is one of our own ips (`host:laptopA` for `host:workstation`, say) is merged into the local node as `sshAliases` instead of becoming an edgeless twin, and any edge naming that alias or ip now lands on the local node.

**Machines that are off on purpose** (`intermittent: true` in `hostProfiles`, say a desktop that gets switched off) still enter the graph and keep their edges, but are never counted as an outage: the local node lists them under `intermittentHosts` and the prompt says `会关机 N（…）` separately. A machine that is off by design should not read as a fault every day, and the relations it holds are real — the two facts have to be counted apart, not chosen between.

Hardness is not cosmetic. In the impact engine, a path counts as hard only if **every** hop is hard, and a hard path replaces a softer one to the same node.

## The impact engine

The question the whole thing exists to answer: *if I change this, what else has to change with it?*

`impact(graph, id)` is a plain BFS over the graph — no inference, no model. It walks both directions:

- **down** — who depends on me (incoming edges). This is the blast radius.
- **up** — what I depend on (outgoing edges). This is my own coupling.

It returns hard effects and guessed effects **separately**, because merging them either drowns you in noise or hides a real break. Risk is graded:

| Risk | When |
|---|---|
| red (断链) | An agent or an endpoint is downstream — something will actually break |
| yellow (需重配) | A service, tunnel or domain is downstream — configuration must be redone |
| green (仅提示) | Only guessed effects — worth a glance, worth a question |
| none | Nothing downstream; the node only depends on others |

Every effect carries an **action**: the concrete thing you have to do, derived from the target's type ("tunnel 要重建（frpc 配置）", "服务要重启 / 重新部署").

### Change rehearsal

After "what does this touch" comes the question you ask *before* the change: *if I do this, who gets hurt?*

`simulate(graph, changes)` replays the change on a **clone** of the graph, then compares the affected sets. Changes are data, not command strings:

| op | Meaning |
|---|---|
| `remove` | Take an entity out of service / delete it (and its edges) |
| `repoint` | Point X at Y instead |
| `link` / `unlink` | Add or drop one relation |
| `add_node` | Add an entity that does not exist yet |

Classification follows the **effect of the change**, not a raw before/after set diff — a removed node is absent from both graphs, so a plain diff cannot see the casualties:

- `newlyAffected` — only in trouble after the change (with an action each)
- `noLongerAffected` — no longer in trouble
- `breaks` — hard edges whose endpoint no longer exists, i.e. a plan that leaves the graph **inconsistent with itself**. A normal removal takes its own edges with it, so this is usually empty; when it is not, the plan is wrong.

A rehearsal predicts **scope only**: how relations would change, not that the service will still start. The panel says exactly that.

## The agent side

### The tool

One tool, eleven actions:

```
depgraph(action="impact", id="svc:host/dsh-web")   # what breaks if this changes
depgraph(action="plan", changes=[…])               # if I do this, who gets hurt
depgraph(action="gate", changes=[…])               # …judged: pass / warn / block
depgraph(action="ask", changes=[…])                # …as numbered choice questions for the user
depgraph(action="decide", node, situation, choice) # record the user's call (choice memory)
depgraph(action="feedback", node, situation, choice, outcome="ok"|"bad")  # how it turned out
depgraph(action="classify")                        # a model's opinion on the relations the scanner could not prove
depgraph(action="query", q="dsh")                  # find entities, or read one with its relations
depgraph(action="scan")                            # re-scan the machine now, return the diff
depgraph(action="diff")                            # what changed since the last scan
depgraph(action="events", severity="critical")     # the structured change-event feed (observe mode)
```

`impact` returns `risk`, `hard_effects`, `guessed_effects` and `depends_on` as structured fields, plus a rendered text block, and a `stale` flag when the graph is old. `plan` returns `summary`, `risk`, `newly_affected`, `no_longer_affected`, `breaks`, per-step `steps` (verify / rollback suggestions) and a `handling_order`, plus a rendered text block. Guesses are never mixed into facts. `gate` runs the same rehearsal and translates it into a verdict — `block` (the rehearsal breaks hard links or reaches agents/endpoints), `warn` (downstream needs reconfiguration), `pass`; it never executes anything, and a stale graph adds an advisory `stale-graph` finding without flipping a safe verdict. `ask` turns that same rehearsal into numbered questions handed to the host's own answerer (`ctx.userQuestions`); when the host cannot ask — headless, a delegated child agent, a non-DSH host — the questions come back for the caller to render in chat, and **nothing is recorded for a question nobody answered**. `decide` appends one user choice to `decisions.jsonl` and reports whether a convention just formed. `feedback` records how a choice turned out (`ok` / `bad`): a bad outcome suspends the matching convention (result-based demotion), a later good one rehabilitates it — demotion only, never execution.

### The hard rule

A section is injected into the system prompt every round, so the agent does not have to remember the sandbox exists:

```
【Dependency sandbox】facts scanned from the real machine, never hand-maintained.
Last scan: 30 分钟前 · nodes 50 · relations 49 (hard 46 / guessed 3)
Types: host 12, tunnel 12, port 10, service 5, domain 3, endpoint 3, keyref 3, agent 2
Breaks:
  - 断链：隧道 newapi-nb 指向 127.0.0.1:49823，本机没有进程在监听
HARD RULE: any change touching a port, tunnel, relay/upstream, domain, certificate or agent binding starts with depgraph(action="impact", id=<entity>) — handle every item in hard_effects, confirm guessed_effects with the user if it matters, then finish with depgraph(action="scan") so the graph matches reality again.
```

The prompt is the *reminder*; the tool is the *mechanism*. A rule that only exists in prose is a suggestion.

### The diff

Each scan diffs against the previous graph, ignoring volatile attributes (pid, uptime, disk usage, cert expiry countdown, reachability) so a rescan does not cry wolf. Real changes are reported as added / removed / changed / edges added / edges removed. The compact diff is persisted, so the page can show "what changed" after a reload.

### The event source (1.10.0)

The diff is prose for a human; an orchestrator needs a machine-readable contract. After every scan, `lib/events.js` derives a stream of **structured, idempotent events** from what the scan already proved (the diff + the deterministic audit + freshness) and appends them to `events.jsonl`:

```json
{
  "event_id": "stable hash of source|node|type|change-digest",
  "event_type": "cert_expiring",
  "logical_node_id": "cert:ds.example/cert",
  "graph_revision": "a1b2c3d4e5f6a7b8",
  "observed_at": 1795423434727,
  "severity": "critical",
  "evidence": ["证书 … 只剩 3 天"],
  "recommended_action": "renew_certificate",
  "source": "depgraph"
}
```

Twelve event types cover the butler document's first batch (§9.1): `cert_expiring`, `dangling_ref`, `port_conflict`, `hard_link_broken`, `config_drift`, `graph_stale`, `scan_failed`, `entity_added`, `entity_removed`, `entity_changed`, `relation_added`, `relation_removed`. The same condition polled twice yields the same `event_id`, so it is stored once; the feed is capped (default 2000, `events.cap`) and a torn line is skipped, never fatal. Each genuinely new event is also announced on the cordis seam `ctx.emit('depgraph/event', e)` (tutorial ch.4), so an in-process bridge can `ctx.on('depgraph/event', …)` without polling. Read it back with `depgraph(action="events")` (filters: `event_type`, `severity`, `node`, `since`, `limit`), `GET /api/depgraph/events`, or the page's **Events** panel. **Observe mode**: an event is a candidate for an orchestrator to turn into a Ticket — the plugin never executes anything because of it. Evidence is redacted token-by-token so a secret quoted inside a sentence never leaks.

Two more structured fields ride along for the same consumer:

- **`graph_revision`** — `graphRevision(graph)` hashes the sorted node `id|type` and edge `from|type|to|hard` (volatile attrs excluded), so an unchanged structure keeps the same revision and any drift changes it. It is carried in `graph`/`meta` and every structural return, letting a caller bind a mandate to the exact snapshot it reasoned on.
- **`touches {writes, reads}`** — `plan`/`gate` expose the logical-node ids a change directly modifies (`writes`) and the downstream casualties a verifier must re-check (`reads`). A future executor uses these as resource-lock keys: tasks whose writes intersect serialize; read-only diagnosis runs in parallel. depgraph exposes the set; it does not enforce the lock.

## The gate (laya) and choice memory

Two layers the design calls ③.5 and ⑨, both deterministic:

- **Post-hoc audit** runs after every scan: certificates inside the warn (21 d) or block (7 d) window, declared relations pointing at entities that do not exist, two services claiming the same host+port (port conflict), breaks the scanner already proved, and hard relations that vanished since the previous scan (config drift). Findings land in `meta.lastAudit`, the injected status block and the page's status bar. No model judges here — a probabilistic verdict would be sand in the gate.
- **Pre-execution verdict**: `gate` rehearses the planned change on a copy of the graph and answers `pass / warn / block`. It is advisory by policy (the design's own rule: a gate that blocks everything gets switched off), but the block level is real for rehearsals that break hard links. Affected nodes that already carry a user convention are reported under `covered_by_convention`, keyed by the same (node + change-type situation) the choice ledger uses, so an established habit is actually recognised at the gate.
- **Choice memory** lives in `decisions.jsonl`, physically apart from `graph.json`: the graph is a snapshot of reality, choices are user preference data. Matching is exact on (node id + situation), never fuzzy semantics. The same answer three times in a row promotes to a convention, which the status block hands to the agent; delete/rebuild-class situations never promote, however often answered — and that floor holds for hand-entered `decide`/page rows too, where the situation string is the change type itself (a stale row cannot lift a delete-class choice off the ask-every-time track). A gate-ask row keeps its per-option flag, so a reversible option offered during a remove batch (rebuild a tunnel, rebind an agent) can still become a habit. Conventions are also **demoted by result**: `feedback(outcome="bad")` on the choice a convention covers suspends it (the most recent outcome wins, matched on the exact choice), and a later `ok` rehabilitates it — so a habit that keeps producing bad results stops being followed silently. This is demotion only; nothing executes. Every executed change is reported with the four fixed items — what / basis / rollback / verification — and the rollback line says whether it was actually verified, so the regret pill comes with the deed and does not overpromise.

## The laya model (optional, off by default)

The gate above is rules, on purpose. The design's other half — §8.2 — is the one light model is allowed to have: the relations the scanner could **not** prove. Those edges are soft by construction (a config names a target the kernel never confirmed), and a soft edge is exactly the kind of thing a second opinion is for.

- `classify` hands **only the soft edges** to the model. A hard edge is a fact and needs no opinion.
- The model runs in a child process against an isolated venv, one batch per call. The plugin's own process never loads the weights, so an idle machine holds 0 MB and the memory goes back when the batch ends.
- One checkpoint: `laya-multilingual` (322M). The 421M English one cannot read Chinese; the typed-decisions one is fine-tuned for fixed workflows and must not be a silent default.
- **CPU only.** The venv is 1.2 GB with no CUDA packages. A 4 GB Pascal card cannot run a CUDA 13 build anyway, and giving a batch tool 3 GB of resident VRAM to save 40 ms is a bad trade.
- The interpreter is not a configuration value — it comes from a fixed list inside the code, the script must be an absolute path to a regular file, and the child gets a stripped environment (no API keys, no proxy settings).
- Different edge types get different questions. `resolves_to` asks whether a hostname means the same thing on both sides; `routes_to` asks which way the dependency runs. One question set for everything drops the model's confidence to 0.01–0.12, which is the model correctly saying "you asked me the wrong thing".
- **A low confidence never enters the graph.** Rows below the threshold (0.5 by default) stay in the unresolved list; accepted rows carry `guessBy` and are guesses, never facts. To make one real, declare it in the declared layer.
- A missing model is not a failure. No interpreter, no checkpoint, no script — the classifier has no opinion and the scan finishes anyway.

Measured on the live graph: 9 residual relations, 7.0 s end to end (4.8 s of that is loading the model), 1 accepted and 8 unresolved.

### It also covers the ambiguous half of a question

A question has two halves. **Which nodes are affected and which options exist** is computable. **Which candidate is the closest replacement** and **what a free-text answer meant** are judgements — that is where the model appears, inside a cage:

| It may | Guardrail |
|---|---|
| reorder the candidates | only options that point somewhere else; disable / keep / delete are never promoted |
| raise "this is not easily undone" on a non-delete option | raise only, never lower; `keep` is never raised |
| read a free-text answer | shown on the next question only, never written over the ledger |

Two rules on top: **the user's own precedent always outranks the model**, and **the judgement has to reach the question being asked** — before a question is put in front of the user it gets a bounded window (2.5 s warm, 6.5 s cold). If the answer arrives it is used on *that* question; if not, the graph order stands and nobody is kept waiting. A refresh that times out is not cancelled — it finishes and lands in the cache for the next question.

**One rule came out of measurement**: the same question asked twice a minute apart came back with *opposite* rankings at confidence ≈0.5. So a judgement that contradicts a cached one must reach `stableConfidence` (0.75 by default) to replace it; otherwise the incumbent stays. A judgement that contradicts itself is not a judgement. Measured on four real questions: two were reordered (0.50 / 0.69), two abstained (0.13 / 0.009).

### Resident: warm while the agent works, gone when it stops

Every refresh used to pay a checkpoint load (**4.75 s** on this machine), so the classifier stays resident: the first tool call starts it, and 45 s of idleness shuts it down. Same four questions:

| Path | Time |
|---|---|
| one-shot (`warm: false`) | 8138 ms (6.4 s of it is loading) |
| pre-warmed | 974 ms / 960 ms |

The price is measured too: **rss 1.73 GB** once loaded, **0.08 s of CPU over 20 s idle** (it really does nothing), and the process is gone with its pidfile cleaned up when the deadline passes. Lifecycle is the hard part and is written down: a stuck request kills the worker instead of queueing forever, a crash fails the pending request with a reason, unloading the plugin kills the process, and an orphan from a previous run is reaped **only if that pid's command line names this exact script** — killing an unrelated process off a stale pidfile is far worse than leaking 1.8 GB.

## The 3D page

A full-page canvas view, self-drawn — no graphics library, no CSS framework, no external assets.


- **Starfield** background, glowing nodes coloured by type, soft shadows on hard edges.
- **Flowing particles** along hard edges, so direction and activity are visible without reading.
- **Guessed edges** are dashed; hard edges are solid.
- **Diff highlighting**: new nodes breathe green, changed nodes ring yellow, removed nodes fade out as ghosts.
- **Click a node** → a property card plus its impact panel: risk badge, "会影响谁" / "可能影响（推断）" / "它依赖" / "可能依赖（推断）", and each related entity is clickable.
- **Top status bar**: entity count, relation count, hard/guessed split, last scan time and duration, scan interval, the laya verdict (pass/warn/block with counts) and the number of active conventions, and a rescan button.
- **Type filter chips** with live counts, plus a name/id search box.
- **Greedy label placement** so labels never stack illegibly on top of each other.
- **Camera**: hand-written perspective projection; the cloud auto-fits the viewport on resize, and the view is centred with a vertical offset on narrow screens.
- **声明 / Declared** (toolbar): a form over `declared.json` — two tabs, entities and relations, with dropdowns fed from the graph's entity ids so nobody hand-writes JSON. Saving rebuilds the graph immediately, so a relation no scan can see ("this tunnel exists for that purpose") shows up with its source marked 人工声明.
- **预演 / Rehearse** (toolbar): pick a change (take down / repoint / unlink / link) and a target, get the scope prediction; every affected item is clickable — it closes the panel and selects that node. On a phone both panels become bottom sheets, and each field carries its own small label.
- **选择记忆 / Choice memory** (toolbar): the conventions the user has let the system repeat and the most recent answers from `decisions.jsonl`. Nodes carrying decision history wear a faint gold ring in the graph.
- **事件 / Events** (toolbar, 1.10.0): the structured change-event feed in observe mode — severity filter chips, expandable evidence, the graph revision, and a badge counting critical+warning events. Candidates for an orchestrator, never auto-executed. The top bar also shows the short `rev` code.

Entry point: **sidebar → 更多 (⋯) → 依赖沙盒**.

## Security

The graph is an asset map. It is treated like one.

- **Secret values never enter the database.** Collectors drop key-shaped values; env tokens keep only the *variable name*; URLs are stripped of opaque path segments; key files are recorded as path + size + mtime only.
- **Everything else is recorded verbatim, unredacted.** Domains, paths, unit names, image names and certificate site names are plain text — anything that cannot be hidden is only made harder to use by masking. What stays folded away is the set of things that *are* credentials: key bytes, key-shaped strings, and the occasional path segment that is plainly a token.
- **The hand-written layer is checked, not trusted.** Every field of `declared.json` goes through `looksSecret`: a key-shaped value rejects the whole save ("这个字段看起来是密钥，图谱只登记名字与位置"), types are whitelisted, entities cap at 500 and relations at 1000. A paste into the form fails loudly instead of landing on disk.
- **Remote scanning touches no key material.** ssh uses the operator's own key; the plugin never opens, reads or copies a private key file. Host aliases pass an allowlist regex, and the remote command is a fixed read-only string with no shell interpolation.
- **Nothing is scanned into the model's context** except what the tool returns — and the tool returns metadata, never contents.
- **The page sits behind the existing DSH gate.** The plugin's HTTP routes are exact `/api/depgraph/*` routes served to the browser owner peer; the whole app is already authenticated, and the plugin does not add a second, weaker door (unauthenticated calls to those routes get 401).
- **Stable ids, not names as keys** — a renamed service is a diff, not a new entity.
- **Parsed, never guessed, where it can be parsed.** An inferred edge is marked `hard: false` and stays in a separate list.

A regression test asserts that a real end-to-end scan leaves no private key block and no `sk-…` token in `graph.json`.

## Install

```bash
# from a local checkout
pnpm dsh plugin --profile web add /path/to/dsh-depgraph

systemctl restart dsh-web     # or however your web process is supervised
```

The plugin writes to `$DSH_HOME/depgraph/` (default `~/.dsh/depgraph/`):

| File | Contents |
|---|---|
| `state.json` | The raw scan result — entities and their attributes |
| `graph.json` | The derived nodes and edges (always rebuilt from `state.json` + `declared.json`) |
| `snapshots.json` | The previous graph, kept only to compute the diff |
| `declared.json` | The hand-written layer |
| `meta.json` | Last scan time, duration, scan count, last error, last diff, `revision` |
| `events.jsonl` | The structured change-event feed (append-only, deduped by `event_id`, capped) |

## Configuration

Via `cordis.patch.yml`:

```yaml
- insert:
    - id: depgraph
      name: dsh-depgraph
      config:
        scanEveryHours: 6        # rescan interval; 0 disables the timer
        bootScanIfOlderHours: 1  # scan once after boot if the graph is stale
        probeRemotes: true       # TCP-probe every host in the host list
        sshConfig: ''            # empty = ~/.ssh/config; absolute path = your authoritative copy
        hostAlias: ''            # label for this host in the UI
        hostProfiles:            # hand-written facts about hosts (optional)
          desktop:               # a machine missing from the list still enters, given an address
            addr: '192.0.2.11'
            intermittent: true   # off on purpose: never counted as an outage
            note: desktop, switched off when idle
        remoteScan:              # scan remote hosts, not just probe them
          enabled: true
          hosts: []              # empty = every POSIX host in the host list
          maxHosts: 8
          concurrency: 3
          connectTimeout: 8      # per-host ssh connect timeout (s)
          timeoutMs: 25000       # per-host run timeout
```

`sshConfig` is the single source of "which machines count". It decides both which hosts enter the graph and which file `ssh -F` reads, so the two can never disagree. The default `~/.ssh/config` tends to rot into a stale subset; point this at the file you actually maintain (an ops folder, say) before you trust the graph. A path you name that cannot be read lands in `warnings` (`ssh config: …`) instead of quietly degrading to an empty list.

`hostProfiles` is where hand-written facts about a host go, keyed by the ssh alias. `intermittent: true` means the machine is off by design: it changes only how outages are counted (out of "unreachable", into "会关机"), never its nodes or edges. `note` is free text for you. A machine the host list does not mention at all (a desktop running no sshd, say) enters the graph as `fromProfile` as long as it has an `addr` — it is never ssh'd, so it can never fail a scan.

Other knobs: `dataDir`, `promptOrder` (default 56), `tunnelFiles`, `agentConfigs`, `nginxDirs`, `maxWarnings`, `maxIsolated`.

`remoteScan: false` (or `probeRemotes: false`) keeps the scan local. Turning remotes off changes neither the local graph nor `declared.json`.

## API

Exact fetch routes, served to the browser owner peer:

| Route | Method | Purpose |
|---|---|---|
| `/api/depgraph/graph` | GET | The current graph + meta |
| `/api/depgraph/scan` | POST | Rescan now, return the graph and the diff |
| `/api/depgraph/impact?id=…` | GET | Impact of one entity (`dir`, `depth` optional) |
| `/api/depgraph/plan` | POST | Rehearse a change: `{changes:[…]}`. Read-only; the graph is not touched |
| `/api/depgraph/gate` | GET/POST | The last scan's laya audit, or a verdict for `{changes:[…]}` |
| `/api/depgraph/decisions` | GET/POST | The choice ledger summary, or append one `{node, situation, choice}` |
| `/api/depgraph/laya` | GET/POST | Whether the model is enabled and its last verdict, or classify the soft edges now |
| `/api/depgraph/declared` | GET/POST | Read or patch the declared layer (a POST triggers a rescan) |
| `/api/depgraph/status` | GET | Counts, meta, effective config and remote scan status |

## Tests

```bash
npm test
```

263 tests across nineteen files:

- `v190.test.mjs` — the 1.9.0 design-doc optimizations: pre-publish validation blocks a credential-looking value and `redactGraph` masks it so a re-validate passes (dangling edge / duplicate id stay warn), while long domain names, service names and config paths are NOT mistaken for secrets (the credential predicate requires a key prefix or an opaque dot-free/slash-free token — a regression caught on the real fleet, where the broad ingestion heuristic had masked 52 legitimate names); a bad outcome suspends a convention and a later good one rehabilitates it, matched on the exact choice, while a delete-class situation never promotes even with good outcomes; the freshness guard flags an old graph but does not flip a safe verdict; rehearsal carries per-step verify/rollback guidance (verify structured in the doc's three layers: state / link / goal, not state alone) and a hard-first handling order; the report marks whether the rollback was verified; the overview projection collapses to one weighted node per host (keeping real host ids and unreachable status, bucketing the hostless, and merging leaves that reference a host by id rather than name so a host never splits into two nodes); and the prompt block warns on staleness, lists demoted conventions and teaches the feedback action.

- `regression.test.mjs` — the 1.8.0 audit fixes, each pinned so it cannot silently return: a cycle never puts the start node in its own impact / `affectedIds` / rehearsal result; a delete-class choice recorded without an explicit flag never becomes a convention (and a stale `irreversible:false` decide/page row on a delete situation is still irreversible), while a gate-ask reversible option during a remove batch stays reversible and a reversible situation still promotes; the gate recognises an established convention under the real (node + situation) key and a convention under a different situation does not leak; two services claiming the same host+port is a port-conflict, while different ports, different hosts, and a normal distinct-port fleet produce none.

- `fresh.test.mjs` — the "use it this turn" contract: a fast judgement is applied to the question about to be asked, the order really comes from the model rather than graph order, a late answer is abandoned but still cached for next time, nothing waits when laya is off or `freshWhen` is `never`, a cold worker gets the longer budget, `ask()` hands the already-reordered options to the answerer, and a model that never answers still lets the user be asked.

- `laya_warm.test.mjs` — the resident classifier: not "alive" before its ready line, path validation happens before any spawn, answers are matched by id even out of order, library logs on stdout never corrupt the protocol, a stuck request times out and takes the worker down, a crash fails the pending request instead of hanging, an idle worker exits and can be started again, `touch()` pushes the deadline, dispose leaves nothing behind, orphan reaping only touches a pid whose command line names our script, the service goes through the resident worker rather than loading per batch, `warm` defaults on and can be turned off, and a failed start backs off instead of spawning a doomed process on every tool call.

- `hints.test.mjs` — the guardrails on the model's share of a question: delete and keep are pinned (a hint that names them changes nothing), "give up" options are never promoted, irreversibility can only be raised and never on a pinned code, a changed option set invalidates the cached order, an answer below the threshold is not stored, a dead classifier degrades instead of throwing, a question with nothing to rank never spawns a model, a user precedent outranks a model ordering, and a stale hint is dropped.

- `questions.test.mjs` — the question builder (a pure function: no disk, no host, no model): the change type decides the situation, not the node; alternatives come from `binds` edges that really exist; a removed entity is never offered as its own replacement; "leave it for now" is always last and delete is the only irreversible option; an earlier choice moves first and says so; the node cap is honoured; with no edges at all the fallback is disable/delete/keep; free text is stored as `custom` and never becomes a habit; an unanswered question records nothing; a multi-select records one row per option.
- `ask.test.mjs` — the asking path: no answerer means the questions come back unasked and nothing is written; `NO_PROVIDER` and `DELEGATED_CALLER` degrade to "hand them back" rather than to a fault; a throwing answerer degrades to a reason; the caller's agent must actually reach the answerer (without it the question falls through to the unscoped waterfall and no UI shows it); three identical answers form a convention and it is offered first; four delete answers never do; nothing affected means nothing to ask; an empty change list is refused.

- `collect.test.mjs` — `/proc/net/tcp` parsing, frpc TOML, ssh config, nginx (including a server-level `root` versus a location-level one), proxy-target parsing, certificates named by their site and never by a key, secret-leak assertions, path-escape guards, an installed unit that owns no socket still becoming a service (and a stock symlink not), an agent program with no readable config still being an agent, an `ss` row parsed into a port owner, a snapshot filling in pid/unit without overwriting what the scan already knew, a missing or stale snapshot changing nothing, a snapshot agent gaining the bindings the unprivileged scan could not read (and losing the "no readable config" note once it does).
- `parsers.test.mjs` — the newer parsers: nginx `upstream` groups and location paths, docker port bindings, frpc `serverAddr`, container listeners.
- `graph.test.mjs` — stable ids, volatility resistance, tunnel→service resolution, proxy→service resolution, hard vs guessed agent binds, cert/key metadata, break warnings, invisible listeners, a host-list record with no answers and no references getting no node at all, a fifteen-entry list producing a six-machine fleet (and naming the ten leftovers on the local node), the local machine's own ssh alias being merged into the local node rather than becoming a twin, a dead record that a tunnel depends on still getting a node, reachability is not an edge, declared-layer merge, empty state, degree and isolation.
- `multihost.test.mjs` — containers own their published ports, `tunnels_via` reaches the frps host, a domain is `served_by` the port it lands on, an unreferenced ssh host is `known`, a reachable-but-refused host is `reachable` rather than `remote`, a machine that is off on purpose is not counted with the dead ones.
- `remote.test.mjs` — the alias allowlist refuses `-oProxyCommand=…` and `host; rm -rf /`, a dead machine is `unreachable` not an exception, `win` never goes over ssh, chunked concurrency and the host cap, the returned shape matches a local scan, a unit that listens on nothing still becomes a service, a certificate becomes a dated node without any key bytes travelling, a `ps` list without the scanner's own helpers, and a phone whose socket table is hidden still reporting what runs while admitting it cannot see ports.
- `simulate.test.mjs` — classification by effect (break / free / move / add), a removal's own edges are not breaks, `unlink` frees the *target's* blast radius, an unknown op is refused with the list of ops, and the rendered text says 范围预测.
- `impact.test.mjs` — down/up direction, hard-path-only rule, hard replaces guessed, risk grading, isolated node, unknown id, depth limit, action coverage, rendering separation, diff volatility handling.
- `declared.test.mjs` — the declared layer's validation: key-shaped values are refused (prefix and long base64 runs), a URL is not mistaken for a key, a missing id is derived from the name, an unknown type falls back to `note`, an edge with one end missing is dropped, long text is cut, 500/1000 caps hold, a non-object body yields an empty layer.
- `pipeline.test.mjs` — a real scan → persist → tool → prompt on the host machine, asserting no secret leaks and that the injected prompt block stays small; and that the host line counts the fleet as drawn — a leftover from the host list never reads as an outage, while a machine that is in the graph and down still does.
- `gate.test.mjs` — the audit's rules (cert block/warn windows, a healthy cert passing, a dangling declared edge, scanner breaks carried through, hard-relation drift, `enabled:false` yielding an empty pass), the pre-execution verdict (a removal reaching an agent blocks, an isolated node passes, an unknown op is refused rather than passed), and the four-item report template keeping missing items visibly missing.
- `decisions.test.mjs` — torn jsonl lines skipped, the trailing-run precedent, exact (node + situation) matching, three identical answers forming a convention, delete/rebuild never promoting however often answered, one different answer resetting the run, node dedupe, and the store's append/promote/convention-map behaviour.

## Licence

MIT.

## Compatibility

v1.12.0 (2026-12-15) adds DSH 0.3.0-rc.2 support: `engines.dsh` is now `>=0.3.0-rc.2 <0.4.0`. Behavior is otherwise unchanged.
