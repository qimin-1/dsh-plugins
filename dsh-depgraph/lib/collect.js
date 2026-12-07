/**
 * Scan layer: turn the real machine into plain facts.
 *
 * Deliberately subprocess-free. Everything is read from the kernel's own
 * interfaces, which removes the whole command-injection surface and keeps the
 * scan cheap enough to run on a timer:
 *
 *   listening sockets  /proc/net/tcp{,6}  +  /proc/<pid>/fd  (inode → owner)
 *   processes / units  /proc/<pid>/{comm,cgroup}
 *   containers         /proc/<pid>/cgroup  (docker scope paths)
 *   host facts         /etc/os-release, /proc/{cpuinfo,meminfo,uptime}, statfs
 *   certificates       node:crypto X509Certificate (no external binary)
 *   configs            frpc.toml, nginx vhosts, ~/.ssh/config, agent configs
 *
 * Rules baked in:
 *   - read-only: nothing is started, stopped or written outside our data dir;
 *   - secrets never leave the source file: only names, paths, host:ports and
 *     key *references* (file path + size + mtime) are recorded;
 *   - every filesystem read goes through safePath() (rejects `..`, outside roots).
 */
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

const HOME = os.homedir()

/**
 * Directories a collector may read from. Anything else is refused.
 * `/var/lib/docker` is read-only metadata (container names and port bindings);
 * the container env block is deliberately never touched.
 */
const READ_ROOTS = [
  HOME, '/etc', '/proc', '/run', '/usr/local',
  '/usr/lib/systemd/system', '/lib/systemd/system', '/var/lib/docker',
  // the root-side snapshot: sockets, pid→unit and agent bindings, written by a
  // root timer and world-readable on purpose. Never contains a key.
  '/var/lib/depgraph',
]

export function safePath(input, extraRoots = []) {
  if (typeof input !== 'string' || !input) return null
  if (input.includes('\0')) return null
  const full = path.resolve(input)
  if (full.split(path.sep).includes('..')) return null
  const extra = (Array.isArray(extraRoots) ? extraRoots : [])
    .filter(root => typeof root === 'string' && root)
    .map(root => path.resolve(root))
  const ok = READ_ROOTS.some(root => full === root || full.startsWith(root + path.sep))
    || extra.some(root => full === root || full.startsWith(root + path.sep))
  return ok ? full : null
}

function readText(file, max = 256 * 1024, extraRoots = []) {
  const full = safePath(file, extraRoots)
  if (!full) return ''
  try {
    const st = fs.statSync(full)
    if (!st.isFile() || st.size > max) return ''
    return fs.readFileSync(full, 'utf8')
  } catch {
    return ''
  }
}

