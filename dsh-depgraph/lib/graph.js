/**
 * Graph builder: scan result + declared layer → nodes and edges.
 *
 * Identity rule: an id never contains a volatile value. Container ids, pids and
 * ip addresses live in `attrs`; the id is built from names/ports only, so a
 * rebuild produces the same id and `diff` stays meaningful.
 *
 * Edge hardness:
 *   hard     parsed from a config or read from the kernel (a fact)
 *   guessed  inferred by name/port matching (a lead, never a promise)
 *
 * Multi-machine: `state.remotes` carries one scan result per machine that
 * answered. Every machine is ingested by the same code path, so a remote
 * service is a first-class node rather than a note, and a tunnel that dials a
 * relay ip becomes a real edge to that relay's host node.
 */
import { createHash } from 'node:crypto'

const TYPE_ORDER = ['host', 'service', 'port', 'tunnel', 'relay', 'domain', 'cert', 'endpoint', 'agent', 'keyref', 'note']

/**
 * A stable content revision of the graph's structural identity (design doc
 * §9.1/§9.3: an orchestrator binds a Mandate to a snapshot and must detect when
 * reality drifted underneath it). Hashed over sorted node `id|type` and edge
 * `from|type|to|hard` only — volatile attrs (uptime, pid, expiresInDays) are
 * excluded on purpose, so a rescan that changes nothing structural keeps the
 * same revision, while any added/removed/rewired entity changes it. Pure.
 */
export function graphRevision(graph) {
  const nodes = (graph?.nodes || []).map(n => `${n.id}|${n.type}`).sort()
  const edges = (graph?.edges || []).map(e => `${e.from}|${e.type}|${e.to}|${e.hard ? 1 : 0}`).sort()
  const h = createHash('sha256')
  h.update(nodes.join('\n'))
  h.update('\n--edges--\n')
  h.update(edges.join('\n'))
  return h.digest('hex').slice(0, 16)
}

function hostId(name) {
  return `host:${name}`
}

function serviceId(hostname, name) {
  return `svc:${hostname}/${name}`
}

/** A bare listener is not a service; its id says so. */
function portId(hostname, port) {
  return `port:${hostname}/${port}`
}

function parseHostPort(url) {
  try {
    const u = new URL(url)
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80)
    return { host: u.hostname, port, scheme: u.protocol.replace(':', '') }
  } catch {
    return null
  }
}

function isLocalName(hostname, localNames) {
  const h = String(hostname || '').toLowerCase()
  if (!h) return false
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0') return true
  return localNames.has(h)
}

