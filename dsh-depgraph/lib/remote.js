/**
 * Remote scanning: the same facts, read from another machine.
 *
 * Why this exists: a tunnel or a vhost can only describe the machine it lives
 * on. Everything on the far side used to be a declared guess. With a login that
 * already works (the operator's ~/.ssh/config), the far side can be scanned the
 * same way this one is, and the cross-machine chain becomes real edges.
 *
 * Safety rules, in order of importance:
 *
 *   1. No secret ever passes through here. The ssh client reads the operator's
 *      own key material; this module never opens, copies or inspects a key file,
 *      and it never sees a password. `BatchMode=yes` guarantees a dead key fails
 *      instead of prompting.
 *   2. No interpolation into a shell. `alias` is validated against a strict
 *      pattern and passed as its own argv element; the remote command is a
 *      module-level constant with no arguments spliced into it.
 *   3. A machine that is off is normal, not an error. Every failure is recorded
 *      with a reason and the scan continues - the fleet here has more dead
 *      hosts than live ones.
 */
import { execFile } from 'node:child_process'
import {
  parseProcNet, deriveServices, parseFrpcToml, parseFrpcServer, parseNginxConf,
  parseNginxServers, parseNginxUpstreams, parseOsRelease, parseUnitWorkingDir,
  certNodeName, certExpiryDays,
} from './collect.js'

/** Host aliases come from our own ssh config; anything else is refused. */
const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}$/

/**
 * The whole remote program. Fixed text: nothing from a config, a user or a
 * scanner is ever concatenated into it.
 *
 * The ownership block is the difference between a graph of anonymous ports and
 * a graph of named services: a port with nobody attached says "something is
 * listening on 8080", which is not a thing you can act on. ssh already runs as
 * whoever the operator configured (root on these hosts), so the socket-to-process
 * map is readable there even though the plugin itself is unprivileged.
 */
const REMOTE_PROGRAM = [
  'echo "@@hostname"; cat /proc/sys/kernel/hostname 2>/dev/null',
  'echo "@@os"; grep -m1 \'^PRETTY_NAME=\' /etc/os-release 2>/dev/null',
  'echo "@@kernel"; cat /proc/sys/kernel/osrelease 2>/dev/null',
  'echo "@@uptime"; cat /proc/uptime 2>/dev/null',
  'echo "@@tcp"; cat /proc/net/tcp /proc/net/tcp6 2>/dev/null',
  'echo "@@ss"; ss -lntp 2>/dev/null || netstat -lntp 2>/dev/null || true',
  // Android hides the connection table from apps, so on a phone the two lines
  // above both come back empty. What runs there is still readable, and that is
  // the difference between "a host with nothing on it" and "a host we cannot see
  // into" — see parseProcessList().
  'echo "@@ps"; ps -A -o pid,args 2>/dev/null || ps -A 2>/dev/null || true',
  // One `ls` over every fd table, not one readlink per descriptor: the latter is
  // thousands of process spawns on a busy host and would dominate the scan.
  'echo "@@sock"; ls -l /proc/[0-9]*/fd 2>/dev/null | awk \'/^\\/proc\\//{d=$0; gsub(/[^0-9]/,"",d)} /socket:\\[/{s=$0; sub(/.*socket:\\[/,"",s); sub(/\\].*/,"",s); if (d && s) print d, s}\'',
  'echo "@@cgroup"; for d in /proc/[0-9]*; do p=${d#/proc/}; c=$(tr "\\n" ";" < "$d/cgroup" 2>/dev/null) || continue; [ -n "$c" ] && echo "$p $c"; done',
  'echo "@@docker"; command -v docker >/dev/null 2>&1 && docker ps --no-trunc --format "{{.ID}}|{{.Names}}|{{.Image}}|{{.Ports}}" 2>/dev/null || true',
  'echo "@@units"; systemctl list-units --type=service --all --no-legend --plain --no-pager 2>/dev/null || true',
  'for f in /etc/frpc.toml /etc/frp/frpc.toml /root/frpc.toml /home/*/frpc.toml; do [ -f "$f" ] && { echo "@@file $f"; cat "$f"; }; done',
  'for f in /etc/nginx/nginx.conf /etc/nginx/conf.d/*.conf /etc/nginx/sites-enabled/* /www/server/panel/vhost/nginx/*.conf; do [ -f "$f" ] && { echo "@@file $f"; cat "$f"; }; done',
  // `systemctl enable` drops a symlink here for every stock unit it enables, and
  // those are not deployments — the regular files are the ones somebody wrote.
  'for f in /etc/systemd/system/*.service; do [ -f "$f" ] && [ ! -L "$f" ] && { echo "@@file $f"; cat "$f"; }; done',
  // Certificates only, and only the leaf of each site: the globs cannot match a
  // `privkey.pem`, so no key material is ever read here.
  'for f in /etc/letsencrypt/live/*/cert.pem /root/.acme.sh/*/*.cer /home/*/.acme.sh/*/*.cer /etc/nginx/ssl/*.crt /etc/nginx/cert/*.crt; do [ -f "$f" ] && { echo "@@file $f"; cat "$f"; }; done',
  'echo "@@done"',
].join('\n')