/** Keep a URL useful but harmless: drop credentials, query and key-like segments. */
export function sanitizeUrl(raw) {
  if (typeof raw !== 'string' || !raw) return ''
  let text = raw.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`
  try {
    const u = new URL(text)
    const segs = u.pathname.split('/').filter(Boolean).map(s =>
      (s.length >= 20 && /^[A-Za-z0-9_-]+$/.test(s) ? '<masked>' : s))
    return `${u.protocol}//${u.host}${segs.length ? '/' + segs.join('/') : ''}`.slice(0, 200)
  } catch {
    return text.replace(/[?#].*$/, '').slice(0, 120)
  }
}

const KEYISH_PREFIX = ['sk-', 'sk_', 'pk-', 'pk_', 'ck-', 'ak-', 'ghp_', 'gho_', 'xoxb-', 'bearer ']
const KEY_CHARS = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-+=/.')

/** A value that looks like a credential must never be recorded. */
export function looksSecret(value) {
  if (typeof value !== 'string') return false
  const v = value.trim()
  if (!v) return false
  const lower = v.toLowerCase()
  for (const p of KEYISH_PREFIX) if (lower.startsWith(p)) return true
  if (v.length < 28 || v.includes('://')) return false
  for (const ch of v) if (!KEY_CHARS.has(ch)) return false
  return true
}

/* ------------------------------ host facts ------------------------------ */

export function parseOsRelease(text) {
  const m = String(text).match(/^PRETTY_NAME="?(.*?)"?$/m)
  return m ? m[1] : ''
}

export function parseMeminfo(text) {
  const m = String(text).match(/^MemTotal:\s+(\d+) kB/m)
  return m ? Math.round(Number(m[1]) / 1048576 * 10) / 10 : 0
}

export function parseCpuinfo(text) {
  const src = String(text)
  const model = src.match(/^model name\s*:\s*(.+)$/m)
  const cores = (src.match(/^processor\s*:/gm) || []).length
  return { cpu: model ? model[1].trim() : '', cores }
}

export function diskUsedPct(fsLib, target = '/') {
  try {
    const s = fsLib.statfsSync(target)
    const total = s.blocks * s.bsize
    const free = s.bavail * s.bsize
    if (!total) return 0
    return Math.round((1 - free / total) * 1000) / 10
  } catch {
    return 0
  }
}

/** Every IPv4 this machine answers on, so remote scanning never targets us. */
export function localIPv4s() {
  const out = []
  for (const list of Object.values(os.networkInterfaces() || {})) {
    for (const ni of list || []) {
      if (ni && ni.family === 'IPv4' && !ni.internal && ni.address) out.push(ni.address)
    }
  }
  return out
}

function collectHost() {
  const hostname = readText('/proc/sys/kernel/hostname').trim()
    || readText('/etc/hostname').trim()
    || 'unknown'
  const cpuinfo = parseCpuinfo(readText('/proc/cpuinfo'))
  const uptimeSec = Number(readText('/proc/uptime').split(/\s+/)[0]) || 0
  return {
    id: `host:${hostname}`,
    hostname,
    alias: hostname,
    addr: '',
    ips: localIPv4s(),
    reachable: true,
    status: 'local',
    os: parseOsRelease(readText('/etc/os-release')),
    kernel: readText('/proc/sys/kernel/osrelease').trim(),
    cpu: cpuinfo.cpu,
    cores: cpuinfo.cores,
    memGB: parseMeminfo(readText('/proc/meminfo')),
    diskPct: diskUsedPct(fs),
    uptime: uptimeSec ? `${Math.floor(uptimeSec / 86400)}d ${Math.floor((uptimeSec % 86400) / 3600)}h` : '',
  }
}

/* ------------------------------ sockets ------------------------------ */

/** Decode the hex address field of /proc/net/tcp. */
export function decodeProcAddr(field) {
  const parts = String(field).split(':')
  const port = parseInt(parts[1], 16)
  if (!Number.isFinite(port)) return null
  const hexIp = parts[0] || ''
  if (!hexIp || /^0+$/.test(hexIp)) return { addr: '*', port }
  if (hexIp.length === 8) {
    const bytes = []
    for (let i = 6; i >= 0; i -= 2) bytes.push(parseInt(hexIp.slice(i, i + 2), 16))
    return { addr: bytes.join('.'), port }
  }
  return { addr: '[::]', port }
}

/** Parse /proc/net/tcp{,6}; only LISTEN (state 0A) rows are kept. */
export function parseProcNet(out) {
  const rows = []
  const lines = String(out).split('\n').slice(1)
  for (const line of lines) {
    const cols = line.trim().split(/\s+/)
    if (cols.length < 10) continue
    const decoded = decodeProcAddr(cols[1])
    if (!decoded) continue
    if (cols[3] !== '0A') continue
    // cols[7] is the socket uid: the one ownership fact still readable when the
    // owning process belongs to another user (root) and /proc/<pid>/fd is closed.
    const uid = Number(cols[7])
    rows.push({ ...decoded, uid: Number.isFinite(uid) ? uid : null, inode: cols[9] })
  }
  return rows
}

function listPids() {
  try {
    return fs.readdirSync('/proc').filter(name => /^\d+$/.test(name))
  } catch {
    return []
  }
}

/** inode → { pid, comm, unit, container } by walking /proc/<pid>/fd. */
export function socketOwners(fsLib = fs) {
  const owners = new Map()
  for (const pid of listPids()) {
    let fds = []
    try { fds = fsLib.readdirSync(`/proc/${pid}/fd`) } catch { continue }
    if (!fds.length) continue
    let comm = ''
    let unit = ''
    let container = ''
    let resolved = false
    for (const fd of fds) {
      let link = ''
      try { link = fsLib.readlinkSync(`/proc/${pid}/fd/${fd}`) } catch { continue }
      const m = link.match(/^socket:\[(\d+)\]$/)
      if (!m) continue
      if (!resolved) {
        resolved = true
        comm = readText(`/proc/${pid}/comm`).trim()
        const cgroup = readText(`/proc/${pid}/cgroup`)
        const unitMatch = cgroup.match(/\/([A-Za-z0-9@._-]+\.service)/)
        unit = unitMatch ? unitMatch[1].replace(/\.service$/, '') : ''
        const dockerMatch = cgroup.match(/(?:docker[-/])([0-9a-f]{12,64})/)
        container = dockerMatch ? dockerMatch[1].slice(0, 12) : ''
      }
      owners.set(m[1], { pid: Number(pid), comm, unit, container })
    }
  }
  return owners
}

export function collectPorts(host, fsLib = fs) {
  const owners = socketOwners(fsLib)
  const rows = [
    ...parseProcNet(readText('/proc/net/tcp')),
    ...parseProcNet(readText('/proc/net/tcp6')),
  ]
  const seen = new Map()
  for (const row of rows) {
    const owner = owners.get(row.inode) || {}
    const key = `${row.port}:${owner.comm || ''}`
    if (seen.has(key)) continue
    seen.set(key, {
      host: host.id,
      addr: row.addr,
      port: row.port,
      uid: row.uid,
      proc: owner.comm || '',
      pid: owner.pid || 0,
      unit: owner.unit || '',
      container: owner.container || '',
    })
  }
  return [...seen.values()].sort((a, b) => a.port - b.port)
}

/**
 * Services = distinct systemd units and docker containers that own a socket.
 *
 * A container's name is used when docker metadata is readable, because the id
 * changes every time the container is recreated and an id-based node would look
 * like a brand new service after every `docker compose up`.
 */
export function deriveServices(host, ports, containers = []) {
  const out = new Map()
  const byCid = new Map(containers.map(c => [c.cid, c]))
  const containerService = (cid) => {
    const c = byCid.get(cid)
    const label = c?.name || cid
    const id = `svc:${host.hostname}/docker-${label}`
    if (out.has(id)) return id
    out.set(id, {
      id,
      host: host.id,
      name: `docker-${label}`,
      kind: 'docker',
      containerId: cid,
      state: 'running',
      containerPorts: c?.containerPorts || [],
      published: c?.published || [],
      metaReadable: !!c?.name,
    })
    return id
  }
  for (const p of ports) {
    if (p.unit) {
      out.set(`svc:${host.hostname}/${p.unit}`, {
        id: `svc:${host.hostname}/${p.unit}`,
        host: host.id,
        name: p.unit,
        kind: 'systemd',
        state: 'running',
      })
    }
    if (p.container) containerService(p.container)
  }
  // A container that publishes ports but whose socket we cannot see on the host
  // is still a service: its existence is a fact, its listeners are not. One with
  // neither a name nor a published port is only a cgroup entry - the id would
  // change on every `docker compose up` and the node would say nothing.
  for (const c of containers) {
    if (!c.name && !(c.published || []).length) continue
    containerService(c.cid)
  }
  return [...out.values()]
}

/* ------------------------------ systemd units ------------------------------ */

/**
 * A service does not have to own a socket.
 *
 * A tunnel client, a bot, a worker, a model shim: none of them listens on
 * anything, so the socket path can never name them. On this machine that left
 * five services in the graph while thirty units were installed, and the same
 * facts were visible on every *remote* host - because ssh runs as root there and
 * `/proc/<pid>/fd` is readable, while the local scan runs as an ordinary user
 * and every root-owned socket turns into an anonymous port.
 *
 * Unit files close that gap without privilege: systemd keeps them 0644, and they
 * are exactly the set somebody wrote (`systemctl enable` leaves symlinks for the
 * stock units, and symlinks are skipped).
 */
export const UNIT_DIR = '/etc/systemd/system'

/** The operator's own unit files: regular files only, so stock aliases are out. */
export function listLocalUnitFiles(fsLib = fs, dir = UNIT_DIR) {
  const safe = safePath(dir)
  if (!safe) return []
  let entries = []
  try { entries = fsLib.readdirSync(safe, { withFileTypes: true }) } catch { return [] }
  const out = []
  for (const e of entries) {
    if (!e.name.endsWith('.service') || !e.isFile()) continue
    out.push(path.join(safe, e.name))
  }
  return out.sort()
}

/**
 * unit → how many processes are alive in it.
 *
 * `/proc/<pid>/cgroup` is readable for root's processes too, which is the one
 * privilege-free way to tell whether a unit is up. A unit with no process is
 * reported as unknown rather than stopped: whether a oneshot or a disabled unit
 * is "stopped" is systemd's own state machine, and guessing it would put a wrong
 * badge on the picture.
 */
export function collectUnitProcesses(fsLib = fs) {
  const out = new Map()
  for (const pid of listPids()) {
    const cgroup = readText(`/proc/${pid}/cgroup`)
    if (!cgroup) continue
    const m = cgroup.match(/\/([A-Za-z0-9@._-]+\.service)/)
    if (!m) continue
    const name = m[1].replace(/\.service$/, '')
    out.set(name, (out.get(name) || 0) + 1)
  }
  return out
}

/** One service record per installed unit; a socket-owning unit is merged later. */
export function collectUnitServices(host, unitFiles = [], unitProcs = new Map()) {
  const out = []
  for (const file of unitFiles) {
    const name = path.basename(file).replace(/\.service$/, '')
    const procs = unitProcs.get(name) || 0
    out.push({
      id: `svc:${host.hostname}/${name}`,
      host: host.id,
      name,
      kind: 'systemd',
      state: procs ? 'running' : 'unknown',
      procs,
      source: 'unit file',
    })
  }
  return out
}

/* ------------------------------ root snapshot ------------------------------ */

/**
 * The facts an unprivileged scan cannot see, read from a file instead.
 *
 * `/proc/<pid>/fd` is root-only, so without privilege every root-owned listener
 * is an anonymous port. Rather than give this daemon root (or a sudo rule), a
 * root-owned timer writes three plain files to a world-readable directory and
 * this module only ever reads them:
 *
 *   ports.txt    `ss -lntpH` — every listening socket with its pid and process
 *   cgroup.txt   pid → systemd unit
 *   agents.json  each agent config's base URLs and model names, never a key
 *
 * Absent, stale or unreadable all mean the same thing: fall back to what an
 * ordinary user can see. The snapshot is an improvement, never a dependency.
 */
export const ROOT_FACTS_DIR = '/var/lib/depgraph'

/** `ss -lntpH` rows → one record per listening socket. */
export function parseSsListen(text) {
  const out = []
  for (const line of String(text || '').split('\n')) {
    if (!/^LISTEN\s/.test(line.trim())) continue
    const cols = line.trim().split(/\s+/)
    if (cols.length < 5) continue
    const local = cols[3]
    const port = Number((local.match(/:(\d{1,5})$/) || [])[1]) || 0
    if (!port) continue
    // `127.0.0.53%lo:53`, `[::]:25`, `*:80` — the port is what matters, the
    // address is kept only to say whether it is loopback-only
    const addr = local.replace(/:\d+$/, '').replace(/%\S+$/, '').replace(/^\[(.*)\]$/, '$1')
    let proc = ''
    let pid = 0
    const users = line.match(/users:\(\((.*)\)\)\s*$/)
    if (users) {
      const m = users[1].match(/"([^"]+)",pid=(\d+)/)
      if (m) { proc = m[1]; pid = Number(m[2]) }
    }
    out.push({ port, addr, pid, proc })
  }
  return out
}