export function buildGraph(state, declared = {}, options = {}) {
  const nodes = new Map()
  const edges = []
  const warnings = []
  const scanAt = state?.scannedAt || Date.now()

  function addNode(node) {
    if (!node?.id) return
    const existing = nodes.get(node.id)
    if (existing) {
      existing.attrs = { ...existing.attrs, ...(node.attrs || {}) }
      if (node.source && existing.source !== 'declared') existing.source = node.source
      return existing
    }
    const created = {
      id: node.id,
      type: node.type || 'note',
      name: node.name || node.id,
      host: node.host || '',
      source: node.source || 'scan',
      stableKey: node.stableKey || node.id,
      attrs: node.attrs || {},
    }
    nodes.set(created.id, created)
    return created
  }

  function addEdge(from, to, type, hard, evidence) {
    if (!from || !to || from === to) return
    if (!nodes.has(from) || !nodes.has(to)) return
    const key = `${from}|${type}|${to}`
    if (edges.some(e => e.key === key)) return
    edges.push({ key, from, to, type, hard: !!hard, evidence: evidence || '' })
  }

  /* ------------------------- pass 0: the machines ------------------------- */

  const local = state?.host || null
  const remotes = (state?.remotes || []).filter(r => r?.host)

  // Every address and name this machine answers to. An ssh alias pointing at one
  // of them is this machine under another name, never a second machine.
  const selfAddrs = new Set([
    String(local?.hostname || '').toLowerCase(),
    String(local?.alias || '').toLowerCase(),
    ...(local?.ips || []).map(a => String(a).toLowerCase()),
  ].filter(Boolean))
  const isSelfHost = r => selfAddrs.has(String(r.alias || '').toLowerCase())
    || selfAddrs.has(String(r.host || '').toLowerCase())

  const localId = local ? hostId(local.hostname) : ''
  if (local) {
    const listening = (state?.ports || [])
      .map(p => p.port)
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .sort((a, b) => a - b)
    // The host node carries the full listening inventory, so dropping the
    // unreferenced ports from the graph does not lose the information.
    addNode({
      id: localId,
      type: 'host',
      name: local.hostname,
      source: 'scan',
      attrs: {
        alias: local.alias,
        // the addresses this machine answers to, so "is 192.0.2.12 in the
        // graph?" is answered by the host node itself
        addrs: local.ips || [],
        os: local.os,
        kernel: local.kernel,
        cpu: local.cpu,
        cores: local.cores,
        memGB: local.memGB,
        diskPct: local.diskPct,
        uptime: local.uptime,
        status: 'local',
        listeningPorts: listening,
        listeningCount: listening.length,
      },
    })
  }

  const remoteIds = new Map()
  for (const r of remotes) {
    const id = hostId(r.host.alias || r.host.hostname)
    remoteIds.set(r, id)
    const listening = (r.ports || [])
      .map(p => p.port)
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .sort((a, b) => a - b)
    addNode({
      id,
      type: 'host',
      name: r.host.alias || r.host.hostname,
      source: 'scan',
      attrs: {
        hostname: r.host.hostname,
        os: r.host.os,
        kernel: r.host.kernel,
        status: 'remote',
        scannedRemotely: true,
        listeningPorts: listening,
        listeningCount: listening.length,
        scanMs: r.durationMs || 0,
        // A phone can answer ssh and still tell us nothing about its sockets.
        // Saying that on the node is the difference between "empty" and "opaque".
        ...(r.host.socketTable ? { socketTable: r.host.socketTable } : {}),
        ...(r.host.processes?.length ? { processes: r.host.processes, processCount: r.host.processCount } : {}),
      },
    })
  }

  // Every machine we know how to reach, by alias and by address. Tunnel files
  // name their relay by ip, so this index is what turns that into an edge.
  const addrIndex = new Map()
  const remember = (key, info) => {
    const k = String(key || '').toLowerCase().trim()
    if (k && !addrIndex.has(k)) addrIndex.set(k, info)
  }
  if (local) {
    remember(local.hostname, { id: localId, name: local.hostname, addr: '' })
    remember(local.alias, { id: localId, name: local.hostname, addr: '' })
    // Our own addresses resolve to us. Without this an ssh alias for this
    // machine, or a url naming our own ip, lands on an edgeless twin of the
    // local host instead of on the local host.
    for (const ip of local.ips || []) remember(ip, { id: localId, name: local.hostname, addr: '' })
  }
  for (const [r, id] of remoteIds) {
    const info = { id, name: r.host.alias || r.host.hostname, addr: r.addr || '' }
    remember(r.host.hostname, info)
    remember(r.host.alias, info)
    remember(r.addr, info)
  }
  for (const h of state?.sshHosts || []) {
    // An ssh alias whose address is one of ours is this machine: an edge that
    // names it has to land on the local node, not on a twin beside it.
    const self = selfAddrs.has(String(h.hostname || '').toLowerCase())
      || selfAddrs.has(String(h.alias || '').toLowerCase())
    const info = self
      ? { id: localId, name: local?.hostname || h.alias, addr: '' }
      : { id: hostId(h.alias || h.hostname), name: h.alias || h.hostname, addr: h.hostname }
    remember(h.alias, info)
    remember(h.hostname, info)
  }

  /**
   * What the reachability probe said about every entry in the host list, by
   * alias and by address. Kept as an index rather than as nodes: see the fleet
   * loop below for why not every entry deserves a node.
   */
  const probe = new Map()
  const rememberProbe = (key, info) => {
    const k = String(key || '').toLowerCase().trim()
    if (k && !probe.has(k)) probe.set(k, info)
  }
  for (const r of state?.reachability || []) {
    const info = {
      reachable: !!r.reachable,
      port: r.port || 22,
      addr: r.host || '',
      ...(r.intermittent ? { intermittent: true } : {}),
      ...(r.fromProfile ? { fromProfile: true } : {}),
    }
    rememberProbe(r.alias, info)
    rememberProbe(r.host, info)
  }

  /**
   * A host an edge points at has to exist before that edge may be added. This is
   * the only way a machine outside the current fleet can still appear: something
   * real depends on it. The status then says which kind of absence it is — down,
   * or simply never scanned.
   */
  function ensureKnownHost(info) {
    if (!info?.id) return ''
    if (!nodes.has(info.id)) {
      const p = probe.get(String(info.name || '').toLowerCase())
        || probe.get(String(info.addr || '').toLowerCase())
      const silent = !!p && !p.reachable
      addNode({
        id: info.id,
        type: 'host',
        name: info.name,
        source: 'scan',
        attrs: silent
          ? {
              addr: info.addr,
              port: p.port,
              reachable: false,
              status: 'unreachable',
              note: '有配置引用它，但端口探测没有回应',
              ...(p.intermittent ? { intermittent: true } : {}),
            }
          : {
              addr: info.addr,
              status: 'known',
              note: '在主机清单里被引用，本次没有扫描到它',
            },
      })
    }
    return info.id
  }

  /**
   * Which machines this fleet actually has.
   *
   * The ssh config is a history: it keeps every machine ever written down, and
   * most of those are long gone. A machine earns a node by answering, by being
   * declared as deliberately intermittent, or by being configured by hand. A
   * record that does none of those says nothing a change can break, so it stays a
   * name in `ignoredHosts` on the local node and never becomes a node of its own:
   * a fleet of six must not look like twenty. Anything that really depends on
   * such a machine still gets it through ensureKnownHost, so no live dependency
   * is lost by this.
   *
   * This machine's own aliases are not machines either. They are the local node
   * under other names, so they are merged into `sshAliases` on it.
   */
  const answered = []
  const asleep = []
  const down = []
  const ignored = []
  for (const r of state?.reachability || []) {
    if (isSelfHost(r)) {
      const me = nodes.get(localId)
      if (me && r.alias && r.alias !== local?.hostname) {
        me.attrs = me.attrs || {}
        me.attrs.sshAliases = [...new Set([...(me.attrs.sshAliases || []), r.alias])]
      }
      continue
    }
    if (r.reachable) answered.push(r)
    else if (r.intermittent) asleep.push(r)
    else if (r.fromProfile) down.push(r)
    else { ignored.push(r); continue }
    addNode({
      id: hostId(r.alias || r.host),
      type: 'host',
      name: r.alias || r.host,
      source: 'scan',
      attrs: {
        addr: r.host,
        port: r.port,
        reachable: r.reachable,
        // "answered a tcp connect" is not "was scanned": a host that refuses the
        // key is reachable and still contributes nothing to the graph.
        status: r.reachable ? 'reachable' : 'unreachable',
        ...(r.intermittent ? { intermittent: true } : {}),
        ...(r.fromProfile ? { fromProfile: true } : {}),
        ...(r.note ? { note: r.note } : {}),
      },
    })
  }

  /* reachability of the fleet: an attribute of the local host, never an edge */
  if (local) {
    const me = nodes.get(localId)
    if (me) {
      me.attrs = me.attrs || {}
      if (answered.length) me.attrs.reachableHosts = answered.map(r => r.alias || r.host)
      if (down.length) me.attrs.unreachableHosts = down.map(r => r.alias || r.host)
      if (asleep.length) me.attrs.intermittentHosts = asleep.map(r => r.alias || r.host)
      // Named here and nowhere else. This is the answer to "why is main not in
      // the graph", and it is an attribute rather than a node so that the graph
      // stays the size of the fleet.
      if (ignored.length) me.attrs.ignoredHosts = ignored.map(r => r.alias || r.host)
      // which file decided that list: "why is relayB not in the graph" has to have
      // an answer on the node itself, not in a log
      if (state?.sshConfig) me.attrs.sshConfig = state.sshConfig
    }
  }

  /* ------------------------ pass 1: one machine at a time ------------------------ */

  function ingestHost(s, hostNodeId) {
    const host = s.host
    if (!host || !hostNodeId) return
    const localNames = new Set()
    localNames.add(String(host.hostname).toLowerCase())
    if (host.alias) localNames.add(String(host.alias).toLowerCase())
    if (s.addr) localNames.add(String(s.addr).toLowerCase())

    const services = new Map((s.services || []).map(sv => [sv.id, sv]))

    /* which host port is published by which container */
    const publishedBy = new Map()
    const containerSvcId = new Map()
    for (const c of s.containers || []) {
      const label = c.name || c.cid
      const id = serviceId(host.hostname, `docker-${label}`)
      containerSvcId.set(c.cid, id)
      for (const p of c.published || []) publishedBy.set(p.hostPort, { id, to: p.containerPort })
    }

    for (const svc of s.services || []) {
      addNode({
        id: svc.id,
        type: 'service',
        name: svc.name,
        host: hostNodeId,
        stableKey: svc.id,
        attrs: {
          kind: svc.kind,
          image: svc.image || '',
          containerId: svc.containerId || '',
          state: svc.state,
          ...(svc.desc ? { desc: svc.desc } : {}),
          ...(svc.procs ? { procs: svc.procs } : {}),
          ...(svc.containerPorts?.length ? { containerPorts: svc.containerPorts } : {}),
          ...(svc.published?.length ? { published: svc.published } : {}),
        },
      })
      addEdge(svc.id, hostNodeId, 'runs_on', true, 'systemd/docker ownership')
    }

    function attachPort(target, port) {
      const svc = nodes.get(target)
      if (!svc) return
      svc.attrs = svc.attrs || {}
      const ports = Array.isArray(svc.attrs.ports) ? svc.attrs.ports : []
      if (!ports.includes(port)) ports.push(port)
      svc.attrs.ports = ports.sort((a, b) => a - b)
      if (svc.attrs.state === undefined) svc.attrs.state = 'running'
    }

    /**
     * A port whose owner we cannot see (root/system process, foreign container)
     * is still a fact: the kernel says something is listening. It becomes a node
     * only when something actually refers to it - a tunnel, a vhost, an agent
     * binding. A listening port nobody points at is host inventory, not a graph
     * entity, and 35 anonymous nodes would drown the picture.
     */
    function ensureListener(p) {
      const id = portId(host.hostname, p.port)
      if (!nodes.has(id)) {
        addNode({
          id,
          type: 'port',
          name: p.proc || `port ${p.port}`,
          host: hostNodeId,
          stableKey: id,
          attrs: {
            kind: 'listener',
            listen: p.addr,
            uid: p.uid,
            owner: p.uid === 0 ? 'root' : p.uid === null || p.uid === undefined ? 'unknown' : `uid ${p.uid}`,
            note: '监听者进程不可见（多半由其他用户运行），端口本身是内核事实',
          },
        })
        addEdge(id, hostNodeId, 'runs_on', true, 'kernel LISTEN socket')
      }
      attachPort(id, p.port)
      return id
    }

    /** Which service (or bare listener) is behind a port on this machine. */
    function serviceForPort(port) {
      if (!port) return ''
      // A published container port belongs to the container, not to whichever
      // docker-proxy process happens to hold the socket.
      const pub = publishedBy.get(Number(port))
      if (pub) return pub.id
      for (const p of s.ports || []) {
        if (p.port !== port) continue
        if (p.unit) return serviceId(host.hostname, p.unit)
        if (p.container) return containerSvcId.get(p.container) || serviceId(host.hostname, `docker-${p.container}`)
        if (p.proc) return serviceId(host.hostname, `proc-${p.proc}`)
        return ensureListener(p)
      }
      return ''
    }

    for (const p of s.ports || []) {
      let target = ''
      if (publishedBy.has(p.port)) target = publishedBy.get(p.port).id
      else if (p.unit) target = serviceId(host.hostname, p.unit)
      else if (p.container) target = containerSvcId.get(p.container) || serviceId(host.hostname, `docker-${p.container}`)
      else if (p.proc) {
        const id = serviceId(host.hostname, `proc-${p.proc}`)
        addNode({
          id,
          type: 'service',
          name: p.proc,
          host: hostNodeId,
          attrs: { kind: 'process', state: 'running' },
        })
        addEdge(id, hostNodeId, 'runs_on', true, 'process owns socket')
        target = id
      }
      if (!target) continue
      attachPort(target, p.port)
    }

    /* the docker hop itself: published host port → container */
    for (const [port, pub] of publishedBy) {
      const container = nodes.get(pub.id)
      if (container) {
        const list = Array.isArray(container.attrs.publishedPorts) ? container.attrs.publishedPorts : []
        if (!list.includes(port)) list.push(port)
        container.attrs.publishedPorts = list.sort((a, b) => a - b)
      }
    }

    /* tunnels: route to the service on localPort, and depend on the relay */
    for (const t of s.tunnels || []) {
      addNode({
        id: t.id,
        type: 'tunnel',
        name: t.name,
        host: hostNodeId,
        attrs: {
          type: t.type,
          localIP: t.localIP,
          localPort: t.localPort,
          remotePort: t.remotePort,
          domains: t.domains,
          serverAddr: t.serverAddr || '',
          serverPort: t.serverPort || 0,
          source: t.source,
        },
      })
      addEdge(t.id, hostNodeId, 'runs_on', true, 'frpc config')
      const target = serviceForPort(t.localPort)
      if (target) addEdge(t.id, target, 'routes_to', true, `frpc localPort ${t.localPort}`)
      else warnings.push(`断链：隧道 ${t.name} 指向 ${t.localIP}:${t.localPort}，本机没有进程在监听`)

      for (const domain of t.domains || []) {
        const id = `domain:${domain}`
        addNode({ id, type: 'domain', name: domain, attrs: { via: 'frp' } })
        addEdge(id, t.id, 'routes_to', true, 'frpc customDomains')
      }

      // The tunnel dials a relay; if that relay is a machine we know, the
      // dependency is real and cross-machine: kill the relay, the tunnel dies.
      if (t.serverAddr) {
        const info = addrIndex.get(String(t.serverAddr).toLowerCase())
        const relayId = info
          ? ensureKnownHost(info)
          : hostId(t.serverAddr)
        if (!info) {
          addNode({
            id: relayId,
            type: 'host',
            name: t.serverAddr,
            source: 'scan',
            attrs: { addr: t.serverAddr, status: 'external', note: 'frpc 服务端，本机没有它的扫描凭据' },
          })
        }
        addEdge(t.id, relayId, 'tunnels_via', true, `frpc serverAddr ${t.serverAddr}:${t.serverPort || '?'}`)
      }
    }

    /* nginx vhosts */
    for (const d of s.domains || []) {
      addNode({
        id: d.id,
        type: 'domain',
        name: d.fqdn,
        host: hostNodeId,
        attrs: { source: d.source, listens: d.listens, ...(d.root ? { root: d.root } : {}) },
      })
      // Two facts, both worth having: which port actually serves this name, and
      // which backend it lands on. Without the first, "nginx asks on :443 dies"
      // looks harmless; without the second, the hop through nginx hides the app.
      for (const l of d.listens || []) {
        const port = Number(String(l).split(':').pop()) || 0
        const front = port ? serviceForPort(port) : ''
        if (front && front !== d.id) addEdge(d.id, front, 'served_by', true, `nginx listen ${l}`)
      }
      for (const target of d.targets || []) {
        const hp = parseHostPort(target)
        if (!hp) continue
        const svc = serviceForPort(hp.port)
        if (svc) addEdge(d.id, svc, 'routes_to', true, `nginx proxy_pass ${target}`)
        else addEdge(d.id, hostNodeId, 'routes_to', false, `nginx proxy_pass ${target}（未匹配到监听进程）`)
      }
    }

    /* proxy bindings: a front door that forwards to a service behind it */
    for (const p of s.proxies || []) {
      const back = serviceForPort(p.targetPort)
      if (!back) {
        warnings.push(`断链：代理 ${p.name} 指向 ${p.targetHost}:${p.targetPort}，本机没有进程在监听`)
        continue
      }
      const front = p.frontPort ? serviceForPort(p.frontPort) : ''
      if (!front) continue
      addEdge(front, back, 'proxies_to', true, p.via ? `代理转发（${p.via}）` : '代理转发')
    }

    /* agents: bind to endpoints, run on their host */
    for (const a of s.agents || []) {
      addNode({
        id: a.id,
        type: 'agent',
        name: a.name,
        host: hostNodeId,
        attrs: {
          kind: a.kind,
          configPath: a.configPath,
          baseUrls: a.baseUrls,
          models: a.models,
          // an agent installed machine-wide but configured elsewhere is still an
          // agent on this machine, and the picture has to name which one
          ...(a.keyRef ? { keyRef: a.keyRef } : {}),
          ...(a.binary ? { binary: a.binary } : {}),
          ...(a.installed ? { installed: true } : {}),
          ...(a.note ? { note: a.note } : {}),
          ...(a.via ? { via: a.via } : {}),
        },
      })
      addEdge(a.id, hostNodeId, 'runs_on', true, a.configPath ? 'config file on disk' : 'binary on disk')
      for (const url of a.baseUrls || []) {
        const hp = parseHostPort(url)
        const endpointId = `endpoint:${url}`
        addNode({
          id: endpointId,
          type: 'endpoint',
          name: url,
          attrs: { url, host: hp?.host || '', port: hp?.port || 0, scheme: hp?.scheme || '' },
        })
        addEdge(a.id, endpointId, 'binds', true, `配置里写着 ${url}`)

        if (!hp) continue
        const key = hp.host.toLowerCase()
        const isSelf = isLocalName(hp.host, localNames)
        const known = isSelf ? null : addrIndex.get(key)
        if (isSelf) {
          const svc = serviceForPort(hp.port)
          if (svc) addEdge(endpointId, svc, 'routes_to', true, '本机端口命中')
          else warnings.push(`断链：${a.name} 指向本机 ${hp.host}:${hp.port}，没有进程监听`)
        } else if (known) {
          // The agent talks to another machine we scan: an endpoint that lands
          // on a host node is enough to make "who uses that box" answerable.
          addEdge(endpointId, ensureKnownHost(known), 'routes_to', false, `URL 主机名命中已知主机 ${hp.host}`)
        } else {
          const domainNode = `domain:${hp.host}`
          if (nodes.has(domainNode)) addEdge(endpointId, domainNode, 'resolves_to', true, 'URL 主机名命中已知域名')
          else {
            addNode({
              id: `domain:${hp.host}`,
              type: 'domain',
              name: hp.host,
              source: 'scan',
              attrs: { via: 'external', resolved: 'unknown' },
            })
            addEdge(endpointId, `domain:${hp.host}`, 'resolves_to', false, 'URL 主机名，本机无法确认其解析')
          }
        }
      }
    }

    /* certs */
    for (const c of s.certs || []) {
      addNode({
        id: c.id,
        type: 'cert',
        name: c.name,
        host: hostNodeId,
        attrs: { path: c.path, expiresInDays: c.expiresInDays },
      })
      const domainNode = `domain:${c.name}`
      if (nodes.has(domainNode)) addEdge(c.id, domainNode, 'secures', true, '证书名与域名一致')
      else addEdge(c.id, hostNodeId, 'lives_on', true, '证书文件在本机')
    }

    /* key material (metadata only) */
    for (const k of s.keyRefs || []) {
      addNode({
        id: k.id,
        type: 'keyref',
        name: k.name,
        host: hostNodeId,
        attrs: { path: k.path, size: k.size, mtime: k.mtime, note: '只登记存在与位置，不存内容' },
      })
      addEdge(k.id, hostNodeId, 'lives_on', true, '文件在本机')
    }

    // a service that exists in the state but produced no node would be invisible
    for (const [id] of services) if (!nodes.has(id)) warnings.push(`服务 ${id} 没有进图`)
  }

  if (local) ingestHost(state, localId)
  for (const r of remotes) ingestHost(r, remoteIds.get(r))

  /* declared layer: human assertions, still marked as assertions */
  for (const entity of declared?.entities || []) {
    if (!entity?.id && !entity?.name) continue
    const id = entity.id || `${entity.type || 'note'}:${entity.name}`
    addNode({
      id,
      type: entity.type || 'note',
      name: entity.name || id,
      host: entity.host || '',
      source: 'declared',
      attrs: { ...(entity.attrs || {}), declared: true, note: entity.note || '' },
    })
  }
  for (const e of declared?.edges || []) {
    if (!e?.from || !e?.to) continue
    addEdge(e.from, e.to, e.type || 'depends_on', true, `人工声明：${e.note || e.type || 'depends_on'}`)
  }

  const list = [...nodes.values()].map(n => ({
    ...n,
    degree: edges.filter(e => e.from === n.id || e.to === n.id).length,
  }))
  list.sort((a, b) => (TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type)) || a.name.localeCompare(b.name))

  const stats = {}
  for (const n of list) stats[n.type] = (stats[n.type] || 0) + 1
  // Remote hosts from ~/.ssh/config have no edges by nature; listing them as
  // orphans would bury the ones that really are disconnected.
  const isolated = list
    .filter(n => n.degree === 0)
    .filter(n => !(n.type === 'host' && ['remote', 'reachable', 'unreachable', 'external', 'known'].includes(n.attrs?.status)))
    .map(n => n.id)

  /**
   * The counts describe the fleet as drawn: they are read off the host nodes, so
   * a number can never disagree with a dot. A machine that was not materialised
   * has no count either — the host list is a history, and counting its leftovers
   * as "down" was what made the panel look like it was failing.
   *
   * "Not answering" and "over the scan budget" stay separate facts: the budget
   * only covers the hosts it attempted, so `online` is what the budget is
   * measured against.
   */
  const hostNodes = list.filter(n => n.type === 'host')
  const silentHosts = hostNodes.filter(n => n.attrs?.status === 'unreachable')
  // `fromProfile` hosts have no ssh alias, so they are never scanned and never
  // belong in a "reachable but not scanned" count they could never satisfy.
  const online = hostNodes
    .filter(n => n.attrs?.status === 'reachable' && !n.attrs?.fromProfile)
    .map(n => n.name)
  const offline = silentHosts.filter(n => !n.attrs?.intermittent).map(n => n.name)
  const intermittentOffline = silentHosts.filter(n => n.attrs?.intermittent).map(n => n.name)

  return {
    version: 1,
    builtAt: Date.now(),
    scanAt,
    hostId: localId,
    nodes: list,
    edges,
    stats: {
      nodes: list.length,
      edges: edges.length,
      hard: edges.filter(e => e.hard).length,
      guessed: edges.filter(e => !e.hard).length,
      byType: stats,
      isolated,
      warnings,
      hosts: list.filter(n => n.type === 'host').length,
      remoteScanned: remotes.length,
      online,
      offline,
      intermittentOffline,
    },
  }
}