const MAX_OUTPUT = 3 * 1024 * 1024

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, Number(n) || lo))
}

/**
 * The argv for one remote scan. Exported so the argument contract (including
 * per-host scan identity) is testable without running ssh.
 */
export function remoteArgs(alias, options = {}) {
  const args = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new']
  if (options.sshConfig) args.push('-F', options.sshConfig)
  // Per-host scan identity. A host can be perfectly reachable as an ordinary
  // user while `ss -p` / unit ownership needs root; overriding the login for
  // the scan keeps the operator's normal alias untouched. Values are validated
  // rather than trusted, and execFile keeps them as argv (no shell).
  const override = options.overrides && typeof options.overrides === 'object'
    ? options.overrides[alias]
    : null
  if (override && typeof override === 'object') {
    if (typeof override.user === 'string' && /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(override.user)) {
      args.push('-l', override.user)
    }
    if (typeof override.identityFile === 'string' && override.identityFile && !/[\r\n\0]/.test(override.identityFile)) {
      args.push('-i', override.identityFile)
    }
  }
  args.push('-o', `ConnectTimeout=${clamp(options.connectTimeout, 3, 30)}`)
  args.push(alias, REMOTE_PROGRAM)
  return args
}

/**
 * Run the fixed program on one host. Never throws: a failure is data.
 *
 * @returns {Promise<{ok:boolean, alias:string, stdout?:string, reason?:string, detail?:string, durationMs:number}>}
 */
export function fetchRemoteFacts(alias, options = {}) {
  const startedAt = Date.now()
  return new Promise(resolve => {
    if (!ALIAS_RE.test(String(alias || ''))) {
      resolve({ ok: false, alias: String(alias || ''), reason: 'bad-alias', detail: '主机别名不合法', durationMs: 0 })
      return
    }
    const args = remoteArgs(alias, options)
    execFile(
      options.sshBinary || 'ssh',
      args,
      { timeout: clamp(options.timeoutMs, 3000, 60000), maxBuffer: MAX_OUTPUT, windowsHide: true },
      (error, stdout, stderr) => {
        const durationMs = Date.now() - startedAt
        if (!error) {
          resolve({ ok: true, alias, stdout: String(stdout || ''), durationMs })
          return
        }
        const detail = String(stderr || error.message || '').trim().split('\n').slice(0, 2).join(' ').slice(0, 200)
        let reason = 'error'
        if (/permission denied|no supported authentication|publickey,password/i.test(detail)) reason = 'auth'
        else if (/timed out|timeout|no route to host|connection refused|could not resolve/i.test(detail)) reason = 'unreachable'
        else if (error.killed || /ETIMEDOUT/.test(String(error.code))) reason = 'timeout'
        resolve({ ok: false, alias, reason, detail, durationMs })
      },
    )
  })
}