/** `pid<TAB>unit` rows → pid → unit name. */
export function parseCgroupSnapshot(text) {
  const out = new Map()
  for (const line of String(text || '').split('\n')) {
    const m = line.trim().match(/^(\d{1,7})\t([A-Za-z0-9@._-]+)$/)
    if (m) out.set(Number(m[1]), m[2])
  }
  return out
}

/**
 * Read the snapshot, or nothing.
 *
 * An hour of staleness is the limit: older than that and the pid numbers may
 * point at processes that have already exited, which would attach a port to the
 * wrong unit — worse than saying "owner unknown".
 */
export function readRootFacts(dir = ROOT_FACTS_DIR, maxAgeMs = 3600 * 1000, now = Date.now()) {
  const safe = safePath(dir)
  if (!safe) return null
  const portsFile = path.join(safe, 'ports.txt')
  let st
  try { st = fs.statSync(portsFile) } catch { return null }
  if (!st.isFile()) return null
  const ageMs = now - st.mtimeMs
  if (ageMs > maxAgeMs) return null
  const rows = parseSsListen(readText(portsFile, 1024 * 1024))
  if (!rows.length) return null
  const byPid = parseCgroupSnapshot(readText(path.join(safe, 'cgroup.txt'), 512 * 1024))
  const owned = new Map()
  for (const row of rows) {
    const unit = row.pid ? (byPid.get(row.pid) || '') : ''
    const prev = owned.get(row.port)
    // one port opened by several processes (a prefork server): the unit that
    // owns one of them is better evidence than a bare process name
    if (!prev) owned.set(row.port, { pid: row.pid, proc: row.proc, unit })
    else if (prev.unit) continue
    else owned.set(row.port, { pid: row.pid, proc: row.proc, unit })
  }
  let agents = []
  try {
    const parsed = JSON.parse(readText(path.join(safe, 'agents.json'), 512 * 1024))
    if (Array.isArray(parsed)) agents = parsed
  } catch { agents = [] }
  return { ports: owned, agents, ageMs, dir: safe }
}

/** Give the snapshot's ownership to the ports the ordinary scan already found. */
export function applyRootFacts(ports = [], facts = null) {
  if (!facts?.ports?.size) return ports
  return ports.map(p => {
    const owned = facts.ports.get(p.port)
    if (!owned) return p
    const next = { ...p }
    if (owned.pid) next.pid = owned.pid
    if (owned.proc && !next.proc) next.proc = owned.proc
    if (owned.unit) {
      next.unit = owned.unit
      // a unit owns the socket, whatever runtime namespace it happens to sit in
      next.container = ''
    }
    return next
  })
}

/** Agents whose config lives somewhere this user cannot read, from the snapshot. */
export function mergeSnapshotAgents(agents = [], host, facts = null) {
  const out = new Map((agents || []).map(a => [a.id, a]))
  for (const s of facts?.agents || []) {
    const name = String(s?.name || '').trim()
    if (!name) continue
    const id = `agent:${host.hostname}/${name}`
    const urls = (Array.isArray(s.urls) ? s.urls : []).filter(u => /^https?:\/\//.test(String(u))).slice(0, 12)
    const models = (Array.isArray(s.models) ? s.models : []).slice(0, 20)
    const known = out.get(id)
    if (known) {
      known.baseUrls = [...new Set([...(known.baseUrls || []), ...urls])].slice(0, 12)
      known.models = [...new Set([...(known.models || []), ...models])].slice(0, 20)
      if (!known.configPath && s.file) known.configPath = s.file
      // the "binary only, no readable config" note described the pre-snapshot
      // state; the snapshot just supplied that config, so it would now be a lie.
      if (known.configPath) delete known.note
      known.via = 'root 快照'
      continue
    }
    out.set(id, {
      id,
      host: host.id,
      name,
      kind: name === 'dsh' ? 'platform' : 'cli',
      configPath: s.file || '',
      configPaths: s.file ? [s.file] : [],
      baseUrls: urls,
      models,
      installed: true,
      keyRef: null,
      via: 'root 快照',
    })
  }
  return [...out.values()]
}

/**
 * An agent whose config names no endpoint is not missing data.
 *
 * `codebuddy` keeps its service address inside the program or the environment;
 * its `settings.json` is a settings file, not a provider list. A node that shows
 * a config path and zero bindings reads like a failed scan, so say what it is
 * instead of leaving the two fields to argue with each other.
 */
export function annotateLocalOnlyAgents(agents = []) {
  return (agents || []).map(a => {
    if (!a.configPath) return a
    if ((a.baseUrls || []).length || (a.models || []).length) return a
    if (a.note) return a
    return { ...a, note: '配置里没有远端接入点：地址可能在程序内或环境变量里' }
  })
}

/* ------------------------------ containers ------------------------------ */

/**
 * Docker publishes a host port and forwards it into the container. That hop is
 * a proxy binding like any other, and without it every container collapses into
 * one anonymous "docker-proxy" service.
 *
 * Only PortBindings and Name are read from the container metadata; the env
 * block next to them is where the secrets live and is never looked at.
 */
export function parseDockerPortBindings(text) {
  const out = []
  let json
  try { json = JSON.parse(text) } catch { return out }
  const bindings = json?.HostConfig?.PortBindings || json?.PortBindings || {}
  if (!bindings || typeof bindings !== 'object') return out
  for (const [key, list] of Object.entries(bindings)) {
    const containerPort = Number(String(key).split('/')[0]) || 0
    for (const b of Array.isArray(list) ? list : []) {
      const hostPort = Number(b?.HostPort) || 0
      if (hostPort) out.push({ hostPort, containerPort })
    }
  }
  return out
}

export function parseDockerName(text) {
  try {
    const json = JSON.parse(text)
    return String(json?.Name || '').replace(/^\//, '')
  } catch {
    return ''
  }
}

/** pid → container id, straight from the cgroup docker puts every process in. */
export function containerPids(fsLib = fs) {
  const map = new Map()
  for (const pid of listPids()) {
    const cgroup = readText(`/proc/${pid}/cgroup`)
    if (!cgroup) continue
    const m = cgroup.match(/(?:docker[-/])([0-9a-f]{12,64})/)
    if (!m) continue
    const cid = m[1].slice(0, 12)
    if (!map.has(cid)) map.set(cid, [])
    map.get(cid).push(Number(pid))
  }
  return map
}

/**
 * Listening ports inside a container's own network namespace.
 *
 * `/proc/<pid>/net/tcp` is the view from that netns, and it is readable without
 * root — so a container's real ports are knowable even when /var/lib/docker is
 * not. Host-network containers share our namespace and are skipped here.
 */
export function containerListenPorts(pids = []) {
  const ports = new Set()
  for (const pid of pids.slice(0, 3)) {
    for (const f of [`/proc/${pid}/net/tcp`, `/proc/${pid}/net/tcp6`]) {
      for (const row of parseProcNet(readText(f))) ports.add(row.port)
    }
    if (ports.size) break
  }
  return [...ports].sort((a, b) => a - b)
}

export function collectContainers(fsLib = fs) {
  const pids = containerPids(fsLib)
  if (!pids.size) return []
  const out = []
  const metaRoot = safePath('/var/lib/docker/containers')
  let dirs = []
  if (metaRoot) {
    try { dirs = fsLib.readdirSync(metaRoot) } catch { dirs = [] }
  }
  for (const [cid, list] of pids) {
    const dir = dirs.find(d => d.startsWith(cid))
    let name = ''
    let published = []
    if (dir) {
      const base = safePath(path.join(metaRoot, dir))
      if (base) {
        name = parseDockerName(readText(path.join(base, 'config.v2.json'), 512 * 1024))
        published = parseDockerPortBindings(readText(path.join(base, 'hostconfig.json'), 512 * 1024))
      }
    }
    out.push({
      cid,
      name: name || '',
      containerId: cid,
      containerPorts: containerListenPorts(list),
      published,
      pids: list.length,
      metaReadable: !!name,
    })
  }
  return out.sort((a, b) => a.cid.localeCompare(b.cid))
}

/* ------------------------------ configs ------------------------------ */

/** Minimal TOML reader for frpc style files: [[proxies]] blocks with scalar keys. */
export function parseFrpcToml(text) {
  const proxies = []
  let cur = null
  let inProxies = false
  for (const rawLine of String(text).split('\n')) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    if (/^\[\[proxies\]\]$/.test(line)) {
      if (cur) proxies.push(cur)
      cur = { domains: [] }
      inProxies = true
      continue
    }
    if (/^\[[^[]/.test(line)) {
      if (cur) proxies.push(cur)
      cur = null
      inProxies = false
      continue
    }
    if (!inProxies || !cur) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
    if (value.startsWith('[') && value.endsWith(']')) {
      value = value.slice(1, -1).split(',').map(s => s.trim().replace(/^"|"$/g, '')).filter(Boolean)
    }
    if (key === 'customDomains' || key === 'subdomain') {
      cur.domains = cur.domains || []
      if (Array.isArray(value)) cur.domains.push(...value)
      else cur.domains.push(value)
      continue
    }
    cur[key] = value
  }
  if (cur) proxies.push(cur)
  return proxies
}

/**
 * The frps endpoint a frpc dials. This is the one cross-machine fact a tunnel
 * file states outright: "this tunnel dies with that relay host", so it is worth
 * reading even though the rest of the file is about local ports.
 */
export function parseFrpcServer(text) {
  const src = String(text || '')
  const addr = (src.match(/^\s*serverAddr\s*=\s*"([^"]+)"/m) || src.match(/^\s*serverAddr\s*=\s*([^\s#]+)/m) || [])[1] || ''
  const port = Number((src.match(/^\s*serverPort\s*=\s*(\d+)/m) || [])[1]) || 0
  return { addr, port }
}

export function collectTunnels(host, extraPaths = []) {
  const files = ['/etc/frpc.toml', ...extraPaths].map(safePath).filter(p => p && fs.existsSync(p))
  const out = []
  for (const file of files) {
    const text = readText(file)
    const server = parseFrpcServer(text)
    for (const p of parseFrpcToml(text)) {
      const name = p.name || `${p.type || 'tcp'}-${p.localPort || p.remotePort || '?'}`
      out.push({
        id: `tunnel:${host.hostname}/${name}`,
        host: host.id,
        name,
        type: p.type || 'tcp',
        localIP: p.localIP || '127.0.0.1',
        localPort: Number(p.localPort) || 0,
        remotePort: Number(p.remotePort) || 0,
        domains: (p.domains || []).filter(Boolean),
        serverAddr: server.addr,
        serverPort: server.port,
        source: file,
      })
    }
  }
  return out
}

/** ~/.ssh/config → the addresses the sandbox knows how to reach. */
export function parseSshConfig(text) {
  const hosts = []
  let cur = null
  for (const rawLine of String(text).split('\n')) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    const m = line.match(/^(\w+)\s+(.+)$/)
    if (!m) continue
    const key = m[1].toLowerCase()
    const value = m[2].trim()
    if (key === 'host') {
      const alias = value.split(/\s+/)[0]
      cur = alias && alias !== '*' ? { alias, hostname: '', port: 22 } : null
      if (cur) hosts.push(cur)
      continue
    }
    if (!cur) continue
    if (key === 'hostname') cur.hostname = value
    else if (key === 'port') cur.port = Number(value) || 22
  }
  return hosts.filter(h => h.hostname)
}

/**
 * Which ssh config decides who is a remote host.
 *
 * An explicit path wins over `~/.ssh/config`: an operator who keeps the
 * authoritative copy somewhere else (an ops folder on the desktop, say) does not
 * want a stale default quietly deciding which machines are in the graph.
 *
 * A missing default file is normal and stays silent. A missing *explicit* file is
 * a configuration mistake and throws: falling back would produce an empty host
 * list with no explanation, which reads exactly like "the fleet is empty".
 */
export function pickSshConfig(explicit, home = HOME) {
  const wanted = explicit ? String(explicit) : path.join(home, '.ssh', 'config')
  const full = safePath(wanted)
  if (!full) {
    if (explicit) throw new Error(`不在可读范围内：${wanted}`)
    return ''
  }
  if (!explicit) return fs.existsSync(full) ? full : ''
  const st = fs.statSync(full)
  if (!st.isFile()) throw new Error(`不是文件：${full}`)
  return full
}

/**
 * Where each agent keeps its config, relative to the scan user's home.
 *
 * Several agents have more than one file and more than one historical path; the
 * list is a candidate set, not a claim - a file that is not there is skipped. The
 * binding facts of entries sharing a name are merged into one node, because one
 * agent with two config files is still one agent.
 */
export const AGENT_CONFIGS = [
  { name: 'codex', kind: 'cli', file: '.codex/config.toml' },
  { name: 'opencode', kind: 'cli', file: '.config/opencode/opencode.json' },
  { name: 'opencode', kind: 'cli', file: '.config/opencode/config.json' },
  { name: 'codebuddy', kind: 'cli', file: '.codebuddy/config.json' },
  { name: 'codebuddy', kind: 'cli', file: '.codebuddy/settings.json' },
  { name: 'codebuddy-state', kind: 'cli', file: '.codebuddy/user-state.json' },
  { name: 'zcode', kind: 'cli', file: '.zcode/cli/config.json' },
  { name: 'zcode-mcp', kind: 'mcp-list', file: '.zcode/cli/mcp.json' },
  { name: 'claude', kind: 'cli', file: '.claude/settings.json' },
  { name: 'gemini', kind: 'cli', file: '.gemini/settings.json' },
  { name: 'qwen', kind: 'cli', file: '.qwen/settings.json' },
  { name: 'aider', kind: 'cli', file: '.aider.conf.yml' },
  { name: 'goose', kind: 'cli', file: '.config/goose/config.yaml' },
  { name: 'dsh', kind: 'platform', file: '.dsh/profiles/web/cordis.patch.yml' },
]

/**
 * Agent CLIs themselves. A config file is only half the fact: an agent can be
 * installed for every user on the machine while its config sits in a home
 * directory this scan cannot read, and then the agent disappears from the
 * picture even though `which codex` answers. The program on disk is the part
 * that is always visible.
 */
export const AGENT_BINARIES = [
  'codex', 'opencode', 'codebuddy', 'claude', 'gemini', 'qwen', 'aider',
  'goose', 'crush', 'amp', 'cursor-agent', 'zcode', 'dsh', 'hermes',
]

/** Pull base URLs and model ids out of an agent config; key-shaped values are dropped. */
export function extractBinding(text) {
  const urls = new Set()
  const models = new Set()
  for (const m of String(text).matchAll(/https?:\/\/[^\s"'`,)}\]]+/g)) {
    const clean = m[0].replace(/[.,;]+$/, '')
    if (looksSecret(clean)) continue
    const safe = sanitizeUrl(clean)
    if (safe) urls.add(safe)
  }
  for (const m of String(text).matchAll(/(?:model|models)\s*[:=]\s*["']?([A-Za-z0-9._/-]{3,60})/gi)) models.add(m[1])
  for (const m of String(text).matchAll(/"([a-z0-9-]+\/[a-z0-9.\-]+)"/gi)) {
    if (!looksSecret(m[1])) models.add(m[1])
  }
  return { urls: [...urls].slice(0, 12), models: [...models].slice(0, 20) }
}

export function collectAgents(host, extraConfigs = []) {
  const out = new Map()
  for (const entry of [...AGENT_CONFIGS, ...extraConfigs]) {
    const full = safePath(path.isAbsolute(entry.file) ? entry.file : path.join(HOME, entry.file))
    if (!full) continue
    let st
    try { st = fs.statSync(full) } catch { continue }
    if (!st.isFile() || st.size > 512 * 1024) continue
    const id = `agent:${host.hostname}/${entry.name}`
    const binding = extractBinding(readText(full, 512 * 1024))
    const shown = full.replace(HOME, '~')
    const known = out.get(id)
    if (!known) {
      out.set(id, {
        id,
        host: host.id,
        name: entry.name,
        kind: entry.kind,
        configPath: shown,
        configPaths: [shown],
        baseUrls: binding.urls,
        models: binding.models,
        keyRef: { path: shown, size: st.size, mtime: Math.round(st.mtimeMs / 1000) },
      })
      continue
    }
    // A second file for the same agent: union the facts, do not fork the node.
    known.configPaths.push(shown)
    known.baseUrls = [...new Set([...known.baseUrls, ...binding.urls])].slice(0, 12)
    known.models = [...new Set([...known.models, ...binding.models])].slice(0, 20)
    if (!known.baseUrls.length && binding.urls.length) known.configPath = shown
  }
  return [...out.values()]
}

/** The agent programs installed on this machine, wherever they are on PATH. */
export function collectAgentBinaries(host, extraDirs = [], deps = {}) {
  const fsLib = deps.fs || fs
  const pathEnv = String(deps.pathEnv ?? process.env.PATH ?? '')
  const dirs = [...new Set([
    ...pathEnv.split(path.delimiter),
    ...(extraDirs || []),
    '/usr/local/bin', '/usr/bin', '/opt/homebrew/bin',
    path.join(HOME, '.local/bin'), path.join(HOME, '.npm-global/bin'),
  ].filter(Boolean))]
  const out = []
  for (const name of AGENT_BINARIES) {
    for (const dir of dirs) {
      const full = safePath(path.join(dir, name))
      if (!full) continue
      let st
      try { st = fsLib.statSync(full) } catch { continue }
      if (!st.isFile()) continue
      out.push({ id: `agent:${host.hostname}/${name}`, host: host.id, name, kind: 'cli', binary: full })
      break
    }
  }
  return out
}

/**
 * One node per agent: a configured one keeps its bindings and gains its binary,
 * a bare binary becomes a node that says so. Without this the picture answers
 * "what is configured for this user" and silently drops every agent installed
 * machine-wide - which is most of them on a machine where the agents run as root.
 */
export function mergeAgentBinaries(agents = [], binaries = []) {
  const out = new Map(agents.map(a => [a.id, a]))
  for (const b of binaries) {
    const known = out.get(b.id)
    if (known) {
      known.binary = b.binary
      known.installed = true
      continue
    }
    out.set(b.id, {
      id: b.id,
      host: b.host,
      name: b.name,
      kind: b.kind,
      binary: b.binary,
      installed: true,
      configPath: '',
      configPaths: [],
      baseUrls: [],
      models: [],
      keyRef: null,
      note: '只找到程序本体，配置文件不在当前用户可读的目录里',
    })
  }
  return [...out.values()]
}

/* ------------------------------ nginx ------------------------------ */

export const NGINX_DIRS = ['/etc/nginx/sites-enabled', '/etc/nginx/conf.d']
export const NGINX_MAIN = '/etc/nginx/nginx.conf'
// An empty nginxDirs means "use the defaults": [] is truthy, so a bare `||`
// never falls back and the nginx vhosts silently stop being collected.
export function nginxDirsOrDefault(dirs) {
  return dirs && dirs.length ? dirs : NGINX_DIRS
}

/** `host:port`, `host`, `[::1]:80`; anything unix-socket-ish is not a TCP target. */
export function splitHostPort(raw) {
  const s = String(raw || '').trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/[/?#].*$/, '')
  if (!s || /^unix:/i.test(s)) return null
  const v6 = s.match(/^\[([^\]]+)\](?::(\d+))?$/)
  if (v6) return { host: v6[1], port: Number(v6[2]) || 80 }
  const m = s.match(/^([^:]+)(?::(\d+))?$/)
  if (!m) return null
  return { host: m[1], port: Number(m[2]) || 80 }
}

/**
 * `upstream api { server 127.0.0.1:49823; }` → `{ api: [{host, port}] }`.
 *
 * The name is the whole problem: `proxy_pass http://api;` says nothing until the
 * group is resolved, which is why a vhost used to look like it pointed at port
 * 80 instead of the service actually behind it.
 */
export function parseNginxUpstreams(text) {
  const out = {}
  for (const m of String(text || '').matchAll(/upstream\s+([A-Za-z0-9_.-]+)\s*\{([\s\S]*?)\}/g)) {
    const members = []
    for (const s of m[2].matchAll(/\bserver\s+([^\s;]+)([^;]*);/g)) {
      const hp = splitHostPort(s[1])
      if (hp) members.push(hp)
    }
    if (members.length) out[m[1]] = members
  }
  return out
}

/**
 * Server blocks with their listen ports, names and resolved proxy targets.
 * Nested `location { ... }` blocks are one level deep, which is all this needs.
 */
export function parseNginxServers(text, upstreams = {}) {
  const out = []
  for (const m of String(text || '').matchAll(/(^|[^\w])server\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
    const body = m[2]
    const names = ((body.match(/server_name\s+([^;]+);/) || [, ''])[1] || '')
      .split(/\s+/).filter(n => n && n !== '_')
    const listens = [...body.matchAll(/\blisten\s+([^\s;]+)/g)]
      .map(x => Number(String(x[1]).split(':').pop()) || 0)
      .filter(Boolean)
    const targets = []
    const seen = new Set()
    for (const pm of body.matchAll(/proxy_pass\s+([^;]+);/g)) {
      const raw = pm[1].trim()
      // Keep the location path: `…/api` and `…/` are different routes, and the
      // domain edge is easier to trust when it shows what was actually written.
      const pathPart = (raw.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/.*)$/i) || [])[1] || ''
      const groupName = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#].*$/, '').split(':')[0]
      const group = upstreams[groupName]
      if (group) {
        for (const g of group) {
          const key = `${g.host}:${g.port}${pathPart}`
          if (seen.has(key)) continue
          seen.add(key)
          targets.push({ host: g.host, port: g.port, path: pathPart, via: `nginx upstream ${groupName}` })
        }
        continue
      }
      const hp = splitHostPort(raw)
      if (!hp) continue
      const key = `${hp.host}:${hp.port}${pathPart}`
      if (seen.has(key)) continue
      seen.add(key)
      targets.push({ ...hp, path: pathPart, via: 'nginx proxy_pass' })
    }
    if (!names.length && !listens.length) continue
    // The document root, only when it is declared by the server itself: a `root`
    // inside `location = /sw.js` is one file route, not where the site lives.
    const flat = body.replace(/\{[^{}]*\}/g, '{}')
    const root = ((flat.match(/\broot\s+([^;]+);/) || [])[1] || '').trim()
    out.push({ names, listens, targets, root })
  }
  return out
}

/** nginx vhosts → domain entities with their (upstream-resolved) target. */
export function parseNginxConf(text) {
  const domains = []
  for (const s of parseNginxServers(text, parseNginxUpstreams(text))) {
    for (const name of s.names) {
      // A trailing slash is decoration, not meaning: normalise it away so the
      // same route written two ways stays one edge.
      domains.push({
        fqdn: name,
        targets: s.targets.map(x => `http://${x.host}:${x.port}${(x.path && x.path !== '/' ? x.path.replace(/\/+$/, '') : '')}`),
        listens: s.listens.map(String),
        ...(s.root ? { root: s.root } : {}),
      })
    }
  }
  return domains
}

/** Every nginx file we may read, main config included. */
export function nginxFiles(dirs = NGINX_DIRS, fsLib = fs, extraRoots = dirs) {
  const out = []
  const main = safePath(NGINX_MAIN)
  if (main) {
    try { if (fsLib.statSync(main).isFile()) out.push(main) } catch { /* absent */ }
  }
  for (const rawDir of dirs) {
    const dir = safePath(rawDir, extraRoots)
    if (!dir) continue
    let files = []
    try { files = fsLib.readdirSync(dir) } catch { continue }
    for (const f of files) {
      const full = safePath(path.join(dir, f), extraRoots)
      if (!full || out.includes(full)) continue
      try { if (!fsLib.statSync(full).isFile()) continue } catch { continue }
      out.push(full)
    }
  }
  return out
}

export function collectDomains(host, dirs = NGINX_DIRS) {
  // One vhost commonly appears twice (a :80 redirect and a :443 site sharing the
  // same server_name). They are one domain to the graph, so merge them here
  // instead of shipping duplicate rows into state.json.
  const byFqdn = new Map()
  const roots = Array.isArray(dirs) ? dirs : []
  for (const full of nginxFiles(dirs, fs, roots)) {
    let st
    try { st = fs.statSync(full) } catch { continue }
    if (st.size > 256 * 1024) continue
    for (const d of parseNginxConf(readText(full, 256 * 1024, roots))) {
      const cur = byFqdn.get(d.fqdn)
      if (!cur) {
        byFqdn.set(d.fqdn, {
          id: `domain:${d.fqdn}`,
          fqdn: d.fqdn,
          host: host.id,
          source: full,
          targets: [...d.targets],
          listens: [...d.listens],
          ...(d.root ? { root: d.root } : {}),
        })
        continue
      }
      for (const t of d.targets) if (!cur.targets.includes(t)) cur.targets.push(t)
      for (const l of d.listens) if (!cur.listens.includes(l)) cur.listens.push(l)
      if (d.root && !cur.root) cur.root = d.root
    }
  }
  return [...byFqdn.values()]
}

/**
 * nginx as a proxy: front door `listen 443` → the service behind proxy_pass.
 *
 * This is the hop that makes a reverse-proxy machine legible: without it every
 * site looks directly attached to a port, and "who breaks if the app moves"
 * has no answer.
 */
export function collectNginxProxies(host, dirs = NGINX_DIRS) {
  const out = []
  const seen = new Set()
  const roots = Array.isArray(dirs) ? dirs : []
  for (const full of nginxFiles(dirs, fs, roots)) {
    let st
    try { st = fs.statSync(full) } catch { continue }
    if (st.size > 512 * 1024) continue
    const text = readText(full, 256 * 1024, roots)
    for (const srv of parseNginxServers(text, parseNginxUpstreams(text))) {
      if (!srv.targets.length) continue
      const fronts = srv.listens.length ? srv.listens : [0]
      for (const front of fronts) {
        for (const t of srv.targets) {
          const key = `${front}|${t.host}:${t.port}`
          if (seen.has(key)) continue
          seen.add(key)
          out.push({
            id: `proxy:${host.hostname}/nginx-${front}-${t.port}`,
            host: host.id,
            name: `nginx :${front || '?'} → ${t.host}:${t.port}`,
            targetHost: t.host,
            targetPort: t.port,
            frontPort: Number(front) || 0,
            via: t.via,
            source: full,
          })
        }
      }
    }
  }
  return out
}


/* ------------------------------ certs / runtimes ------------------------------ */

/**
 * Proxy bindings: a process that listens on one port and forwards to another.
 *
 * The gate is the archetype — it owns :3080 and proxies to the real app on
 * :3081. Without this the upstream app looks like it has no downstream at all,
 * which is exactly the blind spot this graph is supposed to remove.
 *
 * Discovery is generic: read the systemd units, take their WorkingDirectory,
 * and look for a proxy target inside the unit file or the config next to it.
 * Nothing is hardcoded to one machine.
 */
export function parseProxyTarget(text) {
  const out = []
  const seen = new Set()
  const push = (host, port, via) => {
    if (!host || !port) return
    const key = `${host}:${port}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ host, port: Number(port), via })
  }
  const src = String(text || '')
  const jsonUp = src.match(/"upstreamHost"\s*:\s*"([^"]+)"[\s\S]{0,300}?"upstreamPort"\s*:\s*(\d+)/i)
  if (jsonUp) push(jsonUp[1], jsonUp[2], 'config json')
  const jsonRev = src.match(/"upstreamPort"\s*:\s*(\d+)[\s\S]{0,300}?"upstreamHost"\s*:\s*"([^"]+)"/i)
  if (jsonRev) push(jsonRev[2], jsonRev[1], 'config json')
  for (const m of src.matchAll(/(?:proxy|upstream|target|forward)\w*\s*[:=]\s*['"`]((?:https?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\]):(\d{2,5}))['"`]/gi)) {
    const url = m[1]
    const port = m[2]
    const h = url.replace(/^https?:\/\//, '').replace(/:\d+$/, '')
    push(h, port, 'source literal')
  }
  return out
}

/** The port a proxy listens on, when the config states it. */
export function parseListenPort(text) {
  const src = String(text || '')
  const m = src.match(/"listenPort"\s*:\s*(\d+)/i)
  return m ? Number(m[1]) : 0
}

/** Unit files we are allowed to read, with their WorkingDirectory. */
export function parseUnitWorkingDir(text) {
  const m = String(text || '').match(/^\s*WorkingDirectory=("?)(.+?)\1\s*$/mi)
  return m ? m[2] : ''
}

/** The systemd units installed on this machine. */
export function listUnitFiles(fsLib = fs) {
  const out = []
  for (const dir of ['/etc/systemd/system', '/lib/systemd/system', '/usr/lib/systemd/system']) {
    const safe = safePath(dir)
    if (!safe) continue
    let names = []
    try { names = fsLib.readdirSync(safe) } catch { continue }
    for (const n of names) {
      if (!n.endsWith('.service')) continue
      out.push(path.join(safe, n))
    }
  }
  return out
}

/**
 * Find "this process forwards to that port" facts.
 *
 * @param {object} host
 * @param {string[]} unitFiles - systemd unit files to inspect
 * @param {object} deps - injectable fs for tests
 */
export function collectProxyBindings(host, unitFiles = [], deps = {}) {
  const fsLib = deps.fs || fs
  const out = []
  const seen = new Set()
  const record = (label, target, via, source, frontPort) => {
    const key = `${label}|${target.host}:${target.port}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      id: `proxy:${host.hostname}/${label}:${target.port}`,
      host: host.id,
      name: `${label} → ${target.host}:${target.port}`,
      targetHost: target.host,
      targetPort: target.port,
      frontPort: Number(frontPort) || 0,
      via,
      source,
    })
  }
  const scanDir = (dir, label, frontPort) => {
    const safe = safePath(dir)
    if (!safe) return
    let names = []
    try { names = fsLib.readdirSync(safe) } catch { return }
    for (const f of names) {
      if (!/\.(json|js|cjs|mjs|toml|ya?ml)$/i.test(f)) continue
      const full = safePath(path.join(safe, f))
      if (!full) continue
      let st
      try { st = fsLib.statSync(full) } catch { continue }
      if (!st.isFile() || st.size > 512 * 1024) continue
      const body = readText(full)
      // A config that states its own listen port is the front door.
      const listen = parseListenPort(body) || frontPort
      for (const t of parseProxyTarget(body)) {
        record(label, t, t.via, full, listen)
      }
    }
  }
  for (const file of unitFiles) {
    const full = safePath(file)
    if (!full) continue
    let st
    try { st = fsLib.statSync(full) } catch { continue }
    if (!st.isFile() || st.size > 128 * 1024) continue
    const label = path.basename(full).replace(/\.service$/, '')
    const text = readText(full)
    // The unit's own listen port is the front door of the proxy.
    const frontPort = Number((text.match(/^\s*(?:--)?listen(?:Port)?[= ]\s*"?(\d{2,5})"?/mi) || [])[1]) || 0
    for (const t of parseProxyTarget(text)) {
      record(label, t, t.via, full, frontPort)
    }
    const wd = parseUnitWorkingDir(text)
    if (wd) scanDir(wd, label, frontPort)
  }
  return out
}


/** Parse a PEM certificate's expiry with node:crypto (no external binary). */
export function certExpiryDays(pem, now = Date.now()) {
  try {
    const cert = new crypto.X509Certificate(pem)
    const end = Date.parse(cert.validTo)
    if (Number.isNaN(end)) return null
    return Math.round((end - now) / 86400000)
  } catch {
    return null
  }
}

/** A cert file's name as a node name: the domain, without the usual suffixes. */
export function certName(file) {
  return path.basename(String(file))
    .replace(/\.(pem|crt|cer|key)$/i, '')
    .replace(/_ecc$/, '')
}

/**
 * Files that hold a certificate and nothing else.
 *
 * Deliberately anchored on the whole basename for the `.pem` forms: a private
 * key is `privkey.pem` and looks exactly like `cert.pem` to a loose pattern, and
 * key material must never be opened, let alone leave a machine.
 */
const CERT_FILE_RE = /(?:\.crt|\.cer)$|^(?:cert|fullchain)\.pem$/i

/** `…/live/<site>/cert.pem`, `…/.acme.sh/<site>[_ecc]/fullchain.cer`. */
const CERT_SITE_DIR_RE = /(?:^|\/)(?:\.acme\.sh|live)\/([^/]+)\/(?:cert|fullchain)\.[a-z]+$/i

/**
 * The name a certificate file should carry in the graph.
 *
 * Two layouts, because both are common and the second one is where most of this
 * fleet keeps them: one directory per site (letsencrypt, acme.sh), where the file
 * is always `cert.*`/`fullchain.*` and only the directory names the site, and a
 * flat directory of files named after the site next to nginx. A `cert.pem` in a
 * flat directory therefore names nothing, and is not made into a node.
 */
export function certNodeName(file) {
  const full = String(file || '')
  const base = path.basename(full)
  if (!CERT_FILE_RE.test(base)) return ''
  const site = full.match(CERT_SITE_DIR_RE)
  if (site) return site[1].replace(/_ecc$/, '')
  // `cert.pem`/`fullchain.pem` name a file, not a site: without the directory
  // there is nothing to call this node.
  if (/^(?:cert|fullchain)\./i.test(base)) return ''
  return certName(full)
}

/** Every certificate on this machine that the graph can date. */
export function collectCerts(host, now = Date.now()) {
  const out = []
  const seen = new Set()
  const add = (file, text) => {
    const name = certNodeName(file)
    const key = name.toLowerCase()
    if (!name || seen.has(key)) return
    seen.add(key)
    out.push({
      // Host in the id: the same domain can be issued on two machines, and those
      // are two files with two expiry dates, not one node.
      id: `cert:${host.hostname}/${name}`,
      host: host.id,
      name,
      path: String(file).replace(HOME, '~'),
      expiresInDays: certExpiryDays(text, now),
    })
  }

  const files = []
  const dirRoots = [path.join(HOME, '.acme.sh'), '/etc/letsencrypt/live'].map(safePath).filter(Boolean)
  for (const root of dirRoots) {
    let entries = []
    try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const dir = safePath(path.join(root, e.name))
      if (!dir) continue
      let cands = []
      try { cands = fs.readdirSync(dir).filter(f => CERT_FILE_RE.test(f)) } catch { continue }
      // cert.pem before fullchain.pem: the leaf carries the expiry, the chain
      // adds nothing the graph wants.
      cands.sort((a, b) => (a === 'cert.pem' ? -1 : b === 'cert.pem' ? 1 : 0))
      for (const f of cands) files.push(path.join(dir, f))
    }
  }

  for (const root of ['/etc/nginx/ssl', '/etc/nginx/cert'].map(safePath).filter(Boolean)) {
    let list = []
    try { list = fs.readdirSync(root).filter(f => CERT_FILE_RE.test(f)) } catch { continue }
    for (const f of list) files.push(path.join(root, f))
  }

  for (const file of files) {
    const full = safePath(file)
    if (!full) continue
    add(full, readText(full, 128 * 1024))
  }
  return out
}

/** Runtime versions without running anything: the live node, plus versioned install dirs. */
export function collectRuntimes(host) {
  const out = [{ host: host.id, name: 'node', version: process.versions.node }]
  const probes = [
    ['/usr/local', /^node-v?(\d+\.\d+\.\d+)/, 'node-dir'],
    ['/usr/local', /^go(\d+\.\d+(\.\d+)?)/, 'go-dir'],
    ['/usr/bin', /^python3\.(\d+)$/, 'python'],
  ]
  for (const [root, re, label] of probes) {
    const dir = safePath(root)
    if (!dir) continue
    let names = []
    try { names = fs.readdirSync(dir) } catch { continue }
    for (const name of names) {
      if (!re.test(name)) continue
      const version = label === 'python' ? name.replace('python', '') : name
      if (out.some(r => r.name === label && r.version === version)) continue
      out.push({ host: host.id, name: label, version })
      break
    }
  }
  return out
}

/** Key material: metadata only, never content. */
export function collectKeyRefs(host) {
  const out = []
  const candidates = [path.join(HOME, '.ssh'), path.join(HOME, '.acme.sh'), path.join(HOME, '.dsh')]
  for (const rawDir of candidates) {
    const dir = safePath(rawDir)
    if (!dir) continue
    let files = []
    try { files = fs.readdirSync(dir) } catch { continue }
    for (const f of files) {
      if (!/^(id_|.*\.env$|.*credentials.*|.*secret.*|gate\.config\.json$)/i.test(f)) continue
      const full = safePath(path.join(dir, f))
      if (!full) continue
      try {
        const st = fs.statSync(full)
        if (!st.isFile()) continue
        out.push({
          id: `keyref:${host.hostname}/${f}`,
          host: host.id,
          name: f,
          path: full.replace(HOME, '~'),
          size: st.size,
          mtime: Math.round(st.mtimeMs / 1000),
        })
      } catch { /* ignore */ }
    }
  }
  return out
}

/* ------------------------------ reachability ------------------------------ */

/** TCP connect probe: is host:port answering at all? No credentials involved. */
export function probeTcp(host, port, timeout = 1200) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port, timeout })
    const done = ok => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(ok)
    }
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

export async function collectReachability(sshHosts = [], probe = probeTcp) {
  // Probes run together: with a 1.2s timeout each, probing a dozen hosts one by
  // one would make the whole scan feel broken.
  return Promise.all(sshHosts.map(async h => {
    let ok = false
    try { ok = await probe(h.hostname, h.port || 22) } catch { ok = false }
    return {
      alias: h.alias,
      host: h.hostname,
      port: h.port || 22,
      reachable: ok,
      // carried through to the graph: an intermittent host that does not answer
      // is behaving normally, and nothing downstream may call that a fault
      ...(h.intermittent ? { intermittent: true } : {}),
      ...(h.note ? { note: h.note } : {}),
      // a host we only know by address has no ssh alias to log in with, so it is
      // never part of the scan-coverage question
      ...(h.fromProfile ? { fromProfile: true } : {}),
    }
  }))
}

/**
 * Fold the operator's per-host config into the discovered host list.
 *
 * Two jobs in one place: annotate a host that the ssh list already has, and add
 * one that it does not. The second matters for a machine that cannot be scanned
 * at all (a Windows desktop with no sshd) but still has real relationships — it
 * belongs in the graph, it just cannot be read.
 */
export function mergeHostProfiles(sshHosts = [], profiles = {}) {
  const list = sshHosts.map(h => ({ ...h }))
  const byAlias = new Map(list.map(h => [String(h.alias || '').toLowerCase(), h]))
  for (const [alias, profile] of Object.entries(profiles || {})) {
    if (!alias || !profile || typeof profile !== 'object') continue
    const key = alias.toLowerCase()
    const known = byAlias.get(key)
    if (known) {
      if (profile.intermittent) known.intermittent = true
      if (profile.note) known.note = String(profile.note)
      continue
    }
    const hostname = profile.addr || profile.hostname || ''
    // no address means there is nothing to probe and nothing to point at
    if (!hostname) continue
    const entry = {
      alias,
      hostname: String(hostname),
      port: Number(profile.port) || 22,
      fromProfile: true,
    }
    if (profile.intermittent) entry.intermittent = true
    if (profile.note) entry.note = String(profile.note)
    list.push(entry)
    byAlias.set(key, entry)
  }
  return list
}

/* ------------------------------ entry ------------------------------ */

export async function scanLocal(options = {}, deps = {}) {
  const warnings = []
  const host = collectHost()
  host.alias = options.alias || host.hostname

  let containers = []
  try { containers = collectContainers(deps.fs || fs) } catch (error) {
    warnings.push(`containers: ${error instanceof Error ? error.message : String(error)}`)
  }
  let ports = []
  try { ports = collectPorts(host, deps.fs || fs) } catch (error) {
    warnings.push(`ports: ${error instanceof Error ? error.message : String(error)}`)
  }
  // Root's view of the same sockets, from the world-readable snapshot if a root
  // timer is keeping one. Without it every root listener stays anonymous.
  let rootFacts = null
  try { rootFacts = readRootFacts(deps.rootFactsDir || ROOT_FACTS_DIR) } catch { rootFacts = null }
  if (rootFacts) {
    ports = applyRootFacts(ports, rootFacts)
    if (rootFacts.ageMs > 15 * 60 * 1000) {
      warnings.push(`root 快照 ${Math.round(rootFacts.ageMs / 60000)} 分钟未刷新，端口归属可能过期`)
    }
  }
  let services = deriveServices(host, ports, containers)
  // The rest of the operator's units: no socket, still a service. A unit that
  // does own a socket is already above and keeps its state.
  try {
    const unitServices = collectUnitServices(
      host, listLocalUnitFiles(deps.fs || fs), collectUnitProcesses(deps.fs || fs),
    )
    const byId = new Map(services.map(s => [s.id, s]))
    for (const u of unitServices) {
      const known = byId.get(u.id)
      if (!known) { byId.set(u.id, u); continue }
      if (u.state === 'running') known.state = 'running'
      known.procs = u.procs
    }
    services = [...byId.values()]
  } catch (error) {
    warnings.push(`units: ${error instanceof Error ? error.message : String(error)}`)
  }

  let tunnels = []
  try { tunnels = collectTunnels(host, options.tunnelFiles || []) } catch (error) {
    warnings.push(`tunnels: ${error instanceof Error ? error.message : String(error)}`)
  }
  let agents = []
  try {
    agents = annotateLocalOnlyAgents(mergeSnapshotAgents(
      mergeAgentBinaries(
        collectAgents(host, options.agentConfigs || []),
        collectAgentBinaries(host, options.agentPaths || []),
      ),
      host,
      rootFacts,
    ))
  } catch (error) {
    warnings.push(`agents: ${error instanceof Error ? error.message : String(error)}`)
  }
  let domains = []
  try { domains = collectDomains(host, nginxDirsOrDefault(options.nginxDirs)) } catch (error) {
    warnings.push(`domains: ${error instanceof Error ? error.message : String(error)}`)
  }
  let certs = []
  try { certs = collectCerts(host) } catch (error) {
    warnings.push(`certs: ${error instanceof Error ? error.message : String(error)}`)
  }
  let keyRefs = []
  try { keyRefs = collectKeyRefs(host) } catch (error) {
    warnings.push(`keyRefs: ${error instanceof Error ? error.message : String(error)}`)
  }
  let proxies = []
  try {
    proxies = collectProxyBindings(host, listUnitFiles(deps.fs || fs), { fs: deps.fs || fs })
  } catch (error) {
    warnings.push(`proxies: ${error instanceof Error ? error.message : String(error)}`)
  }
  let nginxProxies = []
  try {
    nginxProxies = collectNginxProxies(host, nginxDirsOrDefault(options.nginxDirs))
  } catch (error) {
    warnings.push(`nginx proxies: ${error instanceof Error ? error.message : String(error)}`)
  }

  let sshHosts = []
  let sshConfig = ''
  try {
    sshConfig = pickSshConfig(options.sshConfig)
    if (sshConfig) sshHosts = parseSshConfig(readText(sshConfig))
  } catch (error) {
    // an explicit file that cannot be read is a real problem, not a detail
    warnings.push(`ssh config: ${error instanceof Error ? error.message : String(error)}`)
  }
  sshHosts = mergeHostProfiles(sshHosts, options.hostProfiles)
  let reachability = []
  if (options.probeRemotes !== false && sshHosts.length) {
    try {
      reachability = await collectReachability(sshHosts, deps.probe || probeTcp)
    } catch (error) {
      warnings.push(`reachability: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    version: 1,
    scannedAt: Date.now(),
    host,
    ports,
    containers,
    services,
    tunnels,
    agents,
    domains,
    certs,
    keyRefs,
    proxies: [...proxies, ...nginxProxies],
    runtimes: collectRuntimes(host),
    sshHosts,
    sshConfig,
    reachability,
    warnings,
  }
}