/** Split the delimited output into named sections plus `@@file <path>` blocks. */
export function splitRemoteBlob(blob) {
  const sections = {}
  const files = {}
  let name = ''
  let buf = []
  const flush = () => {
    if (!name) return
    const text = buf.join('\n')
    if (name.startsWith('file:')) files[name.slice(5)] = text
    else sections[name] = text
  }
  for (const line of String(blob || '').split('\n')) {
    const m = line.match(/^@@(\S+)(?:\s+(.*))?$/)
    if (m) {
      flush()
      const tag = m[1]
      name = tag === 'file' ? `file:${(m[2] || '').trim()}` : tag
      buf = []
      continue
    }
    buf.push(line)
  }
  flush()
  return { sections, files }
}

/**
 * Turn one blob into a state object shaped exactly like a local scan, so the
 * graph builder treats both machines the same way.
 */
/**
 * socket inode → pid, from the `pid inode` pairs the remote shipped.
 *
 * `/proc/net/tcp` names the socket by inode and never by process; the fd tables
 * are the only place the two meet.
 */
export function parseSocketOwners(text) {
  const byInode = new Map()
  for (const line of String(text || '').split('\n')) {
    const m = line.trim().match(/^(\d{1,7})\s+(\d{1,12})$/)
    if (!m) continue
    // the same socket is open in several processes; the lowest pid is the parent
    const pid = Number(m[1])
    const prev = byInode.get(m[2])
    byInode.set(m[2], prev ? Math.min(prev, pid) : pid)
  }
  return byInode
}

/** pid → the cgroup line(s) it lives in, joined with `;`. */
export function parseCgroupTable(text) {
  const byPid = new Map()
  for (const line of String(text || '').split('\n')) {
    const m = line.trim().match(/^(\d{1,7})\s+(.+)$/)
    if (!m) continue
    byPid.set(Number(m[1]), m[2])
  }
  return byPid
}

/**
 * Listening port → process name, from `ss -lntp` / `netstat -lntp`.
 *
 * Only a fallback for when the pid cannot be resolved: the name of a binary is
 * much weaker evidence than the unit that owns it, but it still beats "port".
 */
export function parseSsNames(text) {
  const byPort = new Map()
  for (const line of String(text || '').split('\n')) {
    const cols = line.trim().split(/\s+/)
    if (cols[0] !== 'LISTEN' || cols.length < 4) continue
    const port = Number((cols[3].match(/(\d{2,5})$/) || [])[1]) || 0
    if (!port) continue
    const m = line.match(/users:\(\(\s*"?([^",]+)"?/)
    if (m) byPort.set(port, m[1])
  }
  return byPort
}

/**
 * `ps` rows, for a host whose kernel hides the connection table.
 *
 * Android denies `/proc/net/tcp` to apps, Termux has no `ss`, and its `netstat`
 * answers "no support for AF INET (tcp)" — so a phone scan came back with an
 * empty port list and nothing else, a host node that read as broken. `ps` is
 * readable there, and *what runs* is still a fact even when *what listens* is
 * not: it is the difference between "nothing is on this machine" and "we cannot
 * see into this machine".
 */
export function parseProcessList(text) {
  const rows = []
  for (const line of String(text || '').split('\n')) {
    const m = line.trim().match(/^(\d{1,7})\s+(.+)$/)
    if (!m) continue
    rows.push({ pid: Number(m[1]), args: m[2].trim() })
  }
  return rows
}

/** The scanner's own plumbing, not a workload. */
const PS_NOISE = /^(?:ps|sh|bash|zsh|dash|awk|gawk|sed|grep|egrep|sort|head|tail|tr|cut|cat|echo|env|uname|command|which|id|date|sleep|true|test)$/

/** Program names out of `ps` rows: the first token, deduped, capped. */
export function processNames(rows = [], limit = 16) {
  const out = []
  for (const row of rows) {
    if (/@@/.test(row.args)) continue
    const first = row.args.split(/\s+/)[0] || ''
    const name = first.split('/').pop()
    if (!name || PS_NOISE.test(name)) continue
    if (!out.includes(name)) out.push(name)
    if (out.length >= limit) break
  }
  return out
}

/** The systemd unit a process runs under, from its cgroup path. */export function unitFromCgroup(text) {
  const m = String(text || '').match(/\/([A-Za-z0-9@._-]+\.service)/)
  return m ? m[1].replace(/\.service$/, '') : ''
}

/** The docker container a process runs in, from its cgroup path. */
export function containerFromCgroup(text) {
  const m = String(text || '').match(/(?:docker[-/])([0-9a-f]{12,64})/)
  return m ? m[1].slice(0, 12) : ''
}

/**
 * `docker ps` rows: id | name | image | published ports.
 *
 * Reading the daemon's JSON metadata (what the local scan does) would ship the
 * whole container config — env block included — over the wire. The CLI prints
 * exactly the four things the graph needs and nothing else.
 */
export function parseDockerPs(text) {
  const out = []
  for (const line of String(text || '').split('\n')) {
    const parts = line.trim().split('|')
    if (parts.length < 4) continue
    const cid = parts[0].trim().slice(0, 12)
    if (!/^[0-9a-f]{12}$/.test(cid)) continue
    const published = []
    const containerPorts = []
    for (const chunk of parts.slice(3).join('|').split(',')) {
      const seg = chunk.trim()
      if (!seg) continue
      const m = seg.match(/(?:(\d{1,5})->)?(\d{1,5})\/(tcp|udp)/i)
      if (!m) continue
      const hostPort = Number(m[1]) || 0
      const containerPort = Number(m[2]) || 0
      if (!containerPort) continue
      if (hostPort) {
        // docker lists the v4 and v6 binding of the same mapping separately
        if (!published.some(p => p.hostPort === hostPort && p.containerPort === containerPort)) {
          published.push({ hostPort, containerPort })
        }
      }
      if (!containerPorts.includes(containerPort)) containerPorts.push(containerPort)
    }
    out.push({
      cid,
      name: parts[1].trim(),
      image: parts[2].trim(),
      containerId: cid,
      published,
      containerPorts,
    })
  }
  return out
}

/**
 * `systemctl list-units` rows: unit, load, active, sub, description.
 *
 * A deployed project that listens on nothing — a tunnel client, a bot, a worker
 * — has no socket anywhere, so the port path can never name it. This is the only
 * place it can be seen, and whether it is up is part of the fact.
 */
export function parseSystemdUnits(text) {
  const out = new Map()
  for (const line of String(text || '').split('\n')) {
    const m = line.trim().replace(/^[●*]\s*/, '')
      .match(/^(\S+\.service)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/)
    if (!m) continue
    const [, unit, , active, sub, desc] = m
    const state = sub === 'running' ? 'running'
      : sub === 'failed' || active === 'failed' ? 'failed'
        : sub === 'exited' ? 'exited'
          : 'stopped'
    out.set(unit.replace(/\.service$/, ''), { state, desc: desc.trim() })
  }
  return out
}

export function parseRemoteScan(alias, blob, options = {}) {
  const { sections, files } = splitRemoteBlob(blob)
  const warnings = []
  const hostname = (sections.hostname || '').trim().split('\n')[0] || alias
  const uptimeSec = Number((sections.uptime || '').trim().split(/\s+/)[0]) || 0
  const host = {
    id: `host:${hostname}`,
    hostname,
    alias,
    addr: options.addr || '',
    reachable: true,
    status: 'remote',
    os: parseOsRelease(sections.os || ''),
    kernel: (sections.kernel || '').trim(),
    cpu: '',
    cores: 0,
    memGB: 0,
    diskPct: 0,
    uptime: uptimeSec ? `${Math.floor(uptimeSec / 86400)}d ${Math.floor((uptimeSec % 86400) / 3600)}h` : '',
  }

  /* who owns each listening socket, in three hops: inode → pid → cgroup */
  const inodePid = parseSocketOwners(sections.sock || '')
  const pidCgroup = parseCgroupTable(sections.cgroup || '')
  const ssNames = parseSsNames(sections.ss || '')
  const dockerRows = parseDockerPs(sections.docker || '')
  const dockerById = new Map(dockerRows.map(c => [c.cid, c]))

  const ports = parseProcNet(sections.tcp || '')
    .map(row => {
      const pid = inodePid.get(String(row.inode)) || 0
      const cgroup = pid ? pidCgroup.get(pid) || '' : ''
      const container = containerFromCgroup(cgroup)
      return {
        host: host.id,
        addr: row.addr,
        port: row.port,
        uid: row.uid,
        proc: ssNames.get(row.port) || '',
        pid,
        // A listener inside a container belongs to the container, not to the
        // unit the container's runtime happens to sit in.
        unit: container ? '' : unitFromCgroup(cgroup),
        container,
      }
    })
    .filter((p, i, arr) => arr.findIndex(x => x.port === p.port && x.addr === p.addr) === i)
    .sort((a, b) => a.port - b.port)

  /**
   * A host that answers on ssh but reports no socket table is not an empty host:
   * Android denies `/proc/net/tcp` to apps. Keep the one listener we can prove —
   * the ssh port this very session is connected through — and ship the process
   * list as the inventory instead, so the node says "cannot see in here" rather
   * than "nothing here".
   */
  if (!String(sections.tcp || '').trim()) {
    const sshPort = Number(options.port) || 22
    if (!ports.some(p => p.port === sshPort)) {
      ports.push({ host: host.id, addr: '*', port: sshPort, uid: null, proc: 'sshd', pid: 0, unit: '', container: '' })
      ports.sort((a, b) => a.port - b.port)
    }
    const rows = parseProcessList(sections.ps || '')
    host.socketTable = 'unavailable'
    host.processCount = rows.length
    host.processes = processNames(rows)
    warnings.push(`${alias}: 这台机器隐藏了连接表（Android 对应用关闭 /proc/net/tcp），端口只确认了 ssh 的 ${sshPort}；进程清单来自 ps`)
  }

  /**
   * Containers named by the daemon, plus any the cgroups prove exist. The union
   * matters: a host without the docker CLI still runs containers, and a
   * container whose ports we cannot see is still a service.
   */
  const containers = []
  const seenCid = new Set()
  for (const row of dockerRows) {
    containers.push(row)
    seenCid.add(row.cid)
  }
  for (const p of ports) {
    if (!p.container || seenCid.has(p.container)) continue
    seenCid.add(p.container)
    containers.push({
      cid: p.container,
      name: '',
      image: '',
      containerId: p.container,
      published: [],
      containerPorts: [],
    })
  }

  const tunnels = []
  const domains = []
  const proxies = []
  const unreadDirs = []
  for (const [file, text] of Object.entries(files)) {
    if (/frpc\.toml$/.test(file)) {
      const server = parseFrpcServer(text)
      for (const p of parseFrpcToml(text)) {
        const name = p.name || `${p.type || 'tcp'}-${p.localPort || p.remotePort || '?'}`
        tunnels.push({
          id: `tunnel:${hostname}/${name}`,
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
      continue
    }
    if (/nginx|sites-enabled|conf\.d/.test(file)) {
      const upstreams = parseNginxUpstreams(text)
      for (const d of parseNginxConf(text)) {
        domains.push({ id: `domain:${d.fqdn}`, fqdn: d.fqdn, host: host.id, source: file, targets: d.targets, listens: d.listens, ...(d.root ? { root: d.root } : {}) })
      }
      for (const srv of parseNginxServers(text, upstreams)) {
        if (!srv.targets.length) continue
        for (const front of (srv.listens.length ? srv.listens : [0])) {
          for (const t of srv.targets) {
            proxies.push({
              id: `proxy:${hostname}/nginx-${front}-${t.port}`,
              host: host.id,
              name: `nginx :${front || '?'} → ${t.host}:${t.port}`,
              targetHost: t.host,
              targetPort: t.port,
              frontPort: Number(front) || 0,
              via: t.via,
              source: file,
            })
          }
        }
      }
      continue
    }
    if (/\.service$/.test(file)) {
      // Only the unit's own text: its WorkingDirectory is not readable from
      // here, so a proxy configured in a config file next to it stays unseen.
      const wd = parseUnitWorkingDir(text)
      const front = Number((text.match(/^\s*(?:--)?listen(?:Port)?[= ]\s*"?(\d{2,5})"?/mi) || [])[1]) || 0
      const m = text.match(/(?:proxy|upstream|target|forward)\w*\s*[:=]\s*['"`]((?:https?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\]):(\d{2,5}))['"`]/i)
      if (m) {
        proxies.push({
          id: `proxy:${hostname}/${file.split('/').pop().replace(/\.service$/, '')}:${m[2]}`,
          host: host.id,
          name: `${file.split('/').pop().replace(/\.service$/, '')} → ${m[1]}`,
          targetHost: '127.0.0.1',
          targetPort: Number(m[2]),
          frontPort: front,
          via: 'unit literal',
          source: file,
        })
      }
      if (wd) unreadDirs.push(file.split('/').pop())
    }
  }

  /**
   * Certificates, read from the leaf file of each site. `ca.cer` is the
   * intermediate the ACME client keeps beside it and belongs to no site, so it
   * is dropped by name rather than shipped as a node called "ca".
   */
  const certs = []
  const seenCert = new Set()
  const now = Number(options.now) || Date.now()
  for (const [file, text] of Object.entries(files)) {
    const name = certNodeName(file)
    if (!name || /^(?:ca|chain)$/i.test(name)) continue
    const key = name.toLowerCase()
    if (seenCert.has(key)) continue
    seenCert.add(key)
    certs.push({
      // Host in the id: the same domain can be issued on two machines, and those
      // are two files with two expiry dates, not one node.
      id: `cert:${host.hostname}/${name}`,
      host: host.id,
      name,
      path: file,
      expiresInDays: certExpiryDays(text, now),
    })
  }

  /**
   * Units that are deployed but listen on nothing (a tunnel client, a bot, a
   * worker) have no socket, so the port path can never name them. Their unit file
   * is already in the blob and `systemctl` says whether they are up, so they join
   * the same list under the id a port-owning unit would have used — a unit that
   * does listen is already there and is left alone.
   */
  const services = deriveServices(host, ports, containers)
  const units = parseSystemdUnits(sections.units || '')
  const knownService = new Set(services.map(s => s.id))
  for (const file of Object.keys(files)) {
    if (!/\.service$/.test(file)) continue
    const name = file.split('/').pop().replace(/\.service$/, '')
    const id = `svc:${hostname}/${name}`
    if (knownService.has(id)) continue
    knownService.add(id)
    const u = units.get(name)
    services.push({
      id,
      host: host.id,
      name,
      kind: 'systemd',
      state: u?.state || 'unknown',
      desc: u?.desc || '',
    })
  }

  // Say it once, plainly: a remote scan reads config files, never the tree a
  // unit runs in, so a proxy configured next to the code stays invisible here.
  if (unreadDirs.length) {
    warnings.push(`${unreadDirs.length} 个 unit 的工作目录未读取（远端只取配置文件）：${unreadDirs.slice(0, 4).join('、')}${unreadDirs.length > 4 ? ' …' : ''}`)
  }

  return {
    version: 1,
    scannedAt: Date.now(),
    host,
    addr: options.addr || '',
    ports,
    containers,
    services,
    tunnels,
    agents: [],
    domains,
    certs,
    keyRefs: [],
    proxies,
    runtimes: [],
    sshHosts: [],
    reachability: [],
    warnings,
    remote: true,
  }
}

/**
 * Scan every host that answers, and record why the rest did not.
 *
 * Probing first is what keeps this cheap: the fleet has 10 dead hosts for every
 * 2 alive ones, and letting ssh discover that costs seconds each.
 */
export async function scanRemotes(sshHosts = [], options = {}) {
  const allow = Array.isArray(options.hosts) && options.hosts.length
    ? new Set(options.hosts.map(h => String(h).toLowerCase()))
    : null
  // `win` is the Windows box the desktop install runs on. The rest come from the
  // local machine's own addresses: an ssh alias that points at ourselves would
  // otherwise come back as a second host node with a duplicate copy of every
  // service on this machine.
  const self = new Set(
    ['win', ...(Array.isArray(options.selfHosts) ? options.selfHosts : [])]
      .map(s => String(s || '').toLowerCase())
      .filter(Boolean),
  )
  const candidates = sshHosts
    .filter(h => h && ALIAS_RE.test(h.alias || ''))
    .filter(h => !allow || allow.has(String(h.alias).toLowerCase()))
    .filter(h => !self.has(String(h.alias).toLowerCase()))
    .filter(h => !self.has(String(h.hostname || '').toLowerCase()))
    // a host we know only by address is not an ssh alias: `ssh <name>` would fail
    // on name resolution, so there is nothing to scan here
    .filter(h => !h.fromProfile)

  const probe = options.probe

  /**
   * Everyone is probed before the budget is spent, and the machines that answer
   * are taken first. A fleet's config collects dead hosts over the years, and
   * capping by file order lets them crowd out the live ones — the scan then
   * reports "everything unreachable" for a fleet that is mostly up.
   */
  const probed = await Promise.all(candidates.map(async h => {
    let reachable = true
    if (typeof probe === 'function') reachable = await probe(h.hostname, h.port || 22).catch(() => false)
    return { h, reachable }
  }))
  const limit = clamp(options.maxHosts, 1, 32)
  const chosen = [...probed.filter(p => p.reachable), ...probed.filter(p => !p.reachable)].slice(0, limit)

  const results = []
  const states = []
  const chunk = clamp(options.concurrency, 1, 8)

  for (let i = 0; i < chosen.length; i += chunk) {
    const slice = chosen.slice(i, i + chunk)
    const settled = await Promise.all(slice.map(async ({ h, reachable }) => {
      if (!reachable) return { alias: h.alias, host: h.hostname, addr: h.hostname, ok: false, reason: 'unreachable', durationMs: 0 }
      const fetched = await fetchRemoteFacts(h.alias, options)
      if (!fetched.ok) return { ...fetched, host: h.hostname, addr: h.hostname }
      try {
        return {
          ok: true,
          alias: h.alias,
          host: h.hostname,
          addr: h.hostname,
          durationMs: fetched.durationMs,
          state: parseRemoteScan(h.alias, fetched.stdout, { addr: h.hostname, port: h.port || 22 }),
        }
      } catch (error) {
        return {
          ok: false,
          alias: h.alias,
          host: h.hostname,
          addr: h.hostname,
          reason: 'parse',
          detail: error instanceof Error ? error.message : String(error),
          durationMs: fetched.durationMs,
        }
      }
    }))
    for (const r of settled) {
      if (r.ok && r.state) states.push(r.state)
      results.push({
        alias: r.alias,
        host: r.host,
        addr: r.addr,
        status: r.ok ? 'scanned' : r.reason,
        detail: r.detail || '',
        durationMs: r.durationMs || 0,
        facts: r.ok && r.state
          ? (r.state.ports?.length || 0) + (r.state.domains?.length || 0)
            + (r.state.proxies?.length || 0) + (r.state.tunnels?.length || 0)
          : 0,
      })
    }
  }

  return { states, status: results }
}
