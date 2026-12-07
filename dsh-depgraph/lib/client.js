/**
 * dsh-depgraph - client half: the 3D dependency sandbox.
 *
 * Self-contained: no graphics library, no CSS framework. Positions are laid out
 * once per scan in 3D (type clusters + spring relaxation), then projected with a
 * hand-written perspective camera each frame. Nodes glow, hard edges carry
 * flowing particles, and a diff from the last scan stays visible for a while so
 * "what changed" is something you see rather than something you read.
 */
window.__ModuleLoader__.load({
  id: 'dsh-depgraph',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const PANEL_ID = 'dsh-depgraph'
    const inject = ['slots', 'layout']
    const TAU = Math.PI * 2

    /* ------------------------------- types -------------------------------- */

    const TYPE_ORDER = ['host', 'service', 'port', 'tunnel', 'relay', 'endpoint', 'agent', 'domain', 'cert', 'keyref', 'note']

    const TYPE_META = {
      host: { label: '设备', color: '#3b82f6' },
      service: { label: '服务', color: '#22d3ee' },
      port: { label: '端口', color: '#0ea5e9' },
      tunnel: { label: '隧道', color: '#2dd4bf' },
      relay: { label: '中转', color: '#a855f7' },
      endpoint: { label: 'API', color: '#8b5cf6' },
      agent: { label: '智能体', color: '#f59e0b' },
      domain: { label: '域名', color: '#22c55e' },
      cert: { label: '证书', color: '#4ade80' },
      keyref: { label: '密钥', color: '#94a3b8' },
      note: { label: '备注', color: '#64748b' },
    }

    const ATTR_LABEL = {
      alias: '别名', port: '端口', ports: '端口', listen: '监听', address: '地址', ip: '地址',
      pid: '进程号', comm: '进程', unit: 'systemd 单元', container: '容器', image: '镜像',
      protocol: '协议', localPort: '本地端口', remotePort: '远端端口', serverAddr: '服务端',
      serverPort: '服务端端口', upstream: '上游', upstreams: '上游', models: '模型',
      baseUrl: '地址', provider: '提供方', keyEnv: '密钥环境变量', keyFile: '密钥文件',
      expiresInDays: '剩余天数', subject: '证书主体', issuer: '签发者', fingerprint: '指纹',
      path: '路径', reachable: '可达', diskPct: '磁盘占用%', uptime: '已运行', version: '版本',
      domain: '域名', target: '目标', via: '经由', host: '主机', user: '用户', note: '备注',
      declared: '人工声明', source: '来源', type: '类型', scheme: '协议', file: '文件',
      configPath: '配置', args: '参数', serve: '服务', dirs: '目录', vhost: '站点',
      provider_: '提供方', root: '根目录', server: '服务器', token: '令牌名',
      reachableHosts: '可连主机', unreachableHosts: '连不上主机', listeningPorts: '监听端口',
      sshConfig: '主机清单', intermittent: '会关机', intermittentHosts: '会关机的主机',
      ignoredHosts: '旧记录（未入图）', sshAliases: '本机别名', addrs: '本机地址',
      hostname: '主机名', fromProfile: '手工登记（不被扫描）', scannedRemotely: '远端扫描',
      scanMs: '扫描耗时(ms)',
      binary: '程序', installed: '已安装', procs: '进程数',
      socketTable: '连接表', processes: '可见进程', processCount: '进程总数',
      domains: '域名列表', listens: '监听', resolved: '解析', url: '地址',
      listeningCount: '监听数', owner: '属主', kind: '种类', uid: '属主 uid', model: '模型',
      baseUrls: '绑定地址', models: '模型列表', keyRef: '密钥位置', localIP: '本地地址',
      localPort: '本地端口', remotePort: '远端端口', image: '镜像', containerId: '容器',
      unit: 'systemd 单元', pid: '进程号', comm: '进程', ports: '端口', addr: '地址',
      state: '状态', os: '系统', kernel: '内核', cpu: 'CPU', cores: '核数', memGB: '内存GB',
      status: '状态', expiresInDays: '剩余天数', fingerprint: '指纹', subject: '证书主体',
      issuer: '签发者', size: '大小', mtime: '修改时间', ip: '地址', alias: '别名', protocol: '协议',
      desc: '说明',
    }

    const tmeta = t => TYPE_META[t] || { label: t || '未知', color: '#64748b' }

    // What a host's status actually means, in words. The raw values are the
    // scanner's vocabulary; nobody should have to learn it to read the panel.
    const STATUS_LABEL = {
      local: '本机',
      remote: '已远端扫描',
      reachable: '能连上（本次没扫）',
      unreachable: '端口连不上',
      external: '只出现在别人的配置里',
      known: '在清单里被引用，但没扫到',
    }

    const RISK_META = {
      red: { label: '高风险', note: '会断链或必须重配', color: '#f87171' },
      yellow: { label: '中风险', note: '需要重启或改配置', color: '#fbbf24' },
      green: { label: '仅提示', note: '只有推断关系，人工确认', color: '#4ade80' },
      none: { label: '无下游影响', note: '没有东西依赖它，它自己依赖别人', color: '#64748b' },
    }

    // laya verdicts, in human words
    const AUDIT_META = {
      pass: { label: '通过', color: '#4ade80', note: '确定性检查没发现问题' },
      record: { label: '记录', color: '#94a3b8', note: '有提示项（端口声称冲突、漂移、图龄偏旧），不影响放行' },
      warn: { label: '警告', color: '#fbbf24', note: '有问题，但没到必须停的程度' },
      block: { label: '拦截', color: '#f87171', note: '有必须处理的问题（证书临期最典型）' },
    }

    /* ------------------------------- utils -------------------------------- */

    const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

    function hashStr(s) {
      let x = 2166136261
      for (let i = 0; i < s.length; i++) {
        x ^= s.charCodeAt(i)
        x = Math.imul(x, 16777619)
      }
      return (x >>> 0) / 4294967296
    }

    function hexA(hex, a) {
      const n = parseInt(String(hex).slice(1), 16)
      return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
    }

    function relTime(ts) {
      if (!ts) return '从未'
      const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
      if (s < 45) return '刚刚'
      if (s < 3600) return `${Math.round(s / 60)} 分钟前`
      if (s < 86400) return `${Math.round(s / 3600)} 小时前`
      return `${Math.round(s / 86400)} 天前`
    }

    function fmtVal(v, key) {
      if (v === null || v === undefined || v === '') return '—'
      if (typeof v === 'boolean') return v ? '是' : '否'
      if (key === 'status' && typeof v === 'string' && STATUS_LABEL[v]) return STATUS_LABEL[v]
      if (Array.isArray(v)) {
        if (!v.length) return '—'
        return v.map(x => (x && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' · ')
      }
      if (typeof v === 'object') return JSON.stringify(v)
      return String(v)
    }

    function mulberry(seed) {
      let a = seed >>> 0
      return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
      }
    }

    async function getJson(url) {
      const res = await fetch(url, { headers: { accept: 'application/json' }, credentials: 'same-origin' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
      return body
    }

    async function postJson(url, payload) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload || {}),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
      return body
    }

    /* -------------------------------- icons -------------------------------- */

    const ICON_PATHS = {
      graph: 'M5 6.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm14 3a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM7 20.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm0-3V8.5m2 8 8.2-4.3M7.6 7.2l8.8 1.9',
      refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4',
      orbit: 'M12 3c4.5 0 8 4 8 9s-3.5 9-8 9-8-4-8-9 3.5-9 8-9Zm0 4a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z',
      target: 'M12 3v3m0 12v3M3 12h3m12 0h3M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
      close: 'M6 6l12 12M18 6L6 18',
      copy: 'M9 9h9v11H9zM6 15H5V4h9v1',
      alert: 'M12 4l9 16H3l9-16Zm0 5v6m0 3h.01',
      spark: 'M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5 10.1 12 4.5 10l5.6-1.4L12 3Z',
      flow: 'M4 7h9m0 0-2.6-2.6M13 7l-2.6 2.6M20 17h-9m0 0 2.6-2.6M11 17l2.6 2.6',
    }

    function Icon({ name, size = 15, strokeWidth = 1.7, color }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: color || 'currentColor', strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', style: { flex: 'none' },
      }, h('path', { d: ICON_PATHS[name] || ICON_PATHS.spark }))
    }

    /* ------------------------------- engine -------------------------------- */

    class Engine {
      constructor(canvas, handlers) {
        this.canvas = canvas
        this.ctx = canvas.getContext('2d')
        this.handlers = handlers || {}
        this.nodes = []
        this.edges = []
        this.pos = new Map()
        this.proj = new Map()
        this.ghosts = []
        this.selected = null
        this.highlight = null
        this.marks = new Map()
        this.markAt = 0
        this.typeFilter = null
        this.query = ''
        // node ids that carry choice memory (decisions.jsonl): drawn with a
        // soft gold ring, so "I have decided something here before" is visible
        this.decisionNodes = null
        // gate audit findings keyed by node id: a red/yellow ring marks a node
        // the deterministic gate flagged (cert expiring, dangling ref, …)
        this.auditMarks = null
        // overview granularity: when on, the page feeds a hostAggregated
        // projection and type filtering is bypassed (every node is a host)
        this.overviewMode = false
        this.autoRotate = true
        this.yaw = 0.62
        this.pitch = -0.24
        this.zoom = 1
        this.dist = 1000
        this.cloudR = 220
        this.hover = null
        this.pointers = new Map()
        this.drag = null
        this.pinch = null
        this.size = { w: 1, h: 1 }
        this.dpr = 1
        this.running = true
        this.raf = 0
        this.stars = []
        this.lastFrame = 0
        const rand = mulberry(20261028)
        for (let i = 0; i < 230; i++) {
          this.stars.push({ u: rand(), v: rand(), r: 0.4 + rand() * 1.35, ph: rand() * TAU, sp: 0.4 + rand() })
        }
        this.bind()
        this.resize()
        this.loop = this.loop.bind(this)
        this.raf = requestAnimationFrame(this.loop)
      }

      /* ------------------------------ lifecycle ----------------------------- */

      destroy() {
        this.running = false
        cancelAnimationFrame(this.raf)
        this.unbind()
      }

      resize() {
        const el = this.canvas
        if (!el) return
        const rect = el.getBoundingClientRect()
        const w = Math.max(1, Math.round(rect.width))
        const hgt = Math.max(1, Math.round(rect.height))
        const dpr = Math.min(2.5, window.devicePixelRatio || 1)
        if (w === this.size.w && hgt === this.size.h && dpr === this.dpr) return
        this.size = { w, h: hgt }
        this.dpr = dpr
        el.width = Math.round(w * dpr)
        el.height = Math.round(hgt * dpr)
        this.updateCamera()
      }

      /* -------------------------------- data -------------------------------- */

      setGraph(graph) {
        this.nodes = (graph?.nodes || []).slice()
        this.edges = (graph?.edges || []).slice()
        const ids = new Set(this.nodes.map(n => n.id))
        for (const id of Array.from(this.pos.keys())) if (!ids.has(id)) this.pos.delete(id)
        this.syncLayout()
      }

      /** Keep where a removed node used to be, so it can fade out in place. */
      captureGhosts(list) {
        const now = Date.now()
        const items = (list || []).slice(0, 12)
        for (const item of items) {
          const p = this.pos.get(item.id)
          if (!p) continue
          this.ghosts.push({ id: item.id, name: item.name, type: item.type, x: p.x, y: p.y, z: p.z, born: now })
        }
        if (this.ghosts.length > 12) this.ghosts = this.ghosts.slice(-12)
      }

      markDiff(delta) {
        this.marks.clear()
        if (!delta || delta.first) return
        for (const n of delta.added || []) this.marks.set(n.id, 'add')
        for (const n of delta.changed || []) this.marks.set(n.id, 'chg')
        this.markAt = Date.now()
      }

      setSelected(id) {
        this.selected = id || null
      }

      setHighlight(ids) {
        this.highlight = ids && ids.size ? ids : null
      }

      setTypeFilter(set) {
        this.typeFilter = set && set.size ? set : null
      }

      setDecisionNodes(ids) {
        this.decisionNodes = ids && ids.length ? new Set(ids) : null
      }

      /**
       * Gate findings → a per-node mark. Only findings that name a node get a
       * ring; graph-wide ones (port conflict, drift) live in the quality panel.
       * The worst level wins when several findings hit one node.
       */
      setAuditMarks(findings) {
        const rank = { block: 3, warn: 2, record: 1 }
        const map = new Map()
        for (const f of findings || []) {
          if (!f || !f.nodeId) continue
          const cur = map.get(f.nodeId)
          if (!cur || (rank[f.level] || 0) > (rank[cur.level] || 0)) {
            map.set(f.nodeId, { level: f.level, rule: f.rule, message: f.message })
          }
        }
        this.auditMarks = map.size ? map : null
      }

      setOverviewMode(on) {
        this.overviewMode = !!on
      }

      setQuery(q) {
        this.query = String(q || '').trim().toLowerCase()
      }

      resetView() {
        this.yaw = 0.62
        this.pitch = -0.24
        this.zoom = 1
      }

      fit() {
        this.resetView()
      }

      zoomBy(factor) {
        this.zoom = clamp(this.zoom * factor, 0.45, 3.4)
        this.updateCamera()
      }

      /* ------------------------------- layout ------------------------------- */

      syncLayout() {
        const nodes = this.nodes
        const types = TYPE_ORDER.filter(t => nodes.some(n => n.type === t))
        for (const n of nodes) if (!types.includes(n.type)) types.push(n.type)
        const dirs = new Map()
        const count = Math.max(1, types.length)
        types.forEach((t, i) => {
          const y = 1 - ((i + 0.5) * 2) / count
          const r = Math.sqrt(Math.max(0, 1 - y * y))
          const phi = i * Math.PI * (3 - Math.sqrt(5))
          dirs.set(t, { x: Math.cos(phi) * r, y, z: Math.sin(phi) * r })
        })
        for (const n of nodes) {
          if (this.pos.has(n.id)) continue
          const d = dirs.get(n.type) || { x: 0, y: 0, z: 0 }
          const a = hashStr(n.id)
          const b = hashStr(`${n.id}#y`)
          const c = hashStr(`${n.id}#z`)
          const spread = nodes.length > 90 ? 130 : 160
          this.pos.set(n.id, {
            x: d.x * 195 + (a - 0.5) * spread,
            y: d.y * 195 + (b - 0.5) * spread,
            z: d.z * 195 + (c - 0.5) * spread,
          })
        }
        // A layout failure must never blank the page: the nodes are already
        // placed, so keep them and carry on drawing.
        try {
          this.relax()
        } catch (error) {
          this.lastLayoutError = error instanceof Error ? error.message : String(error)
        }
        this.normalize()
      }

      relax() {
        const arr = this.nodes.map(n => this.pos.get(n.id)).filter(Boolean)
        if (arr.length < 2) return
        const idx = new Map(this.nodes.map((n, i) => [n.id, i]))
        const springs = []
        for (const e of this.edges) {
          const a = idx.get(e.from)
          const b = idx.get(e.to)
          if (a == null || b == null) continue
          if (!arr[a] || !arr[b]) continue
          // "runs_on the local host" is true of almost everything and carries no
          // layout meaning: it would fold the whole graph into a star.
          const weight = e.type === 'runs_on' ? 0.12 : e.type === 'lives_on' ? 0.2 : 1
          springs.push([a, b, weight])
        }
        // Weak gravity towards the centre of each type: without it the "runs_on
        // host" edges pull everything into a flat star and the 3D view has no
        // depth left. With it, the cloud keeps type clusters that overlap a
        // little - the picture reads as "types near each other", not as a
        // partition.
        const typeCentre = new Map()
        const typeCount = new Map()
        for (let i = 0; i < arr.length; i++) {
          const t = this.nodes[i]?.type || 'note'
          if (!typeCentre.has(t)) { typeCentre.set(t, { x: 0, y: 0, z: 0 }); typeCount.set(t, 0) }
          const c = typeCentre.get(t)
          c.x += arr[i].x; c.y += arr[i].y; c.z += arr[i].z
          typeCount.set(t, typeCount.get(t) + 1)
        }
        for (const [t, c] of typeCentre) {
          const n = typeCount.get(t) || 1
          c.x /= n; c.y /= n; c.z /= n
        }

        const MIN = 56
        const L = 98
        const iters = arr.length > 140 ? 110 : 180
        for (let it = 0; it < iters; it++) {
          const cool = 1 - it / (iters + 12)
          for (let i = 0; i < arr.length; i++) {
            const a = arr[i]
            for (let j = i + 1; j < arr.length; j++) {
              const b = arr[j]
              let dx = a.x - b.x
              let dy = a.y - b.y
              let dz = a.z - b.z
              let d2 = dx * dx + dy * dy + dz * dz
              if (d2 < 0.01) {
                dx = ((i % 5) - 2) * 0.7 + 0.3
                dy = ((j % 7) - 3) * 0.7 + 0.3
                dz = 0.6
                d2 = dx * dx + dy * dy + dz * dz
              }
              if (d2 > 110000) continue
              const d = Math.sqrt(d2)
              const ux = dx / d
              const uy = dy / d
              const uz = dz / d
              const push = d < MIN ? (MIN - d) * 0.42 * cool : (220 / d2) * cool
              a.x += ux * push
              a.y += uy * push
              a.z += uz * push
              b.x -= ux * push
              b.y -= uy * push
              b.z -= uz * push
            }
          }
          for (const [i, j, weight] of springs) {
            const a = arr[i]
            const b = arr[j]
            const dx = b.x - a.x
            const dy = b.y - a.y
            const dz = b.z - a.z
            const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1
            const f = (d - L) * 0.035 * cool * weight
            const ux = dx / d
            const uy = dy / d
            const uz = dz / d
            a.x += ux * f
            a.y += uy * f
            a.z += uz * f
            b.x -= ux * f
            b.y -= uy * f
            b.z -= uz * f
          }
          // type gravity
          for (let i = 0; i < arr.length; i++) {
            const c = typeCentre.get(this.nodes[i]?.type || 'note')
            if (!c) continue
            const g = 0.028 * cool
            arr[i].x += (c.x - arr[i].x) * g
            arr[i].y += (c.y - arr[i].y) * g
            arr[i].z += (c.z - arr[i].z) * g
          }
          for (const p of arr) {
            p.x *= 0.9993
            p.y *= 0.9993
            p.z *= 0.9993
          }
        }
      }

      normalize() {
        const arr = Array.from(this.pos.values())
        if (!arr.length) return
        // centre the cloud on the origin, so the camera can look at it directly
        let cx = 0
        let cy = 0
        let cz = 0
        for (const p of arr) { cx += p.x; cy += p.y; cz += p.z }
        cx /= arr.length
        cy /= arr.length
        cz /= arr.length
        for (const p of arr) { p.x -= cx; p.y -= cy; p.z -= cz }

        // The 90th percentile radius is what the eye reads as "the edge of the
        // cloud"; scaling by the maximum would shrink everything to a dot.
        const radii = arr.map(p => Math.sqrt(p.x * p.x + p.y * p.y + p.z * p.z)).sort((a, b) => a - b)
        const p90 = radii[Math.min(radii.length - 1, Math.floor(radii.length * 0.9))] || 1
        const target = arr.length > 90 ? 320 : arr.length > 34 ? 265 : arr.length > 6 ? 205 : 140
        const k = target / Math.max(1, p90)
        if (!(k > 0.02 && k < 60)) return
        for (const p of arr) {
          p.x *= k
          p.y *= k
          p.z *= k
        }
        // how far the camera must stay for the cloud to fill the frame
        this.cloudR = target
        this.updateCamera()
      }

      /**
       * Put the camera at the distance where the cloud's own radius covers a
       * comfortable part of the shorter screen axis. Recomputed on resize, so
       * the graph fills a phone screen and a desktop screen equally well.
       */
      updateCamera() {
        const R = this.cloudR || 220
        const base = Math.min(this.size.w, this.size.h * 0.94)
        if (!base) return
        const focal = base * 1.12 * this.zoom
        const want = base * 0.40
        const d = (focal * R) / want - R
        this.dist = Math.max(140, d)
        // the notice cards cover the top of the stage: shift the view down so
        // the cloud is not hidden behind them
        this.offsetY = this.size.w < 720 ? this.size.h * 0.12 : 0
      }

      /* ------------------------------ picking ------------------------------- */

      localPoint(ev) {
        const rect = this.canvas.getBoundingClientRect()
        return { x: ev.clientX - rect.left, y: ev.clientY - rect.top }
      }

      pick(ev) {
        const p = this.localPoint(ev)
        let best = null
        let bestD = 1e9
        for (const [id, q] of this.proj) {
          if (q.alpha < 0.2) continue
          const d = Math.hypot(p.x - q.x, p.y - q.y)
          const limit = Math.max(9, q.r * 1.9)
          if (d > limit) continue
          if (d < bestD - 0.5 || (Math.abs(d - bestD) <= 0.5 && best && q.depth < best.depth)) {
            best = { id, depth: q.depth }
            bestD = d
          }
        }
        return best ? best.id : null
      }

      /* ------------------------------ pointer ------------------------------- */

      bind() {
        const c = this.canvas
        this.onDown = (ev) => {
          if (ev.pointerType === 'mouse' && ev.button !== 0) return
          try { c.setPointerCapture(ev.pointerId) } catch { /* ignore */ }
          this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
          if (this.pointers.size === 2) {
            const pts = Array.from(this.pointers.values())
            this.pinch = {
              d: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1,
              zoom: this.zoom,
            }
            this.drag = null
          } else {
            this.drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, moved: 0 }
          }
        }
        this.onMove = (ev) => {
          if (!this.pointers.has(ev.pointerId)) {
            if (ev.pointerType === 'mouse') {
              const hit = this.pick(ev)
              if (hit !== this.hover) {
                this.hover = hit
                c.style.cursor = hit ? 'pointer' : 'grab'
                this.handlers.onHover && this.handlers.onHover(hit)
              }
            }
            return
          }
          this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
          if (this.pointers.size === 2 && this.pinch) {
            const pts = Array.from(this.pointers.values())
            const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1
            this.zoom = clamp(this.pinch.zoom * (d / this.pinch.d), 0.45, 3.4)
            return
          }
          if (!this.drag || this.drag.id !== ev.pointerId) return
          const dx = ev.clientX - this.drag.x
          const dy = ev.clientY - this.drag.y
          this.drag.moved += Math.abs(dx) + Math.abs(dy)
          this.drag.x = ev.clientX
          this.drag.y = ev.clientY
          this.yaw += dx * 0.0062
          this.pitch = clamp(this.pitch + dy * 0.005, -1.24, 1.24)
          c.style.cursor = 'grabbing'
        }
        this.onUp = (ev) => {
          const had = this.pointers.delete(ev.pointerId)
          if (this.pointers.size < 2) this.pinch = null
          if (this.drag && this.drag.id === ev.pointerId) {
            const moved = this.drag.moved
            this.drag = null
            if (had && moved < 6) {
              const hit = this.pick(ev)
              this.handlers.onPick && this.handlers.onPick(hit)
            }
          }
          if (!this.pointers.size) c.style.cursor = 'grab'
        }
        this.onWheel = (ev) => {
          ev.preventDefault()
          this.zoomBy(Math.exp(-ev.deltaY * 0.0012))
        }
        c.addEventListener('pointerdown', this.onDown)
        c.addEventListener('pointermove', this.onMove)
        c.addEventListener('pointerup', this.onUp)
        c.addEventListener('pointercancel', this.onUp)
        c.addEventListener('wheel', this.onWheel, { passive: false })
        c.style.cursor = 'grab'
      }

      unbind() {
        const c = this.canvas
        if (!c) return
        c.removeEventListener('pointerdown', this.onDown)
        c.removeEventListener('pointermove', this.onMove)
        c.removeEventListener('pointerup', this.onUp)
        c.removeEventListener('pointercancel', this.onUp)
        c.removeEventListener('wheel', this.onWheel)
      }

      /* -------------------------------- loop -------------------------------- */

      loop(now) {
        if (!this.running) return
        this.raf = requestAnimationFrame(this.loop)
        if (document.hidden) return
        this.resize()
        if (this.autoRotate && !this.drag) this.yaw += 0.0016
        if (this.marks.size && now - this.markAt > 12000) this.marks.clear()
        if (this.ghosts.length && now - this.ghosts[0].born > 9000) {
          this.ghosts = this.ghosts.filter(g => now - g.born <= 9000)
        }
        this.draw(now)
        this.lastFrame = now
      }

      /* -------------------------------- draw -------------------------------- */

      draw(now) {
        const ctx = this.ctx
        const { w, h: hgt } = this.size
        if (!w || !hgt) return
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
        ctx.clearRect(0, 0, w, hgt)

        const bg = ctx.createRadialGradient(w * 0.5, hgt * 0.45, 20, w * 0.5, hgt * 0.5, Math.max(w, hgt) * 0.78)
        bg.addColorStop(0, '#0a1024')
        bg.addColorStop(0.55, '#060a16')
        bg.addColorStop(1, '#02030a')
        ctx.fillStyle = bg
        ctx.fillRect(0, 0, w, hgt)

        for (const s of this.stars) {
          const tw = 0.28 + 0.42 * (0.5 + 0.5 * Math.sin(now * 0.0005 * s.sp + s.ph))
          ctx.fillStyle = `rgba(180,205,255,${tw * 0.5})`
          ctx.beginPath()
          ctx.arc(s.u * w, s.v * hgt, s.r, 0, TAU)
          ctx.fill()
        }

        const base = Math.min(w, hgt * 0.94)
        const focal = base * 1.12 * this.zoom
        const cyw = Math.cos(this.yaw)
        const syw = Math.sin(this.yaw)
        const cp = Math.cos(this.pitch)
        const sp = Math.sin(this.pitch)
        const cx = w / 2
        const cy = hgt / 2 + (this.offsetY || 0)

        const project = (p) => {
          const x1 = p.x * cyw + p.z * syw
          const z1 = -p.x * syw + p.z * cyw
          const y2 = p.y * cp - z1 * sp
          const z2 = p.y * sp + z1 * cp
          const zc = z2 + this.dist
          if (zc < 40) return null
          const s = focal / zc
          return { x: cx + x1 * s, y: cy + y2 * s, s, depth: zc }
        }

        const filter = this.typeFilter
        const q = this.query
        const marks = this.marks
        const markAge = now - this.markAt
        const pulse = 0.5 + 0.5 * Math.sin(now * 0.0035)
        const sel = this.selected
        const chain = this.highlight

        // In overview every node is a host bucket, so type filtering is bypassed.
        const visible = (node) => this.overviewMode ? true : (!filter || filter.has(node.type))
        const matches = (node) => !q || node.name.toLowerCase().includes(q) || node.id.toLowerCase().includes(q)
        const auditMarks = this.auditMarks

        /* --- project every node once --- */
        this.proj = new Map()
        const drawList = []
        for (const node of this.nodes) {
          const p = this.pos.get(node.id)
          if (!p) continue
          const q4 = project(p)
          if (!q4) continue
          let alpha = 1
          if (!visible(node)) alpha = this.selected === node.id ? 0.8 : 0.07
          else if (q && !matches(node)) alpha = this.selected === node.id || (chain && chain.has(node.id)) ? 0.85 : 0.12
          const deg = node.degree || 0
          const r = (5.2 + Math.min(7, Math.sqrt(deg) * 1.7)) * clamp(q4.s, 0.5, 2.2)
          const dorm = node.type === 'host' && (node.attrs?.status === 'unreachable' || node.attrs?.reachable === false)
          const entry = {
            id: node.id, node, x: q4.x, y: q4.y, r, s: q4.s, depth: q4.depth, alpha,
            // A machine in the fleet that does not answer is still part of it,
            // but it should never compete visually with something running
            dead: dorm,
            // ...and one that is off by design is not a fault, so it says so
            asleep: dorm && !!node.attrs?.intermittent,
            color: tmeta(node.type).color,
          }
          this.proj.set(node.id, entry)
          drawList.push(entry)
        }
        drawList.sort((a, b) => b.depth - a.depth)

        /* --- edges --- */
        const edgeList = []
        for (const e of this.edges) {
          const a = this.proj.get(e.from)
          const b = this.proj.get(e.to)
          if (!a || !b) continue
          const inChain = chain ? chain.has(e.from) && chain.has(e.to) : false
          const touchingSel = sel ? e.from === sel || e.to === sel : false
          let alpha = inChain ? 0.62 : touchingSel ? 0.5 : 0.2
          alpha *= Math.min(a.alpha, b.alpha)
          if (alpha < 0.02) continue
          edgeList.push({ e, a, b, alpha, depth: (a.depth + b.depth) / 2, inChain })
        }
        edgeList.sort((x, y) => y.depth - x.depth)

        for (const item of edgeList) {
          const { e, a, b, alpha, inChain } = item
          const color = tmeta(a.node.type).color
          ctx.strokeStyle = inChain ? hexA(color, Math.min(0.95, alpha + 0.25)) : hexA(color, alpha)
          ctx.lineWidth = inChain ? 1.55 : e.hard ? 1 : 0.8
          ctx.setLineDash(e.hard ? [] : [3.5, 4.5])
          ctx.beginPath()
          ctx.moveTo(a.x, a.y)
          ctx.lineTo(b.x, b.y)
          ctx.stroke()
          ctx.setLineDash([])
        }

        /* --- flowing particles on hard edges --- */
        if (this.autoRotate || sel) {
          for (const item of edgeList) {
            const { e, a, b, alpha } = item
            if (!e.hard || alpha < 0.16) continue
            const seed = hashStr(e.key)
            const t = ((now * 0.00016 + seed) % 1 + 1) % 1
            const px = a.x + (b.x - a.x) * t
            const py = a.y + (b.y - a.y) * t
            const rr = clamp(1.7 * Math.min(a.s, b.s), 0.9, 2.6)
            ctx.fillStyle = hexA('#dff6ff', Math.min(0.9, alpha * 1.7))
            ctx.beginPath()
            ctx.arc(px, py, rr, 0, TAU)
            ctx.fill()
          }
        }

        /* --- ghosts of removed nodes --- */
        const ghostBoxes = []
        for (const g of this.ghosts) {
          const age = (now - g.born) / 9000
          const q5 = project(g)
          if (!q5) continue
          const alpha = Math.max(0, 0.72 * (1 - age))
          const r = 6 * clamp(q5.s, 0.5, 2)
          ctx.strokeStyle = hexA('#f87171', alpha)
          ctx.lineWidth = 1.6
          ctx.beginPath()
          ctx.arc(q5.x, q5.y, r + 5, 0, TAU)
          ctx.stroke()
          ctx.beginPath()
          ctx.moveTo(q5.x - 4, q5.y - 4)
          ctx.lineTo(q5.x + 4, q5.y + 4)
          ctx.moveTo(q5.x + 4, q5.y - 4)
          ctx.lineTo(q5.x - 4, q5.y + 4)
          ctx.stroke()
          // the text is the expensive part: draw it only when there is room
          if (alpha > 0.35) {
            ctx.font = '11px ui-sans-serif,system-ui,sans-serif'
            ctx.textAlign = 'center'
            const label = `已消失 ${g.name}`
            const w = ctx.measureText(label).width
            const box = { x: q5.x - w / 2 - 2, y: q5.y - r - 9 - 11, w: w + 4, h: 14 }
            let clash = false
            for (const b of ghostBoxes) {
              if (box.x < b.x + b.w && box.x + box.w > b.x && box.y < b.y + b.h && box.y + box.h > b.y) {
                clash = true
                break
              }
            }
            if (!clash) {
              ghostBoxes.push(box)
              ctx.fillStyle = hexA('#fca5a5', alpha)
              ctx.fillText(label, q5.x, q5.y - r - 9)
            }
          }
        }

        /* --- nodes --- */
        ctx.textAlign = 'center'
        // labels are placed greedily: the first one wins the spot, later ones that
        // would overlap stay anonymous until you look at them
        const labelBoxes = []
        for (const p of drawList) {
          const mark = marks.get(p.id)
          const isSel = sel === p.id
          const isHover = this.hover === p.id
          const inChain = chain ? chain.has(p.id) : false
          const a = clamp(p.alpha * (isSel || isHover ? 1 : inChain ? 1 : 1), 0, 1)
          if (a < 0.05) continue
          const r = p.r * (isSel ? 1.45 : inChain ? 1.18 : 1)
          const color = p.dead ? '#4b5563' : p.color

          if (r > 1.2) {
            const glowR = r * (isSel ? 4.6 : 3.2)
            const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glowR)
            g.addColorStop(0, hexA(color, (p.dead ? 0.14 : 0.34) * a))
            g.addColorStop(0.42, hexA(color, (p.dead ? 0.04 : 0.11) * a))
            g.addColorStop(1, hexA(color, 0))
            ctx.fillStyle = g
            ctx.beginPath()
            ctx.arc(p.x, p.y, glowR, 0, TAU)
            ctx.fill()
          }

          if (p.dead) {
            // hollow: in the ssh config, but nothing answered
            ctx.strokeStyle = hexA(color, 0.85 * a)
            ctx.lineWidth = 1.2
            ctx.setLineDash([2.5, 2.5])
            ctx.beginPath()
            ctx.arc(p.x, p.y, r, 0, TAU)
            ctx.stroke()
            ctx.setLineDash([])
          } else {
            ctx.beginPath()
            ctx.arc(p.x, p.y, r, 0, TAU)
            ctx.fillStyle = hexA(color, 0.92 * a)
            ctx.fill()

            ctx.beginPath()
            ctx.arc(p.x, p.y, r * 0.44, 0, TAU)
            ctx.fillStyle = `rgba(248,252,255,${0.82 * a})`
            ctx.fill()
          }

          // choice memory: a faint gold ring marks nodes the user has decided
          // something about (decisions.jsonl), as in the design doc §12
          if (this.decisionNodes && this.decisionNodes.has(p.id)) {
            ctx.strokeStyle = `rgba(251,191,36,${0.62 * a})`
            ctx.lineWidth = 1.1
            ctx.beginPath()
            ctx.arc(p.x, p.y, r + 2.4, 0, TAU)
            ctx.stroke()
          }

          // gate audit: a red (block) / yellow (warn) ring marks a node the
          // deterministic gate flagged — click it to read the reason (§8)
          const am = auditMarks && auditMarks.get(p.id)
          if (am) {
            const ac = am.level === 'block' ? '#f87171' : am.level === 'warn' ? '#fbbf24' : '#94a3b8'
            const ringA = am.level === 'block' ? 0.55 + 0.4 * pulse : 0.72
            ctx.strokeStyle = hexA(ac, ringA * a)
            ctx.lineWidth = am.level === 'block' ? 2 : 1.5
            ctx.beginPath()
            ctx.arc(p.x, p.y, r + 3.8, 0, TAU)
            ctx.stroke()
            // a small alert dot so the mark reads even without relying on colour
            ctx.fillStyle = hexA(ac, 0.95 * a)
            ctx.beginPath()
            ctx.arc(p.x + r * 0.72, p.y - r * 0.72, 2.4, 0, TAU)
            ctx.fill()
          }

          if (isSel) {
            ctx.strokeStyle = `rgba(255,255,255,${0.85 + 0.15 * pulse})`
            ctx.lineWidth = 1.4
            ctx.setLineDash([4, 3])
            ctx.beginPath()
            ctx.arc(p.x, p.y, r + 7, now * 0.0012, now * 0.0012 + TAU)
            ctx.stroke()
            ctx.setLineDash([])
          } else if (inChain) {
            ctx.strokeStyle = hexA('#ffffff', 0.5)
            ctx.lineWidth = 1
            ctx.beginPath()
            ctx.arc(p.x, p.y, r + 4, 0, TAU)
            ctx.stroke()
          }

          if (mark === 'add') {
            ctx.strokeStyle = hexA('#4ade80', 0.35 + 0.55 * pulse)
            ctx.lineWidth = 2
            ctx.beginPath()
            ctx.arc(p.x, p.y, r + 6 + pulse * 3, 0, TAU)
            ctx.stroke()
          } else if (mark === 'chg') {
            ctx.strokeStyle = hexA('#fbbf24', 0.4 + 0.5 * pulse)
            ctx.lineWidth = 1.8
            ctx.beginPath()
            ctx.arc(p.x, p.y, r + 5, 0, TAU)
            ctx.stroke()
          }

          const showLabel = isSel || isHover || inChain || (!q && !filter) || (q && matches(p.node)) || p.s > 1.02
          if (showLabel && a > 0.28) {
            const fs = clamp(10.5 * clamp(p.s, 0.72, 1.35), 9.5, 15)
            ctx.font = `${isSel ? 600 : 400} ${fs}px ui-sans-serif,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif`
            ctx.textAlign = 'center'
            const rawName = p.node.name.length > 22 ? `${p.node.name.slice(0, 21)}…` : p.node.name
            // overview: a host bucket shows how many entities it stands for
            const ovCount = p.node.attrs?.overviewCount
            const base = ovCount ? `${rawName} ·${ovCount}` : rawName
            const label = p.dead ? `${base} · ${p.asleep ? '会关机' : '不可达'}` : base
            const ly = p.y + r + fs + 1
            // Labels must not pile up: a node whose label would sit on top of
            // one already drawn stays anonymous until you look at it.
            const width = ctx.measureText(label).width
            const box = { x: p.x - width / 2 - 2, y: ly - fs, w: width + 4, h: fs + 3 }
            let clash = false
            if (!isSel && !isHover) {
              for (const b of labelBoxes) {
                if (box.x < b.x + b.w && box.x + box.w > b.x && box.y < b.y + b.h && box.y + box.h > b.y) {
                  clash = true
                  break
                }
              }
            }
            if (clash) continue
            labelBoxes.push(box)
            ctx.fillStyle = `rgba(2,4,10,${0.62 * a})`
            ctx.fillText(label, p.x + 0.6, ly + 0.6)
            ctx.fillStyle = isSel ? '#ffffff' : `rgba(226,235,250,${0.9 * a})`
            ctx.fillText(label, p.x, ly)
          }
        }

        /* --- scan sweep line while a scan is running --- */
        if (this.handlers.isBusy && this.handlers.isBusy()) {
          const y = (now * 0.00022 % 1) * hgt
          const grad = ctx.createLinearGradient(0, y - 60, 0, y + 6)
          grad.addColorStop(0, 'rgba(56,189,248,0)')
          grad.addColorStop(0.85, 'rgba(56,189,248,0.10)')
          grad.addColorStop(1, 'rgba(125,211,252,0.35)')
          ctx.fillStyle = grad
          ctx.fillRect(0, y - 60, w, 66)
        }
      }
    }

    /* -------------------------------- styles ------------------------------- */

    const CSS = `
.dshg-root{
  --g-fg:#e6edf9; --g-fg2:#93a1b8; --g-fg3:#64748b;
  --g-line:rgba(120,150,200,.16); --g-line2:rgba(120,150,200,.09);
  --g-panel:rgba(11,17,32,.86); --g-panel2:rgba(15,23,42,.94);
  --g-accent:#38bdf8; --g-accent2:#8b5cf6;
  --g-red:#f87171; --g-yellow:#fbbf24; --g-green:#4ade80;
  height:100%;display:flex;flex-direction:column;min-height:0;position:relative;
  background:#03050c;color:var(--g-fg);overflow:hidden;
  font-family:ui-sans-serif,-apple-system,"Segoe UI",system-ui,"PingFang SC","Microsoft YaHei",sans-serif;
  font-size:13px;line-height:1.5;-webkit-font-smoothing:antialiased;
}
.dshg-root *{box-sizing:border-box}

.dshg-top{display:flex;align-items:center;gap:12px;padding:0 14px;height:56px;flex:none;
  border-bottom:1px solid var(--g-line);background:linear-gradient(180deg,rgba(13,20,38,.96),rgba(8,12,24,.9));
  position:relative;z-index:4}
.dshg-brand{display:flex;align-items:center;gap:10px;min-width:0}
.dshg-mark{width:30px;height:30px;border-radius:9px;display:grid;place-items:center;flex:none;color:#7dd3fc;
  background:radial-gradient(circle at 30% 25%,rgba(56,189,248,.28),rgba(139,92,246,.16) 60%,rgba(9,14,28,.6));
  border:1px solid rgba(56,189,248,.32);box-shadow:0 0 18px rgba(56,189,248,.18) inset}
.dshg-title{font-size:14.5px;font-weight:650;letter-spacing:.2px;white-space:nowrap;color:#f1f6ff}
.dshg-sub{font-size:11px;color:var(--g-fg3);white-space:nowrap}
.dshg-stats{display:flex;align-items:center;gap:10px;font-size:11.5px;color:var(--g-fg2);margin-left:6px;min-width:0;overflow:hidden}
.dshg-stat b{color:#dbe7fb;font-weight:600}
.dshg-dot{width:3px;height:3px;border-radius:50%;background:var(--g-fg3);flex:none;opacity:.7}
.dshg-spacer{flex:1;min-width:8px}

.dshg-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 11px;
  border:1px solid var(--g-line);border-radius:9px;background:rgba(19,28,48,.72);color:#dbe7fb;
  font-size:12.5px;cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s,color .15s}
.dshg-btn:hover{background:rgba(30,44,74,.9);border-color:rgba(120,160,220,.34)}
.dshg-btn:disabled{opacity:.5;cursor:default}
.dshg-btn.primary{border-color:rgba(56,189,248,.45);color:#e0f2fe;
  background:linear-gradient(180deg,rgba(14,116,144,.55),rgba(8,47,73,.6))}
.dshg-btn.primary:hover{background:linear-gradient(180deg,rgba(14,116,144,.75),rgba(8,47,73,.75))}
.dshg-btn.on{border-color:rgba(139,92,246,.6);color:#ede9fe;background:rgba(76,29,149,.4)}
.dshg-btn.icon{width:30px;padding:0}
.dshg-spin{animation:dshg-spin 1s linear infinite}
@keyframes dshg-spin{to{transform:rotate(360deg)}}

.dshg-chips{display:flex;align-items:center;gap:6px;padding:8px 12px;flex:none;overflow-x:auto;
  border-bottom:1px solid var(--g-line2);background:rgba(6,10,20,.72);scrollbar-width:none;z-index:3}
.dshg-chips::-webkit-scrollbar{display:none}
.dshg-chip{display:inline-flex;align-items:center;gap:5px;height:25px;padding:0 9px;border-radius:999px;flex:none;
  border:1px solid var(--g-line);background:rgba(17,25,44,.6);color:#a9b8d0;font-size:11.5px;cursor:pointer;
  transition:all .14s}
.dshg-chip:hover{border-color:rgba(120,160,220,.36);color:#dbe7fb}
.dshg-chip.on{background:rgba(30,44,74,.9);border-color:rgba(125,211,252,.45);color:#e8f4ff}
.dshg-chip .d{width:7px;height:7px;border-radius:50%;flex:none}
.dshg-chip .n{color:#6b7f9c;font-variant-numeric:tabular-nums;font-size:10.5px}
.dshg-search{margin-left:auto;flex:none;display:flex;align-items:center;gap:6px;height:25px;padding:0 9px;
  border:1px solid var(--g-line);border-radius:999px;background:rgba(10,16,30,.8);min-width:120px}
.dshg-search input{width:104px;border:0;outline:0;background:transparent;color:#dbe7fb;font-size:11.5px;font-family:inherit}
.dshg-search input::placeholder{color:#5b6b85}

.dshg-stage{position:relative;flex:1;min-height:0;overflow:hidden}
.dshg-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none}

.dshg-notices{position:absolute;left:12px;top:12px;display:flex;flex-direction:column;gap:8px;max-width:min(430px,calc(100% - 24px));z-index:2}
.dshg-note{border-radius:11px;border:1px solid var(--g-line);background:var(--g-panel);padding:9px 11px;
  font-size:11.5px;color:#b9c7dd;backdrop-filter:blur(8px);box-shadow:0 10px 26px rgba(0,0,0,.4);position:relative}
.dshg-note.warn{border-color:rgba(248,113,113,.4);background:rgba(48,12,18,.82);color:#fecaca}
.dshg-note.diff{border-color:rgba(125,211,252,.34)}
.dshg-note h4{margin:0 0 4px;font-size:11.5px;font-weight:600;display:flex;align-items:center;gap:5px;color:#e6f2ff}
.dshg-note.warn h4{color:#fecaca}
.dshg-note ul{margin:0;padding-left:15px}
.dshg-note li{margin:1px 0;word-break:break-word}
.dshg-note .x{position:absolute;right:6px;top:6px;background:none;border:0;color:#8fa3bf;cursor:pointer;padding:2px;line-height:0}
.dshg-tagAdd{color:#4ade80}.dshg-tagGone{color:#f87171}.dshg-tagChg{color:#fbbf24}
.dshg-fold{display:none}

.dshg-hint{position:absolute;left:50%;transform:translateX(-50%);bottom:10px;z-index:2;
  font-size:11px;color:#6d7f9c;background:rgba(6,10,20,.6);border:1px solid var(--g-line2);
  border-radius:999px;padding:3px 11px;white-space:nowrap;pointer-events:none}
.dshg-hintExtra{color:#7b8aa3}

.dshg-empty{position:absolute;inset:0;display:grid;place-items:center;z-index:3;pointer-events:none}
.dshg-emptyCard{pointer-events:auto;max-width:340px;text-align:center;padding:22px 24px;border-radius:16px;
  border:1px solid var(--g-line);background:var(--g-panel2);box-shadow:0 24px 60px rgba(0,0,0,.55)}
.dshg-emptyCard h3{margin:10px 0 6px;font-size:15px;color:#eaf2ff}
.dshg-emptyCard p{margin:0 0 14px;font-size:12px;color:#93a1b8;line-height:1.65}

.dshg-card{position:absolute;right:12px;top:12px;bottom:12px;width:336px;max-width:calc(100% - 24px);
  display:flex;flex-direction:column;border-radius:14px;border:1px solid var(--g-line);
  background:var(--g-panel2);backdrop-filter:blur(10px);box-shadow:0 22px 54px rgba(0,0,0,.55);z-index:4;overflow:hidden}
.dshg-cardHead{display:flex;align-items:flex-start;gap:9px;padding:12px 12px 10px;border-bottom:1px solid var(--g-line2);flex:none}
.dshg-cardHead .badge{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 8px;border-radius:999px;
  font-size:10.5px;border:1px solid currentColor;flex:none}
.dshg-cardHead .nm{font-size:13.5px;font-weight:650;color:#f2f7ff;line-height:1.4;word-break:break-word}
.dshg-cardHead .id{font-size:10.5px;color:#6d7f9c;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;margin-top:2px}
.dshg-cardHead .x{background:none;border:0;color:#8fa3bf;cursor:pointer;padding:3px;line-height:0;flex:none}
.dshg-cardBody{flex:1;min-height:0;overflow-y:auto;padding:11px 12px 16px;overscroll-behavior:contain}
.dshg-cardBody::-webkit-scrollbar{width:8px}
.dshg-cardBody::-webkit-scrollbar-thumb{background:rgba(120,150,200,.22);border-radius:8px}

.dshg-sec{margin-bottom:14px}
.dshg-sec h5{margin:0 0 6px;font-size:10.5px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:#6d7f9c;
  display:flex;align-items:center;gap:6px}
.dshg-kv{display:grid;grid-template-columns:84px 1fr;gap:3px 8px;font-size:11.5px}
.dshg-kv .k{color:#7d8ea8}
.dshg-kv .v{color:#cfdcef;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.5}

.dshg-risk{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 9px;border-radius:999px;
  font-size:11px;border:1px solid currentColor;margin-bottom:8px}
.dshg-rel{display:flex;flex-direction:column;gap:3px;margin-bottom:9px}
.dshg-rel .hd{font-size:10.5px;color:#7d8ea8;display:flex;align-items:center;gap:5px;margin-bottom:2px}
.dshg-relItem{display:flex;align-items:flex-start;gap:6px;padding:4px 7px;border-radius:7px;cursor:pointer;
  border:1px solid transparent;font-size:11.5px;color:#c8d6ea;line-height:1.45;text-align:left;background:none;width:100%}
.dshg-relItem:hover{background:rgba(56,120,200,.13);border-color:rgba(120,160,220,.2)}
.dshg-relItem .d{width:6px;height:6px;border-radius:50%;margin-top:5px;flex:none}
.dshg-relItem .act{display:block;font-size:10.5px;color:#7d8ea8;margin-top:1px}
.dshg-relItem .gn{color:#8b9db6;font-size:10px;margin-left:4px}
.dshg-muted{font-size:11px;color:#6d7f9c;padding:2px 0 4px}
.dshg-load{display:flex;align-items:center;gap:7px;font-size:11.5px;color:#8fa3bf;padding:6px 0}

.dshg-toast{position:absolute;left:50%;transform:translateX(-50%);bottom:44px;z-index:6;
  display:flex;align-items:center;gap:7px;padding:8px 14px;border-radius:999px;font-size:12px;
  background:rgba(12,20,36,.94);border:1px solid rgba(125,211,252,.4);color:#e6f4ff;
  box-shadow:0 12px 30px rgba(0,0,0,.5);max-width:calc(100% - 32px)}
.dshg-toast.err{border-color:rgba(248,113,113,.5);color:#fecaca}

.dshg-more{display:flex;align-items:center;gap:9px;width:100%;padding:7px 10px;border:0;border-radius:8px;
  background:transparent;color:inherit;font:inherit;font-size:12.5px;cursor:pointer;text-align:left}
.dshg-more:hover{background:rgba(120,160,220,.12)}
.dshg-moreHint{margin-left:auto;font-size:10.5px;opacity:.55}

/* ------- editor + rehearsal: same panel language as the detail card ------- */
.dshg-modal{position:absolute;inset:0;z-index:9;display:flex;align-items:center;justify-content:center;
  padding:18px;background:rgba(4,8,16,.62);backdrop-filter:blur(3px)}
.dshg-sheet{display:flex;flex-direction:column;width:min(760px,100%);max-height:100%;
  border-radius:14px;border:1px solid var(--g-line);background:rgba(10,17,30,.97);
  box-shadow:0 24px 60px rgba(0,0,0,.6);overflow:hidden}
.dshg-sheet.wide{width:min(920px,100%)}
.dshg-sheetHead{display:flex;align-items:center;gap:9px;padding:12px 14px;border-bottom:1px solid var(--g-line2);flex:none}
.dshg-sheetHead h3{margin:0;font-size:13.5px;font-weight:650;color:#eaf3ff}
.dshg-sheetHead .sub{font-size:11px;color:#6d7f9c}
.dshg-sheetHead .x{margin-left:auto;background:none;border:0;color:#8fa3bf;cursor:pointer;padding:3px;line-height:0}
.dshg-sheetBody{flex:1;min-height:0;overflow-y:auto;padding:12px 14px 16px;overscroll-behavior:contain}
.dshg-sheetFoot{display:flex;align-items:center;gap:8px;padding:10px 14px;border-top:1px solid var(--g-line2);flex:none;
  background:rgba(8,14,26,.9)}
.dshg-tabs{display:flex;gap:6px;margin-bottom:10px}
.dshg-tab{height:26px;padding:0 11px;border-radius:999px;font-size:11.5px;cursor:pointer;
  border:1px solid var(--g-line);background:transparent;color:#9fb3d0}
.dshg-tab.on{border-color:rgba(56,189,248,.5);background:rgba(14,116,144,.35);color:#e0f2fe}
.dshg-form{display:grid;grid-template-columns:96px 104px 1fr 1fr 1.2fr 26px;gap:6px;align-items:center;margin-bottom:6px}
.dshg-form.edges{grid-template-columns:1fr 1fr 104px 1.2fr 26px}
.dshg-form.head{font-size:10.5px;color:#6d7f9c;margin-bottom:4px}
.dshg-cell{display:flex;flex-direction:column;min-width:0}
.dshg-cellLabel{display:none}
.dshg-in,.dshg-sel{width:100%;height:28px;padding:0 8px;border-radius:7px;font-size:11.5px;
  border:1px solid var(--g-line);background:rgba(8,16,30,.9);color:#dbeafe;font-family:inherit;min-width:0}
.dshg-sel{padding:0 4px}
.dshg-in:focus,.dshg-sel:focus{outline:none;border-color:rgba(56,189,248,.55)}
.dshg-del{width:26px;height:26px;border-radius:7px;border:1px solid var(--g-line);background:transparent;
  color:#f0a5a5;cursor:pointer;line-height:0;display:flex;align-items:center;justify-content:center;padding:0}
.dshg-del:hover{background:rgba(120,20,30,.35);border-color:rgba(248,113,113,.45)}
.dshg-add{height:28px;padding:0 11px;border-radius:7px;font-size:11.5px;cursor:pointer;
  border:1px dashed rgba(120,160,220,.4);background:transparent;color:#9fb3d0}
.dshg-add:hover{border-color:rgba(56,189,248,.5);color:#e0f2fe}
.dshg-noteLine{font-size:11px;color:#6d7f9c;margin:2px 0 10px}
.dshg-planRow{display:grid;grid-template-columns:110px 1fr;gap:8px;align-items:center;margin-bottom:8px}
.dshg-planOut{margin-top:12px;border-top:1px solid var(--g-line2);padding-top:10px}
.dshg-planOut h5{margin:0 0 6px;font-size:11px;color:#8fa3bf;font-weight:600;letter-spacing:.04em}
.dshg-chip-lite{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 8px;border-radius:999px;
  font-size:10.5px;border:1px solid var(--g-line);color:#9fb3d0;margin:0 5px 5px 0}
.dshg-empty-line{font-size:11.5px;color:#6d7f9c;padding:4px 0}
.dshg-convRow{display:flex;align-items:center;gap:6px;margin-bottom:6px}
.dshg-miniBtn{flex:none;height:22px;padding:0 9px;border-radius:6px;border:1px solid var(--g-line);
  background:rgba(15,23,42,.6);color:#9fb3d0;font-size:10.5px;cursor:pointer;transition:background .12s,color .12s,border-color .12s}
.dshg-miniBtn:hover{color:#e6edf9}
.dshg-miniBtn.ok:hover{border-color:rgba(74,222,128,.5);color:#bbf7d0;background:rgba(20,83,45,.4)}
.dshg-miniBtn.bad:hover{border-color:rgba(248,113,113,.5);color:#fecaca;background:rgba(127,29,29,.4)}
.dshg-miniBtn:disabled{opacity:.45;cursor:default}
.dshg-ovNote{display:inline-flex;align-items:center;font-size:11.5px;color:#8fa3bf;padding:4px 2px}

@media (max-width:820px){
  .dshg-top{height:auto;padding:9px 11px;flex-wrap:wrap;gap:8px}
  .dshg-stats{order:3;flex-basis:100%;font-size:11px;gap:7px}
  .dshg-sub{display:none}
  .dshg-card{left:0;right:0;top:auto;bottom:0;width:auto;max-width:none;max-height:60vh;
    border-radius:16px 16px 0 0;border-left:0;border-right:0;border-bottom:0}
  .dshg-cardHead{padding:10px 13px 9px}
  .dshg-cardBody{padding-bottom:22px}
  .dshg-hint{display:none}
  .dshg-notices{left:8px;right:8px;top:8px;max-width:none;gap:6px}
  .dshg-search{min-width:0;flex:1}
  .dshg-search input{width:100%}
  /* a phone screen cannot afford two expanded cards over the graph: they
     collapse to one line and open on tap */
  .dshg-note ul{display:none}
  .dshg-note .dshg-fold{display:block;cursor:pointer}
  .dshg-note.open ul{display:block}
  .dshg-note.open .dshg-fold{display:none}
  .dshg-modal{padding:0;align-items:flex-end}
  .dshg-sheet{width:100%;max-height:92%;border-radius:16px 16px 0 0}
  .dshg-form{grid-template-columns:1fr 1fr;gap:5px;padding:8px;border:1px solid var(--g-line);border-radius:9px}
  .dshg-form.head{display:none}
  .dshg-form.edges{grid-template-columns:1fr 1fr}
  .dshg-cellLabel{display:block;font-size:10px;color:#6d7f9c;margin-bottom:3px}
  .dshg-planRow{grid-template-columns:1fr}
}
`

    /* ------------------------------ sub views ------------------------------ */

    function Stat({ label, value }) {
      return h('span', { className: 'dshg-stat' }, `${label} `, h('b', null, value))
    }

    function RelItem({ node, guessed, onPick }) {
      return h('button', {
        type: 'button',
        className: 'dshg-relItem',
        onClick: () => onPick(node.id),
        title: node.id,
      },
        h('span', { className: 'd', style: { background: tmeta(node.type).color } }),
        h('span', null,
          node.name,
          guessed ? h('span', { className: 'gn' }, '推断') : null,
          node.action ? h('span', { className: 'act' }, node.action) : null,
        ),
      )
    }

    function RelBlock({ title, list, guessed, onPick }) {
      if (!list || !list.length) return null
      return h('div', { className: 'dshg-rel' },
        h('div', { className: 'hd' }, title, h('span', { className: 'n' }, String(list.length))),
        list.map(n => h(RelItem, { key: n.id, node: n, guessed, onPick })),
      )
    }

    function DetailCard({ node, impact, loading, onClose, onPick, auditFindings }) {
      const meta = tmeta(node.type)
      const risk = RISK_META[impact?.risk || 'none'] || RISK_META.none
      const attrs = Object.entries(node.attrs || {}).filter(([, v]) => v !== '' && v !== null && v !== undefined)
      const attrsSorted = attrs.sort((a, b) => {
        const rank = k => (k === 'port' || k === 'listen' ? 0 : k === 'host' ? 1 : 2)
        return rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0])
      })
      const warnings = (node._warnings || []).concat([])

      /**
       * A host's status is the one attribute whose raw value means nothing to a
       * reader. Say it in a sentence instead of leaving "unreachable" to be
       * decoded — and be honest about whether it is a fault or by design.
       */
      function statusNote() {
        if (node.type !== 'host') return null
        const a = node.attrs || {}
        const st = a.status
        if (st === 'unreachable') {
          if (a.intermittent) {
            return `连不上：${a.addr || node.name} 的 ${a.port || 22} 端口没有回应。这台机器按设计会关机，所以这不算故障 —— 它只是现在没开机。`
          }
          return `连不上：${a.addr || node.name} 的 ${a.port || 22} 端口没有回应（TCP 探测，不是猜的）。它可能是关机了、IP 变了，或者端口换了。`
        }
        if (st === 'reachable') return '能连上，但这次没扫它（没进扫描预算，或没有可用的扫描凭据）。'
        if (st === 'external') return '只出现在别人的配置里（例如某台机器上的 frpc 服务端），本机没有它的扫描凭据，所以它没有内容。'
        if (st === 'known') return '在主机清单里，有配置引用它，所以它在图上；但这次没有扫描到它（没连上、超出扫描预算，或者没有可用的扫描凭据）。'
        if (st === 'remote') return '已经远端扫描过，内容就是从那台机器上读来的。'
        if (st === 'local') return '本机。'
        return null
      }
      const note = statusNote()

      return h('div', { className: 'dshg-card', onClick: (e) => e.stopPropagation() },
        h('div', { className: 'dshg-cardHead' },
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('span', { className: 'badge', style: { color: meta.color } },
              h('span', { style: { width: 6, height: 6, borderRadius: 9, background: meta.color, display: 'inline-block' } }),
              meta.label),
            h('div', { className: 'nm', style: { marginTop: 5 } }, node.name),
            h('div', { className: 'id' }, node.id),
          ),
          h('button', { className: 'x', onClick: onClose, title: '关闭' }, h(Icon, { name: 'close', size: 15 })),
        ),
        h('div', { className: 'dshg-cardBody' },
          note ? h('div', { className: 'dshg-sec' },
            h('div', { className: 'dshg-note', style: { position: 'relative' } }, note),
          ) : null,
          warnings.length ? h('div', { className: 'dshg-sec' },
            warnings.map((w, i) => h('div', { key: i, className: 'dshg-note warn', style: { position: 'relative' } }, w)),
          ) : null,

          auditFindings && auditFindings.length ? h('div', { className: 'dshg-sec' },
            h('h5', null, '闸门审计'),
            auditFindings.map((f, i) => {
              const c = f.level === 'block' ? '#f87171' : f.level === 'warn' ? '#fbbf24' : '#94a3b8'
              const tag = f.level === 'block' ? '拦截' : f.level === 'warn' ? '警告' : '记录'
              return h('div', { key: i, className: 'dshg-note', style: { position: 'relative' } },
                h('b', { style: { color: c } }, tag), ` · ${f.message}`)
            }),
          ) : null,

          h('div', { className: 'dshg-sec' },
            h('h5', null, '影响评估'),
            loading && !impact
              ? h('div', { className: 'dshg-load' }, h(Icon, { name: 'refresh', size: 13, color: '#7dd3fc' }), '计算中…')
              : h(React.Fragment, null,
                h('span', { className: 'dshg-risk', style: { color: risk.color } },
                  h('span', { style: { width: 6, height: 6, borderRadius: 9, background: risk.color, display: 'inline-block' } }),
                  risk.label, ' · ', risk.note),
                !impact ? h('div', { className: 'dshg-muted' }, '还没有结果。') : null,
                impact ? h(RelBlock, { title: '会影响谁', list: impact.down.hard, onPick }) : null,
                impact ? h(RelBlock, { title: '可能影响（推断）', list: impact.down.guessed, guessed: true, onPick }) : null,
                impact ? h(RelBlock, { title: '它依赖', list: impact.up.hard, onPick }) : null,
                impact ? h(RelBlock, { title: '可能依赖（推断）', list: impact.up.guessed, guessed: true, onPick }) : null,
                impact && !impact.down.hard.length && !impact.down.guessed.length && !impact.up.hard.length && !impact.up.guessed.length
                  ? h('div', { className: 'dshg-muted' }, '这张图里它是孤岛：没有上游，也没有下游。')
                  : null,
                impact && !impact.down.hard.length && !impact.down.guessed.length
                  ? h('div', { className: 'dshg-muted' }, '没有东西依赖它——它变了自己不会断，但下游要跟着它的上游走。')
                  : null,
              ),
          ),

          h('div', { className: 'dshg-sec' },
            h('h5', null, '属性'),
            attrsSorted.length
              ? h('div', { className: 'dshg-kv' },
                attrsSorted.slice(0, 40).map(([k, v]) => h(React.Fragment, { key: k },
                  h('div', { className: 'k' }, ATTR_LABEL[k] || k),
                  h('div', { className: 'v' }, fmtVal(v, k)),
                )),
              )
              : h('div', { className: 'dshg-muted' }, '没有可显示的属性。'),
          ),

          h('div', { className: 'dshg-sec' },
            h('h5', null, '来源'),
            h('div', { className: 'dshg-kv' },
              h('div', { className: 'k' }, '生成方式'),
              h('div', { className: 'v' }, node.source === 'declared' ? '人工声明' : '扫描'),
              h('div', { className: 'k' }, '连接数'),
              h('div', { className: 'v' }, String(node.degree || 0)),
            ),
          ),
        ),
      )
    }

    /* ---------------------- declared layer: a form, not JSON ---------------------- */

    const DECL_TYPES = ['note', 'host', 'service', 'port', 'tunnel', 'relay', 'domain', 'cert', 'endpoint', 'agent', 'keyref']
    const EDGE_TYPES = ['depends_on', 'routes_to', 'proxies_to', 'tunnels_via', 'resolves_to', 'binds', 'runs_on', 'lives_on', 'secures']

    /**
     * The hand-written layer, as a form.
     *
     * Cross-machine facts ("this tunnel exists for that purpose", "this box is
     * the relay for those three") cannot be scanned, so they are declared. Until
     * now that meant editing declared.json by hand, which is exactly the kind of
     * chore that ends with the file going stale.
     *
     * The form never accepts a secret: the server rejects values that look like
     * credentials, and the copy says so, because this layer is meant to record
     * *what connects to what*, not how to log in to it.
     */
    function DeclaredEditor({ graph, onClose, onSaved, say }) {
      const [tab, setTab] = useState('entities')
      const [entities, setEntities] = useState([])
      const [edges, setEdges] = useState([])
      const [loading, setLoading] = useState(true)
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState('')

      useEffect(() => {
        let alive = true
        getJson('/api/depgraph/declared')
          .then(body => {
            if (!alive) return
            const d = body.declared || {}
            setEntities(Array.isArray(d.entities) ? d.entities : [])
            setEdges(Array.isArray(d.edges) ? d.edges : [])
          })
          .catch(err => { if (alive) setError(err.message || String(err)) })
          .finally(() => { if (alive) setLoading(false) })
        return () => { alive = false }
      }, [])

      const nodeIds = (graph?.nodes || []).map(n => n.id)
      const known = new Set([...nodeIds, ...entities.map(e => e.id).filter(Boolean)])
      const targets = [...known].sort()
      // An entity you just typed is not a graph node until the save rebuilds the
      // graph, so its name has to come from the form itself.
      const names = new Map()
      for (const e of entities) if (e.id && e.name) names.set(e.id, e.name)
      for (const n of graph?.nodes || []) if (!names.has(n.id)) names.set(n.id, n.name)
      const label = id => {
        const name = names.get(id)
        return name && name !== id ? `${name} · ${id}` : id
      }

      const patchEntity = (i, key, value) => setEntities(list => list.map((e, j) => (j === i ? { ...e, [key]: value } : e)))
      const patchEdge = (i, key, value) => setEdges(list => list.map((e, j) => (j === i ? { ...e, [key]: value } : e)))

      // On a phone the header row is gone, so every field carries its own name.
      const cell = (name, control) => h('label', { className: 'dshg-cell' },
        h('span', { className: 'dshg-cellLabel' }, name), control)

      const save = async () => {
        setSaving(true)
        setError('')
        try {
          const body = await postJson('/api/depgraph/declared', {
            entities: entities.filter(e => (e.id || e.name || '').trim()),
            edges: edges.filter(e => e.from && e.to),
          })
          say(`人工声明已保存${body.rescan ? '，图谱已重建' : '（重建失败，下次扫描生效）'}`)
          if (onSaved) onSaved(body.declared || null)
          onClose()
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setSaving(false)
        }
      }

      return h('div', { className: 'dshg-modal', onClick: onClose },
        h('div', { className: 'dshg-sheet wide', onClick: e => e.stopPropagation() },
          h('div', { className: 'dshg-sheetHead' },
            h(Icon, { name: 'flow', size: 15, color: '#7dd3fc' }),
            h('h3', null, '人工声明'),
            h('span', { className: 'sub' }, '扫描看不见的跨机关系写在这里'),
            h('button', { className: 'x', onClick: onClose, title: '关闭' }, h(Icon, { name: 'close', size: 15 })),
          ),
          h('div', { className: 'dshg-sheetBody' },
            h('div', { className: 'dshg-noteLine' },
              '只写名字、id 和用途。密钥、令牌、密码不要写——服务端会拒绝，图谱也只登记位置。'),
            h('div', { className: 'dshg-tabs' },
              h('button', { className: `dshg-tab${tab === 'entities' ? ' on' : ''}`, onClick: () => setTab('entities') },
                `实体 ${entities.length}`),
              h('button', { className: `dshg-tab${tab === 'edges' ? ' on' : ''}`, onClick: () => setTab('edges') },
                `关系 ${edges.length}`),
            ),

            loading ? h('div', { className: 'dshg-load' }, h(Icon, { name: 'refresh', size: 13, color: '#7dd3fc' }), '读取中…') : null,

            !loading && tab === 'entities' ? h(React.Fragment, null,
              h('div', { className: 'dshg-form head' },
                h('span', null, '类型'), h('span', null, 'id'), h('span', null, '名字'),
                h('span', null, '所属机器 id'), h('span', null, '备注'), h('span', null, '')),
              entities.map((e, i) => h('div', { className: 'dshg-form', key: `e${i}` },
                cell('类型', h('select', {
                  className: 'dshg-sel', value: e.type || 'note',
                  onChange: ev => patchEntity(i, 'type', ev.target.value),
                }, DECL_TYPES.map(t => h('option', { key: t, value: t }, tmeta(t).label)))),
                cell('id', h('input', {
                  className: 'dshg-in', value: e.id || '', placeholder: 'relay:relayB', spellCheck: false,
                  onChange: ev => patchEntity(i, 'id', ev.target.value),
                })),
                cell('名字', h('input', {
                  className: 'dshg-in', value: e.name || '', placeholder: 'relayB 中转站', spellCheck: false,
                  onChange: ev => patchEntity(i, 'name', ev.target.value),
                })),
                cell('所属机器 id', h('input', {
                  className: 'dshg-in', value: e.host || '', placeholder: 'host:laptopA', spellCheck: false,
                  onChange: ev => patchEntity(i, 'host', ev.target.value),
                })),
                cell('备注', h('input', {
                  className: 'dshg-in', value: e.note || '', placeholder: '它存在的用途', spellCheck: false,
                  onChange: ev => patchEntity(i, 'note', ev.target.value),
                })),
                h('button', {
                  className: 'dshg-del', title: '删除这一行',
                  onClick: () => setEntities(list => list.filter((_, j) => j !== i)),
                }, h(Icon, { name: 'close', size: 12 })),
              )),
              h('button', {
                className: 'dshg-add',
                onClick: () => setEntities(list => [...list, { type: 'note', id: '', name: '', host: '', note: '' }]),
              }, '+ 新增实体'),
            ) : null,

            !loading && tab === 'edges' ? h(React.Fragment, null,
              h('div', { className: 'dshg-form edges head' },
                h('span', null, '从（依赖方）'), h('span', null, '到（被依赖）'),
                h('span', null, '关系'), h('span', null, '备注'), h('span', null, '')),
              edges.map((e, i) => h('div', { className: 'dshg-form edges', key: `r${i}` },
                cell('从（依赖方）', h('select', {
                  className: 'dshg-sel', value: e.from || '',
                  onChange: ev => patchEdge(i, 'from', ev.target.value),
                }, [h('option', { key: '', value: '' }, '— 选择 —'),
                  ...targets.map(id => h('option', { key: id, value: id }, label(id)))])),
                cell('到（被依赖）', h('select', {
                  className: 'dshg-sel', value: e.to || '',
                  onChange: ev => patchEdge(i, 'to', ev.target.value),
                }, [h('option', { key: '', value: '' }, '— 选择 —'),
                  ...targets.map(id => h('option', { key: id, value: id }, label(id)))])),
                cell('关系', h('select', {
                  className: 'dshg-sel', value: e.type || 'depends_on',
                  onChange: ev => patchEdge(i, 'type', ev.target.value),
                }, EDGE_TYPES.map(t => h('option', { key: t, value: t }, t)))),
                cell('备注', h('input', {
                  className: 'dshg-in', value: e.note || '', placeholder: '比如：这条隧道是给客服用的',
                  spellCheck: false,
                  onChange: ev => patchEdge(i, 'note', ev.target.value),
                })),
                h('button', {
                  className: 'dshg-del', title: '删除这一行',
                  onClick: () => setEdges(list => list.filter((_, j) => j !== i)),
                }, h(Icon, { name: 'close', size: 12 })),
              )),
              h('button', {
                className: 'dshg-add',
                onClick: () => setEdges(list => [...list, { from: '', to: '', type: 'depends_on', note: '' }]),
              }, '+ 新增关系'),
              h('div', { className: 'dshg-noteLine', style: { marginTop: 10 } },
                '人工声明算事实（实线），不会和扫描结果混为一谈：图上来源标「人工声明」。'),
            ) : null,

            error ? h('div', { className: 'dshg-note warn', style: { position: 'relative', marginTop: 10 } }, error) : null,
          ),
          h('div', { className: 'dshg-sheetFoot' },
            h('span', { style: { fontSize: 11, color: '#6d7f9c' } }, '保存后会立刻重建图谱'),
            h('span', { style: { flex: 1 } }),
            h('button', { className: 'dshg-btn', onClick: onClose }, '取消'),
            h('button', { className: 'dshg-btn primary', onClick: () => void save(), disabled: saving },
              h(Icon, { name: 'spark', size: 13 }), saving ? '保存中…' : '保存'),
          ),
        ),
      )
    }

    /* ------------------------- rehearsal: change preview ------------------------- */

    const PLAN_OPS = [
      { id: 'remove', label: '下线 / 删除' },
      { id: 'repoint', label: '改指向' },
      { id: 'unlink', label: '断开关系' },
      { id: 'link', label: '新增关系' },
    ]

    /**
     * "If I change this, who gets hurt" — asked before the change, not after.
     *
     * The answer comes from replaying the change on a copy of the graph and
     * diffing the affected sets, so it is scoped to relations only. The panel
     * says that out loud: it is a scope prediction, not a promise that the
     * service still starts.
     */
    function PlanPanel({ graph, selected, onClose, onPick }) {
      const nodes = graph?.nodes || []
      const [op, setOp] = useState('remove')
      const [id, setId] = useState(selected || nodes[0]?.id || '')
      const [to, setTo] = useState('')
      const [from, setFrom] = useState(selected || nodes[0]?.id || '')
      const [edgeType, setEdgeType] = useState('routes_to')
      const [result, setResult] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')

      const options = nodes.map(n => ({ id: n.id, name: n.name, type: n.type }))

      const build = () => {
        if (op === 'remove') return [{ op, id }]
        if (op === 'repoint') return [{ op, id, to }]
        if (op === 'unlink') return [{ op, from: id, to, type: edgeType }]
        return [{ op: 'link', from, to, type: edgeType }]
      }

      const run = async () => {
        setBusy(true)
        setError('')
        setResult(null)
        try {
          const body = await postJson('/api/depgraph/plan', { changes: build() })
          setResult(body)
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setBusy(false)
        }
      }

      const risk = result ? (RISK_META[result.risk] || RISK_META.none) : null
      const affected = result ? (result.newlyAffected || []) : []
      const hard = affected.filter(n => n.hard)
      const soft = affected.filter(n => !n.hard)

      return h('div', { className: 'dshg-modal', onClick: onClose },
        h('div', { className: 'dshg-sheet', onClick: e => e.stopPropagation() },
          h('div', { className: 'dshg-sheetHead' },
            h(Icon, { name: 'target', size: 15, color: '#c4b5fd' }),
            h('h3', null, '改动预演'),
            h('span', { className: 'sub' }, '先说怎么改，再算谁会受影响'),
            h('button', { className: 'x', onClick: onClose, title: '关闭' }, h(Icon, { name: 'close', size: 15 })),
          ),
          h('div', { className: 'dshg-sheetBody' },
            h('div', { className: 'dshg-planRow' },
              h('span', { style: { fontSize: 11.5, color: '#8fa3bf' } }, '怎么改'),
              h('select', {
                className: 'dshg-sel', value: op, onChange: e => { setOp(e.target.value); setResult(null) },
              }, PLAN_OPS.map(o => h('option', { key: o.id, value: o.id }, o.label))),
            ),
            h('div', { className: 'dshg-planRow' },
              h('span', { style: { fontSize: 11.5, color: '#8fa3bf' } }, op === 'remove' || op === 'repoint' ? '对象' : '从'),
              h('select', {
                className: 'dshg-sel', value: op === 'link' ? from : id,
                onChange: e => { if (op === 'link') setFrom(e.target.value); else setId(e.target.value) },
              }, options.map(n => h('option', { key: n.id, value: n.id }, `${n.name} · ${tmeta(n.type).label}`))),
            ),
            op !== 'remove' ? h('div', { className: 'dshg-planRow' },
              h('span', { style: { fontSize: 11.5, color: '#8fa3bf' } }, op === 'repoint' ? '改指向' : '到'),
              h('select', {
                className: 'dshg-sel', value: to, onChange: e => setTo(e.target.value),
              }, [h('option', { key: '', value: '' }, '— 选择 —'),
                ...options.map(n => h('option', { key: n.id, value: n.id }, `${n.name} · ${tmeta(n.type).label}`))]),
            ) : null,
            (op === 'unlink' || op === 'link') ? h('div', { className: 'dshg-planRow' },
              h('span', { style: { fontSize: 11.5, color: '#8fa3bf' } }, '关系类型'),
              h('select', {
                className: 'dshg-sel', value: edgeType, onChange: e => setEdgeType(e.target.value),
              }, EDGE_TYPES.map(t => h('option', { key: t, value: t }, t))),
            ) : null,

            h('div', { style: { display: 'flex', gap: 8, marginTop: 4 } },
              h('button', { className: 'dshg-btn primary', onClick: () => void run(), disabled: busy || !id },
                h(Icon, { name: busy ? 'refresh' : 'spark', size: 13 }), busy ? '计算中…' : '预演'),
              h('span', { style: { fontSize: 11, color: '#6d7f9c', alignSelf: 'center' } },
                '只读：不会改图谱，也不会动任何服务'),
            ),

            error ? h('div', { className: 'dshg-note warn', style: { position: 'relative', marginTop: 10 } }, error) : null,

            result ? h('div', { className: 'dshg-planOut' },
              h('div', { className: 'dshg-risk', style: { color: risk.color } },
                h('span', { style: { width: 6, height: 6, borderRadius: 9, background: risk.color, display: 'inline-block' } }),
                risk.label, ' · ', result.summary),
              result.applied.map((a, i) => h('div', { key: i, className: 'dshg-muted' }, `· ${a.note}`)),

              result.breaks && result.breaks.length ? h('div', { style: { marginTop: 8 } },
                h('h5', null, `会断开的硬关系 ${result.breaks.length}`),
                result.breaks.slice(0, 8).map((b, i) => h('div', { key: i, className: 'dshg-muted' },
                  `${b.type}：${b.missing.join(' / ')} 不存在了`)),
              ) : null,

              h('div', { style: { marginTop: 8 } },
                h('h5', null, `会新受影响 ${hard.length} 项`),
                hard.length
                  ? h(React.Fragment, null, hard.slice(0, 20).map(n => h('button', {
                    key: n.id, className: 'dshg-chip-lite', onClick: () => onPick && onPick(n.id), title: n.id,
                  },
                    h('span', { style: { width: 5, height: 5, borderRadius: 9, background: tmeta(n.type).color } }),
                    n.name,
                    n.action ? h('span', { style: { color: '#7d8ea8' } }, '· ', n.action) : null)))
                  : h('div', { className: 'dshg-empty-line' }, '没有东西会因为这次改动确定受影响。'),
              ),

              soft.length ? h('div', { style: { marginTop: 8 } },
                h('h5', null, `可能受影响 ${soft.length} 项（推断关系）`),
                soft.slice(0, 12).map(n => h('span', { key: n.id, className: 'dshg-chip-lite' }, n.name)),
              ) : null,

              result.noLongerAffected && result.noLongerAffected.length ? h('div', { style: { marginTop: 8 } },
                h('h5', null, `不再受影响 ${result.noLongerAffected.length} 项`),
                result.noLongerAffected.slice(0, 12).map(n => h('span', { key: n.id, className: 'dshg-chip-lite' }, n.name)),
              ) : null,

              h('div', { className: 'dshg-noteLine', style: { marginTop: 10 } },
                '这是范围预测：它算的是关系会怎么变，不代表服务一定起得来。'),
            ) : null,
          ),
          h('div', { className: 'dshg-sheetFoot' },
            h('button', { className: 'dshg-btn', onClick: onClose }, '关闭'),
          ),
        ),
      )
    }

    function WarningNote({ warnings, total }) {
      const [open, setOpen] = useState(false)
      return h('div', { className: `dshg-note warn${open ? ' open' : ''}`, style: { position: 'relative' } },
        h('h4', null, h(Icon, { name: 'alert', size: 12 }), `断链 ${total} 处`),
        h('div', { className: 'dshg-fold', onClick: () => setOpen(v => !v) },
          h('span', null, warnings[0]),
          h('span', { style: { marginLeft: 6, color: '#7dd3fc' } }, open ? '收起' : '展开')),
        h('ul', null,
          warnings.map((w, i) => h('li', { key: i }, w)),
          total > warnings.length
            ? h('li', { style: { color: '#fca5a5' } }, `…另有 ${total - warnings.length} 处`)
            : null,
        ),
      )
    }

    function DiffNote({ diff, onClose }) {
      const [open, setOpen] = useState(false)
      if (!diff || diff.first) return null
      const total = diff.total || 0
      if (!total) {
        return h('div', { className: 'dshg-note diff', style: { position: 'relative' } },
          h('button', { className: 'x', onClick: onClose }, h(Icon, { name: 'close', size: 13 })),
          h('h4', null, h(Icon, { name: 'spark', size: 12, color: '#7dd3fc' }), '与上次扫描一致'),
          '没有新增、消失或变更。',
        )
      }
      const rows = []
      for (const n of diff.added || []) rows.push({ k: `${n.id}-a`, cls: 'dshg-tagAdd', tag: '新增', name: n.name })
      for (const n of diff.removed || []) rows.push({ k: `${n.id}-r`, cls: 'dshg-tagGone', tag: '消失', name: n.name })
      for (const n of diff.changed || []) {
        rows.push({
          k: `${n.id}-c`, cls: 'dshg-tagChg', tag: '变更', name: n.name,
          detail: (n.keys || (n.changes || []).map(c => c.key) || []).join('、'),
        })
      }
      // the scan route returns the raw diff (arrays), the stored one uses counts
      const edgeCount = v => (Array.isArray(v) ? v.length : Number(v) || 0)
      const edgesAdded = edgeCount(diff.edgesAdded)
      const edgesRemoved = edgeCount(diff.edgesRemoved)
      const preview = rows.slice(0, 3).map(r => `${r.tag} ${r.name}`).join('、')
      return h('div', { className: `dshg-note diff${open ? ' open' : ''}`, style: { position: 'relative' } },
        h('button', { className: 'x', onClick: onClose }, h(Icon, { name: 'close', size: 13 })),
        h('h4', null, h(Icon, { name: 'spark', size: 12, color: '#7dd3fc' }), `变化 ${total} 项`),
        h('div', { className: 'dshg-fold', onClick: () => setOpen(v => !v) },
          h('span', { style: { color: '#7d8ea8' } }, preview || '点开看明细'),
          h('span', { style: { marginLeft: 6, color: '#7dd3fc' } }, open ? '收起' : '展开')),
        h('ul', null,
          rows.slice(0, 8).map(r => h('li', { key: r.k },
            h('span', { className: r.cls }, r.tag), ' ', r.name,
            r.detail ? h('span', { style: { color: '#7d8ea8' } }, `（${r.detail}）`) : null,
          )),
          edgesAdded || edgesRemoved
            ? h('li', { style: { color: '#7d8ea8' } }, `关系 +${edgesAdded} / −${edgesRemoved}`)
            : null,
          rows.length > 8 ? h('li', { style: { color: '#7d8ea8' } }, `…另有 ${rows.length - 8} 项`) : null,
        ),
      )
    }

    /* --------------------------- choice memory (§9) -------------------------- */

    /**
     * Read-only view of decisions.jsonl: which conventions exist (the choices
     * the user has already let the system repeat) and the most recent answers.
     * The answering itself happens with the agent — this panel shows state.
     */
    function DecisionSheet({ onClose }) {
      const [summary, setSummary] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)

      const load = useCallback(async () => {
        setBusy(true)
        setError('')
        try {
          const body = await getJson('/api/depgraph/decisions')
          setSummary(body.summary || null)
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setBusy(false)
        }
      }, [])

      useEffect(() => { void load() }, [load])

      // Result-based demotion (design doc v2): tell the ledger how a convention's
      // choice turned out. A bad result suspends it; a good one rehabilitates it.
      const feedback = useCallback(async (c, outcome) => {
        setBusy(true)
        setError('')
        try {
          await postJson('/api/depgraph/feedback', { node: c.node, situation: c.situation, choice: c.choice, outcome })
          await load()
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setBusy(false)
        }
      }, [load])

      const conventions = summary?.conventions || []
      const suspended = summary?.suspended || []
      const recent = summary?.recent || []

      return h('div', { className: 'dshg-modal', onClick: onClose },
        h('div', { className: 'dshg-sheet', onClick: e => e.stopPropagation() },
          h('div', { className: 'dshg-sheetHead' },
            h(Icon, { name: 'spark', size: 15, color: '#fbbf24' }),
            h('h3', null, '选择记忆'),
            h('span', { className: 'sub' }, '你在这个节点上做过的决定，和已经形成的惯例'),
            h('button', { className: 'x', onClick: onClose, title: '关闭' }, h(Icon, { name: 'close', size: 15 })),
          ),
          h('div', { className: 'dshg-sheetBody' },
            h('div', { className: 'dshg-noteLine' },
              '每次你说“按 A 处理”，都会记进 decisions.jsonl：节点 + 情境 + 选择。同一情境连续 3 次相同选择升为惯例；删除/重建类永远每次问。惯例照办后出过一次坏结果会被降级（暂停），直到一次好结果或你改选。'),
            error ? h('div', { className: 'dshg-note warn', style: { position: 'relative', marginTop: 8 } }, error) : null,
            h('div', { style: { marginTop: 12, fontSize: 12.5, fontWeight: 700, color: '#cbd5e1' } },
              `惯例（${conventions.length}）`),
            conventions.length
              ? h('div', { style: { marginTop: 6 } },
                conventions.map((c, i) => h('div', { key: i, className: 'dshg-convRow' },
                  h('div', { className: 'dshg-noteLine', style: { flex: 1, minWidth: 0 } },
                    h('span', { style: { color: '#fbbf24' } }, '●'),
                    ` ${c.node} · ${c.situation} → ${c.choice}（连续 ${c.run} 次）`),
                  h('button', {
                    className: 'dshg-miniBtn ok', disabled: busy, title: '照办这个惯例后结果是好的',
                    onClick: () => void feedback(c, 'ok'),
                  }, '有效'),
                  h('button', {
                    className: 'dshg-miniBtn bad', disabled: busy, title: '照办后出了问题：降级这个惯例',
                    onClick: () => void feedback(c, 'bad'),
                  }, '出问题'),
                )))
              : h('div', { className: 'dshg-noteLine', style: { color: '#6d7f9c' } }, '还没有惯例：同一情境连续 3 次相同选择才会形成'),
            suspended.length ? h(React.Fragment, null,
              h('div', { style: { marginTop: 14, fontSize: 12.5, fontWeight: 700, color: '#fca5a5' } },
                `已降级（${suspended.length}）`),
              h('div', { style: { marginTop: 6 } },
                suspended.map((c, i) => h('div', { key: i, className: 'dshg-convRow' },
                  h('div', { className: 'dshg-noteLine', style: { flex: 1, minWidth: 0, color: '#9aa7bd' } },
                    h('span', { style: { color: '#f87171' } }, '○'),
                    ` ${c.node} · ${c.situation} → ${c.choice}（坏结果 ${c.health?.bad || 0} 次，暂停照办）`),
                  h('button', {
                    className: 'dshg-miniBtn ok', disabled: busy, title: '记一次好结果，恢复这个惯例',
                    onClick: () => void feedback(c, 'ok'),
                  }, '恢复'),
                ))),
            ) : null,
            h('div', { style: { marginTop: 14, fontSize: 12.5, fontWeight: 700, color: '#cbd5e1' } },
              `最近的选择（${summary?.total || 0} 条）`),
            recent.length
              ? h('div', { style: { marginTop: 6 } },
                recent.map((r, i) => h('div', { key: i, className: 'dshg-noteLine' },
                  h('span', { style: { color: '#7d8ea8' } }, relTime(r.at)), ' · ',
                  `${r.node} · ${r.situation} → ${r.choice}`,
                  r.note ? h('span', { style: { color: '#6d7f9c' } }, `（${r.note}）`) : null)))
              : h('div', { className: 'dshg-noteLine', style: { color: '#6d7f9c' } }, '还没有记录'),
          ),
          h('div', { className: 'dshg-sheetFoot' },
            h('span', { style: { fontSize: 11, color: '#6d7f9c' } }, '文件：$DSH_HOME/depgraph/decisions.jsonl'),
            h('span', { style: { flex: 1 } }),
            h('button', { className: 'dshg-btn', onClick: () => void load(), disabled: busy },
              h(Icon, { name: 'refresh', size: 13 }), busy ? '读取中…' : '刷新'),
            h('button', { className: 'dshg-btn primary', onClick: onClose }, '关闭'),
          ),
        ),
      )
    }

    /* ----------------------- quality: is the graph trustworthy ----------------------- */

    /**
     * The quality panel (design doc §scan: the graph must never go stale
     * silently, and guesses must stay visible). One place to read how much of
     * the fleet was actually scanned, how much of the graph is inferred, whether
     * the gate found anything, and whether the choice memory is healthy. All
     * numbers are read off the same graph/meta the canvas draws — no new truth.
     */
    function QualityPanel({ graph, meta, decisions, status, onClose }) {
      const stats = graph?.stats || {}
      const findings = meta?.lastAudit?.findings || []
      const wide = findings.filter(f => !f.nodeId)
      const dangling = findings.filter(f => f.rule === 'dangling-ref').length
      const fresh = status?.freshness || null
      const ageMs = fresh?.ageMs ?? (meta?.lastScanAt ? Date.now() - meta.lastScanAt : null)
      const stale = fresh?.stale ?? (ageMs !== null && ageMs > 24 * 3600_000)
      const edges = stats.edges || 0
      const guessPct = edges ? Math.round(((stats.guessed || 0) / edges) * 100) : 0
      const active = (decisions?.conventions || []).length
      const suspended = (decisions?.suspended || []).length
      const audit = meta?.lastAudit
      const am = AUDIT_META[audit?.verdict] || AUDIT_META.pass
      const counts = audit?.counts || {}
      const validate = meta?.lastValidate
      const onlineN = (stats.online || []).length
      const offlineN = (stats.offline || []).length
      const interN = (stats.intermittentOffline || []).length

      const kv = (k, v, tone) => h(React.Fragment, { key: k },
        h('div', { className: 'k' }, k),
        h('div', { className: 'v', style: tone ? { color: tone } : null }, v))

      return h('div', { className: 'dshg-modal', onClick: onClose },
        h('div', { className: 'dshg-sheet', onClick: e => e.stopPropagation() },
          h('div', { className: 'dshg-sheetHead' },
            h(Icon, { name: 'target', size: 15, color: '#7dd3fc' }),
            h('h3', null, '图谱质量'),
            h('span', { className: 'sub' }, '这张图有多可信：覆盖、推断、新鲜度、审计与惯例健康'),
            h('button', { className: 'x', onClick: onClose, title: '关闭' }, h(Icon, { name: 'close', size: 15 })),
          ),
          h('div', { className: 'dshg-sheetBody' },
            h('div', { className: 'dshg-sec' },
              h('h5', null, '新鲜度'),
              h('div', { className: 'dshg-kv' },
                kv('上次扫描', meta?.lastScanAt ? relTime(meta.lastScanAt) : '还没有扫描过'),
                kv('图龄', ageMs === null ? '未知' : `${(ageMs / 3600_000).toFixed(1)} 小时`, stale ? '#fbbf24' : '#4ade80'),
                kv('状态', stale ? '偏旧：判定基于旧快照，建议重新扫描' : '新鲜', stale ? '#fbbf24' : '#4ade80'),
              ),
            ),
            h('div', { className: 'dshg-sec' },
              h('h5', null, '扫描覆盖'),
              h('div', { className: 'dshg-kv' },
                kv('主机', String(stats.hosts || 0)),
                kv('远端扫到', String(stats.remoteScanned || 0)),
                kv('在线（未扫）', String(onlineN)),
                kv('连不上', String(offlineN), offlineN ? '#fbbf24' : null),
                kv('按设计会关机', String(interN)),
              ),
            ),
            h('div', { className: 'dshg-sec' },
              h('h5', null, '关系质量'),
              h('div', { className: 'dshg-kv' },
                kv('关系总数', String(edges)),
                kv('硬事实', String(stats.hard || 0), '#4ade80'),
                kv('推断', `${stats.guessed || 0}（${guessPct}%）`, guessPct > 30 ? '#fbbf24' : null),
                kv('悬空引用', String(dangling), dangling ? '#fbbf24' : null),
                kv('孤岛实体', String((stats.isolated || []).length)),
              ),
              h('div', { className: 'dshg-noteLine', style: { color: '#6d7f9c', marginTop: 6 } },
                '推断关系靠名称/端口匹配，不是事实；占比越高，影响评估越需要人工确认。'),
            ),
            h('div', { className: 'dshg-sec' },
              h('h5', null, '选择记忆健康'),
              h('div', { className: 'dshg-kv' },
                kv('生效惯例', String(active), '#fbbf24'),
                kv('已降级', String(suspended), suspended ? '#f87171' : null),
              ),
              suspended ? h('div', { className: 'dshg-noteLine', style: { color: '#9aa7bd', marginTop: 6 } },
                '降级＝照办后出过坏结果，暂停自动照办；在“选择记忆”里记一次好结果即可恢复。') : null,
            ),
            h('div', { className: 'dshg-sec' },
              h('h5', null, '确定性审计（laya）'),
              h('div', { className: 'dshg-noteLine' },
                h('b', { style: { color: am.color } }, am.label),
                ` · 拦截 ${counts.block || 0} · 警告 ${counts.warn || 0} · 记录 ${counts.record || 0}`),
              wide.length
                ? h('div', { style: { marginTop: 6 } },
                  wide.slice(0, 12).map((f, i) => {
                    const c = f.level === 'block' ? '#f87171' : f.level === 'warn' ? '#fbbf24' : '#94a3b8'
                    return h('div', { key: i, className: 'dshg-noteLine' },
                      h('span', { style: { color: c } }, '●'), ` ${f.message}`)
                  }))
                : h('div', { className: 'dshg-noteLine', style: { color: '#6d7f9c' } }, '没有全图级问题（节点级问题见图上红/黄环与详情卡）'),
            ),
            validate ? h('div', { className: 'dshg-sec' },
              h('h5', null, '发布前校验'),
              h('div', { className: 'dshg-noteLine' },
                h('b', { style: { color: validate.ok ? '#4ade80' : '#f87171' } }, validate.ok ? '通过' : '已屏蔽疑似密钥'),
                ` · 拦截 ${validate.counts?.block || 0} · 警告 ${validate.counts?.warn || 0}`),
            ) : null,
          ),
          h('div', { className: 'dshg-sheetFoot' },
            h('span', { style: { fontSize: 11, color: '#6d7f9c' } }, '数字与画布同源：graph.stats / meta.lastAudit'),
            h('span', { style: { flex: 1 } }),
            h('button', { className: 'dshg-btn primary', onClick: onClose }, '关闭'),
          ),
        ),
      )
    }

    /* --------------------------------- page -------------------------------- */

    const EVENT_META = {
      cert_expiring: { label: '证书临期', color: '#f87171' },
      dangling_ref: { label: '悬空引用', color: '#fbbf24' },
      port_conflict: { label: '端口冲突', color: '#94a3b8' },
      hard_link_broken: { label: '硬关系断裂', color: '#fbbf24' },
      config_drift: { label: '配置漂移', color: '#94a3b8' },
      graph_stale: { label: '图谱偏旧', color: '#94a3b8' },
      scan_failed: { label: '扫描失败', color: '#f87171' },
      entity_added: { label: '新增实体', color: '#4ade80' },
      entity_removed: { label: '实体消失', color: '#fbbf24' },
      entity_changed: { label: '属性变更', color: '#7dd3fc' },
      relation_added: { label: '新增关系', color: '#4ade80' },
      relation_removed: { label: '关系断开', color: '#fbbf24' },
    }
    const SEV_META = {
      critical: { label: '严重', color: '#f87171' },
      warning: { label: '警告', color: '#fbbf24' },
      info: { label: '记录', color: '#94a3b8' },
    }

    /**
     * The event feed (butler design §9.1, phase 3: "the panel can show events").
     * Observe mode: these are structured candidates an orchestrator could turn
     * into Tickets — the plugin itself never executes anything. Every row reads
     * off the same durable feed the `events` tool and `/api/depgraph/events`
     * serve; nothing here is a second source of truth.
     */
    function ButlerPanel({ onClose }) {
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [err, setErr] = useState('')
      const [expanded, setExpanded] = useState(null)
      const load = useCallback(() => {
        let alive = true
        setLoading(true)
        getJson('/api/depgraph/butler')
          .then(b => { if (alive) { setData(b); setErr('') } })
          .catch(e => { if (alive) setErr(e.message || String(e)) })
          .finally(() => { if (alive) setLoading(false) })
        return () => { alive = false }
      }, [])
      useEffect(() => load(), [load])
      const tickets = data?.tickets || []
      const panelUrl = data?.panelUrl || 'http://127.0.0.1:3082/'
      const kv = (k, v, tone) => h(React.Fragment, { key: k },
        h('div', { className: 'k' }, k),
        h('div', { className: 'v', style: tone ? { color: tone } : null }, v))
      return h('div', { className: 'dshg-modal', onClick: onClose },
        h('div', { className: 'dshg-sheet', onClick: e => e.stopPropagation() },
          h('div', { className: 'dshg-sheetHead' },
            h(Icon, { name: 'spark', size: 15, color: '#a78bfa' }),
            h('h3', null, '管家'),
            h('span', { className: 'sub' }, 'Super-agent 主动 bot：图谱事件自动成工单、worker 独立诊断；这里看它的工单与报告'),
            h('button', { className: 'x', onClick: onClose, title: '关闭' }, h(Icon, { name: 'close', size: 15 })),
          ),
          h('div', { className: 'dshg-sheetBody' },
            h('div', { className: 'dshg-sec' },
              h('h5', null, '概览'),
              h('div', { className: 'dshg-kv' },
                kv('工单总数', String(data?.counts?.tickets || 0)),
                kv('待处理', String(data?.counts?.open || 0), data?.counts?.open ? '#fbbf24' : null),
                kv('状态', data?.available ? '已连接' : (data?.reason === 'butler-locked' ? '暂被占用' : '未安装'), data?.available ? '#4ade80' : '#6d7f9c'),
              ),
              h('div', { style: { marginTop: 8, display: 'flex', gap: 8 } },
                h('button', { className: 'dshg-btn', onClick: () => window.open(panelUrl, '_blank') }, h(Icon, { name: 'flow', size: 14 }), '跟管家对话'),
                h('button', { className: 'dshg-btn', onClick: load }, h(Icon, { name: 'refresh', size: 14 }), '刷新'),
              ),
              h('div', { className: 'dshg-noteLine', style: { color: '#6d7f9c', marginTop: 6 } },
                '对话在 Super-agent 面板的主 Session；工单/报告由此只读同步。删除类动作必须人工确认。'),
            ),
            h('div', { className: 'dshg-sec' },
              h('h5', null, '工单'),
              loading ? h('div', { className: 'dshg-noteLine', style: { color: '#6d7f9c' } }, '读取管家工单…')
                : err ? h('div', { className: 'dshg-noteLine', style: { color: '#f87171' } }, `读取失败：${err}`)
                : !data?.available ? h('div', { className: 'dshg-noteLine', style: { color: '#6d7f9c' } }, '管家未运行或数据库不可读')
                : !tickets.length ? h('div', { className: 'dshg-noteLine', style: { color: '#6d7f9c' } }, '还没有工单：图谱出事件会自动接单')
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  tickets.map(t => {
                    const open = expanded === t.id
                    const tone = t.state === 'open' ? '#fbbf24' : '#4ade80'
                    return h('div', { key: t.id, className: 'dshg-note', style: { cursor: 'pointer' }, onClick: () => setExpanded(open ? null : t.id) },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                        h('span', { style: { color: tone, fontSize: 12 } }, '●'),
                        h('span', { style: { flex: 1, fontSize: 13 } }, t.title),
                        h('span', { style: { color: '#6d7f9c', fontSize: 11 } }, `${t.state}/${t.stage}`),
                      ),
                      open && t.summary ? h('div', { style: { marginTop: 6, whiteSpace: 'pre-wrap', fontSize: 12, color: '#9fb3d1' } }, t.summary) : null,
                    )
                  }),
                ),
            ),
          ),
        ),
      )
    }

    function EventsPanel({ onClose }) {
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [err, setErr] = useState('')
      const [sev, setSev] = useState('')
      const [expanded, setExpanded] = useState(null)

      const load = useCallback(() => {
        let alive = true
        setLoading(true)
        getJson('/api/depgraph/events?limit=200')
          .then(b => { if (alive) { setData(b); setErr('') } })
          .catch(e => { if (alive) setErr(e.message || String(e)) })
          .finally(() => { if (alive) setLoading(false) })
        return () => { alive = false }
      }, [])
      useEffect(() => load(), [load])

      const events = data?.events || []
      const counts = data?.counts || {}
      const shown = sev ? events.filter(e => e.severity === sev) : events
      const kv = (k, v, tone) => h(React.Fragment, { key: k },
        h('div', { className: 'k' }, k),
        h('div', { className: 'v', style: tone ? { color: tone } : null }, v))

      return h('div', { className: 'dshg-modal', onClick: onClose },
        h('div', { className: 'dshg-sheet', onClick: e => e.stopPropagation() },
          h('div', { className: 'dshg-sheetHead' },
            h(Icon, { name: 'alert', size: 15, color: '#7dd3fc' }),
            h('h3', null, '事件源'),
            h('span', { className: 'sub' }, 'observe 模式：扫描证明的变化 → 结构化候选事件（供上层编排转工单），不自动执行'),
            h('button', { className: 'x', onClick: onClose, title: '关闭' }, h(Icon, { name: 'close', size: 15 })),
          ),
          h('div', { className: 'dshg-sheetBody' },
            h('div', { className: 'dshg-sec' },
              h('h5', null, '概览'),
              h('div', { className: 'dshg-kv' },
                kv('图谱 revision', data?.revision || '—', '#7dd3fc'),
                kv('事件总数', String(counts.total || 0)),
                kv('严重', String(counts.critical || 0), counts.critical ? '#f87171' : null),
                kv('警告', String(counts.warning || 0), counts.warning ? '#fbbf24' : null),
                kv('记录', String(counts.info || 0)),
              ),
              h('div', { className: 'dshg-noteLine', style: { color: '#6d7f9c', marginTop: 6 } },
                '每次扫描后从 diff + 确定性审计派生，按 event_id 幂等去重；同一条件重复扫描不会产生重复事件。'),
            ),
            h('div', { className: 'dshg-sec' },
              h('div', { className: 'dshg-tabs' },
                [['', '全部'], ['critical', '严重'], ['warning', '警告'], ['info', '记录']].map(([v, label]) =>
                  h('button', { key: v || 'all', className: `dshg-tab${sev === v ? ' on' : ''}`, onClick: () => setSev(v) }, label)),
              ),
              loading ? h('div', { className: 'dshg-noteLine', style: { color: '#6d7f9c' } }, '读取事件流…')
                : err ? h('div', { className: 'dshg-noteLine', style: { color: '#f87171' } }, `读取失败：${err}`)
                : !shown.length ? h('div', { className: 'dshg-noteLine', style: { color: '#6d7f9c' } }, sev ? '该严重度下没有事件' : '还没有事件：扫描一次，变化会自动成为候选事件')
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  shown.map(e => {
                    const tm = EVENT_META[e.event_type] || { label: e.event_type, color: '#94a3b8' }
                    const sm = SEV_META[e.severity] || SEV_META.info
                    const open = expanded === e.event_id
                    return h('div', { key: e.event_id, className: 'dshg-note', style: { cursor: 'pointer' }, onClick: () => setExpanded(open ? null : e.event_id) },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                        h('span', { style: { color: sm.color, fontSize: 12 } }, '●'),
                        h('b', { style: { color: tm.color, fontSize: 12 } }, tm.label),
                        h('span', { style: { flex: 1, fontSize: 12, color: '#cbd5e1' } }, e.title || e.event_type),
                        h('span', { style: { fontSize: 10.5, color: '#5b6b85' } }, relTime(e.observed_at)),
                      ),
                      h('div', { style: { display: 'flex', gap: 8, marginTop: 4, fontSize: 10.5, color: '#6d7f9c', flexWrap: 'wrap' } },
                        e.logical_node_id ? h('span', null, '节点 ', h('code', null, e.logical_node_id)) : null,
                        h('span', { style: { color: '#7dd3fc' } }, `建议 ${e.recommended_action}`),
                        h('span', null, `严重度 ${sm.label}`),
                      ),
                      open ? h('div', { style: { marginTop: 6, borderTop: '1px solid var(--g-line)', paddingTop: 6 } },
                        (e.evidence || []).map((ev, i) => h('div', { key: i, className: 'dshg-noteLine', style: { color: '#9aa7bd' } }, `· ${ev}`)),
                        h('div', { style: { fontSize: 10, color: '#5b6b85', marginTop: 4 } },
                          `event_id ${e.event_id} · revision ${e.graph_revision} · ${new Date(e.observed_at).toLocaleString()}`),
                      ) : null,
                    )
                  })),
            ),
          ),
          h('div', { className: 'dshg-sheetFoot' },
            h('span', { style: { fontSize: 11, color: '#6d7f9c' } }, '与 depgraph(action="events") / /api/depgraph/events 同源'),
            h('span', { style: { flex: 1 } }),
            h('button', { className: 'dshg-btn', onClick: () => load() }, h(Icon, { name: 'refresh', size: 13 }), '刷新'),
            h('button', { className: 'dshg-btn primary', onClick: onClose }, '关闭'),
          ),
        ),
      )
    }

    function DepgraphPage() {
      const [graph, setGraph] = useState(null)
      const [meta, setMeta] = useState(null)
      const [status, setStatus] = useState(null)
      const [decisions, setDecisions] = useState(null)
      const [loading, setLoading] = useState(true)
      const [scanning, setScanning] = useState(false)
      const [error, setError] = useState('')
      const [selected, setSelected] = useState(null)
      const [impact, setImpact] = useState(null)
      const [impactLoading, setImpactLoading] = useState(false)
      const [diff, setDiff] = useState(null)
      const [types, setTypes] = useState(null)
      const [query, setQuery] = useState('')
      const [autoRotate, setAutoRotate] = useState(true)
      const [toast, setToast] = useState(null)
      const [sheet, setSheet] = useState('')
      const [overview, setOverview] = useState(false)
      const [ovGraph, setOvGraph] = useState(null)
      const canvasRef = useRef(null)
      const engineRef = useRef(null)
      const scanRef = useRef(null)
      const warnRef = useRef(0)

      const toastTimer = useRef(0)
      const say = useCallback((text, err) => {
        setToast({ text, err: !!err })
        clearTimeout(toastTimer.current)
        toastTimer.current = setTimeout(() => setToast(null), 4600)
      }, [])

      const applyGraph = useCallback((next, delta, keep) => {
        if (!next) return
        setGraph(next)
        const eng = engineRef.current
        if (eng) {
          if (delta && delta.removed && delta.removed.length) eng.captureGhosts(delta.removed)
          eng.setGraph(next)
          if (delta) eng.markDiff(delta)
        }
        if (delta) setDiff(delta)
        else if (!keep) setDiff(null)
      }, [])

      /* --- boot: engine + first load --- */
      useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas) return undefined
        const eng = new Engine(canvas, {
          onPick: (id) => setSelected(id || null),
          onHover: () => {},
          isBusy: () => !!scanRef.current,
        })
        engineRef.current = eng
        const onResize = () => eng.resize()
        window.addEventListener('resize', onResize)
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => eng.resize()) : null
        if (ro && canvas.parentElement) ro.observe(canvas.parentElement)
        return () => {
          window.removeEventListener('resize', onResize)
          if (ro) ro.disconnect()
          eng.destroy()
          engineRef.current = null
        }
      }, [])

      useEffect(() => {
        let alive = true
        ;(async () => {
          try {
            const body = await getJson('/api/depgraph/graph')
            if (!alive) return
            if (body.graph) applyGraph(body.graph, null, true)
            setMeta(body.meta || null)
            setDecisions(body.decisions || null)
            if (body.empty) {
              // first run: build the graph right away so the page is not a blank sky
              setScanning(true)
              scanRef.current = true
              try {
                const res = await postJson('/api/depgraph/scan', {})
                if (!alive) return
                applyGraph(res.graph, res.diff, false)
                setMeta(res.meta || null)
                setDecisions(res.decisions || null)
                scanRef.current = false
                setScanning(false)
                if (res.diff && res.diff.first) say('首次扫描完成')
              } catch (err) {
                scanRef.current = false
                setScanning(false)
                if (alive) setError(err.message || String(err))
              }
            }
          } catch (err) {
            if (alive) setError(err.message || String(err))
          } finally {
            if (alive) setLoading(false)
          }
        })()
        return () => { alive = false }
      }, [applyGraph, say])

      /* --- push state into the engine --- */
      useEffect(() => {
        const eng = engineRef.current
        if (!eng) return
        eng.setTypeFilter(types)
        eng.setQuery(query)
        eng.setDecisionNodes(decisions?.nodes || null)
        eng.setAuditMarks(meta?.lastAudit?.findings || null)
        eng.setOverviewMode(overview)
        eng.autoRotate = autoRotate
        eng.setSelected(selected)
      }, [types, query, autoRotate, selected, graph, decisions, meta, overview])

      /* --- impact for the selected node --- */
      useEffect(() => {
        if (!selected) {
          setImpact(null)
          setImpactLoading(false)
          return undefined
        }
        let alive = true
        setImpactLoading(true)
        setImpact(null)
        ;(async () => {
          try {
            const body = await getJson(`/api/depgraph/impact?id=${encodeURIComponent(selected)}`)
            if (!alive) return
            setImpact(body)
            const ids = new Set([selected])
            for (const side of ['down', 'up']) {
              for (const bucket of ['hard', 'guessed']) {
                for (const n of (body[side] && body[side][bucket]) || []) ids.add(n.id)
              }
            }
            engineRef.current && engineRef.current.setHighlight(ids)
          } catch (err) {
            if (alive) say(err.message || '影响计算失败', true)
          } finally {
            if (alive) setImpactLoading(false)
          }
        })()
        return () => { alive = false }
      }, [selected, say])

      /* --- clear highlight when nothing is selected --- */
      useEffect(() => {
        if (!selected && engineRef.current) engineRef.current.setHighlight(null)
      }, [selected])

      /** Re-read the graph the server already rebuilt (after a declared save). */
      const refreshGraph = useCallback(async () => {
        try {
          const body = await getJson('/api/depgraph/graph')
          // a refreshed full graph replaces the overview projection
          setOverview(false)
          if (engineRef.current) engineRef.current.setOverviewMode(false)
          if (body.graph) applyGraph(body.graph, null, true)
          setMeta(body.meta || null)
          setDecisions(body.decisions || null)
        } catch (err) {
          say(err.message || '刷新图谱失败', true)
        }
      }, [applyGraph, say])

      const doScan = useCallback(async () => {
        if (scanRef.current) return
        scanRef.current = true
        setScanning(true)
        setError('')
        // a fresh scan always lands in the full view, not a stale overview
        setOverview(false)
        if (engineRef.current) engineRef.current.setOverviewMode(false)
        const started = Date.now()
        try {
          const res = await postJson('/api/depgraph/scan', {})
          applyGraph(res.graph, res.diff, false)
          setMeta(res.meta || null)
          setDecisions(res.decisions || null)
          setStatus(null)
          const ms = res.durationMs || Date.now() - started
          const total = res.diff && !res.diff.first ? res.diff.total || 0 : 0
          say(res.diff && res.diff.first
            ? `首次扫描完成 · ${res.graph.stats.nodes} 个实体 / ${res.graph.stats.edges} 条关系 · ${(ms / 1000).toFixed(1)}s`
            : `${total ? `变化 ${total} 项` : '没有变化'} · ${res.graph.stats.nodes} 个实体 · ${(ms / 1000).toFixed(1)}s`)
        } catch (err) {
          const msg = err.message || String(err)
          setError(msg)
          say(`扫描失败：${msg}`, true)
        } finally {
          scanRef.current = false
          setScanning(false)
        }
      }, [applyGraph, say])

      /**
       * Overview / full granularity (design doc §3D). Overview fetches the
       * server's hostAggregated projection (one node per host, weighted backbone
       * edges) and draws that; full draws every entity. The projection is computed
       * server-side so there is a single tested source of truth.
       */
      const toggleOverview = useCallback(async () => {
        const eng = engineRef.current
        if (!overview) {
          try {
            const body = await getJson('/api/depgraph/overview')
            setOvGraph(body)
            setOverview(true)
            setSelected(null)
            if (eng) { eng.setOverviewMode(true); eng.setGraph(body); eng.resetView() }
          } catch (err) {
            say(err.message || '概览生成失败', true)
          }
        } else {
          setOverview(false)
          if (eng) { eng.setOverviewMode(false); eng.setGraph(graph); eng.resetView() }
        }
      }, [overview, graph, say])

      /* --- status (scan cadence) --- */
      useEffect(() => {
        let alive = true
        getJson('/api/depgraph/status')
          .then(b => { if (alive) setStatus(b) })
          .catch(() => {})
        return () => { alive = false }
      }, [meta])

      const stats = graph?.stats || { nodes: 0, edges: 0, hard: 0, guessed: 0, byType: {}, warnings: [] }
      const byType = stats.byType || {}
      const allTypes = TYPE_ORDER.filter(t => (byType[t] || 0) > 0)
      for (const t of Object.keys(byType)) if (!allTypes.includes(t)) allTypes.push(t)

      const warnings = (stats.warnings || []).slice(0, 3)
      useEffect(() => {
        // a fresh scan replaces the old warning set; nothing to do but re-render
        warnRef.current = warnings.length
      }, [warnings.length])

      const toggleType = (t) => {
        const base = types ? new Set(types) : new Set(allTypes)
        if (base.has(t)) base.delete(t)
        else base.add(t)
        setTypes(base.size === allTypes.length || base.size === 0 ? null : base)
      }

      const selectedNode = selected ? (graph?.nodes || []).find(n => n.id === selected) : null
      const lastScan = meta?.lastScanAt || 0
      const lastDiff = meta?.lastDiff || null
      const showDiff = diff || (!diff && lastDiff && (lastDiff.total > 0 || lastDiff.first) ? lastDiff : null)

      const empty = !loading && (!graph || !(graph.nodes || []).length)

      return h('div', { className: 'dshg-root' },
        h('div', { className: 'dshg-top' },
          h('div', { className: 'dshg-brand' },
            h('span', { className: 'dshg-mark' }, h(Icon, { name: 'graph', size: 17 })),
            h('div', null,
              h('div', { className: 'dshg-title' }, '依赖沙盒'),
              h('div', { className: 'dshg-sub' }, '依赖图谱 · 智能体联动'),
            ),
          ),
          h('div', { className: 'dshg-stats' },
            h(Stat, { label: '实体', value: stats.nodes }),
            h('span', { className: 'dshg-dot' }),
            h(Stat, { label: '关系', value: stats.edges }),
            h('span', { className: 'dshg-dot' }),
            h(Stat, { label: '硬/推断', value: `${stats.hard}/${stats.guessed}` }),
            h('span', { className: 'dshg-dot' }),
            h('span', { className: 'dshg-stat' },
              '上次扫描 ', h('b', null, relTime(lastScan)),
              meta?.lastScanMs ? h('span', { style: { color: '#5b6b85' } }, ` · ${(meta.lastScanMs / 1000).toFixed(1)}s`) : null),
            (meta?.revision || graph?.revision)
              ? h('span', { className: 'dshg-stat', style: { color: '#5b6b85' }, title: '图谱内容修订号（结构身份哈希）：上层编排可据此绑定计划到具体快照，现实漂移即变更' },
                'rev ', h('b', { style: { color: '#7dd3fc' } }, String(meta?.revision || graph?.revision).slice(0, 8)))
              : null,
            status?.config?.scanEveryHours
              ? h('span', { className: 'dshg-stat', style: { color: '#5b6b85' } }, `每 ${status.config.scanEveryHours}h 自动`)
              : null,
            meta?.lastAudit
              ? (() => {
                const am = AUDIT_META[meta.lastAudit.verdict] || AUDIT_META.pass
                const counts = meta.lastAudit.counts || {}
                return h('span', { className: 'dshg-stat', style: { color: am.color }, title: `laya 确定性审计（每次扫描后自动跑）：${am.note}` },
                  'laya ', h('b', null, am.label),
                  counts.block ? ` · 拦截 ${counts.block}` : '',
                  counts.warn ? ` · 警告 ${counts.warn}` : '')
              })()
              : null,
            (decisions?.conventions || []).length
              ? h('span', { className: 'dshg-stat', style: { color: '#fbbf24' }, title: '同一情境连续 3 次相同选择形成的惯例（仅限可回滚操作）' },
                '惯例 ', h('b', null, String(decisions.conventions.length)))
              : null,
            (stats.offline || []).length || (stats.intermittentOffline || []).length
              ? h('span', { className: 'dshg-stat', style: { color: '#5b6b85' }, title: '在册机器里端口探测没回应的；按设计会关机的另算，不算故障' },
                (stats.offline || []).length
                  ? h('span', null, '连不上 ', h('b', null, String(stats.offline.length)))
                  : null,
                (stats.offline || []).length && (stats.intermittentOffline || []).length ? ' · ' : null,
                (stats.intermittentOffline || []).length
                  ? h('span', null, '会关机 ', h('b', null, String(stats.intermittentOffline.length)))
                  : null,
              )
              : null,
          ),
          h('div', { className: 'dshg-spacer' }),
          h('button', {
            className: `dshg-btn${overview ? ' on' : ''}`,
            onClick: () => void toggleOverview(),
            title: overview ? '回到全量：显示每个服务/端口/证书' : '概览：按主机聚合，只看哪台机器连哪台、有多重',
          }, h(Icon, { name: 'graph', size: 14 }), overview ? '全量' : '概览'),
          h('button', {
            className: `dshg-btn${sheet === 'quality' ? ' on' : ''}`,
            onClick: () => setSheet(sheet === 'quality' ? '' : 'quality'),
            title: '图谱质量：覆盖、推断占比、新鲜度、审计与惯例健康',
          }, h(Icon, { name: 'target', size: 14 }), '质量'),
          h('button', {
            className: `dshg-btn${sheet === 'butler' ? ' on' : ''}`,
            onClick: () => setSheet(sheet === 'butler' ? '' : 'butler'),
            title: '管家：Super-agent 主动 bot 的工单与报告（只读同步），并可进入对话',
          }, h(Icon, { name: 'spark', size: 14 }), '管家'),
          h('button', {
            className: `dshg-btn${sheet === 'events' ? ' on' : ''}`,
            onClick: () => setSheet(sheet === 'events' ? '' : 'events'),
            title: '事件源：扫描证明的变化派生的结构化候选事件（observe 模式，不自动执行）',
          },
            h(Icon, { name: 'alert', size: 14 }), '事件',
            (status?.events?.critical || 0) + (status?.events?.warning || 0)
              ? h('span', { className: 'n', style: { marginLeft: 5, color: status?.events?.critical ? '#f87171' : '#fbbf24' } },
                String((status?.events?.critical || 0) + (status?.events?.warning || 0)))
              : null),
          h('button', {
            className: `dshg-btn${sheet === 'decisions' ? ' on' : ''}`,
            onClick: () => setSheet(sheet === 'decisions' ? '' : 'decisions'),
            title: '选择记忆：这个节点上你做过哪些决定、现在有哪些惯例',
          }, h(Icon, { name: 'spark', size: 14 }), '选择记忆'),
          h('button', {
            className: `dshg-btn${sheet === 'declared' ? ' on' : ''}`,
            onClick: () => setSheet(sheet === 'declared' ? '' : 'declared'),
            title: '人工声明：把扫描看不见的跨机关系写成表单',
          }, h(Icon, { name: 'flow', size: 14 }), '声明'),
          h('button', {
            className: `dshg-btn${sheet === 'plan' ? ' on' : ''}`,
            onClick: () => setSheet(sheet === 'plan' ? '' : 'plan'),
            title: '改动预演：先说打算怎么改，再算谁会受影响',
          }, h(Icon, { name: 'target', size: 14 }), '预演'),
          h('button', {
            className: 'dshg-btn primary', onClick: () => void doScan(), disabled: scanning,
            title: '重新扫描本机：端口、进程、隧道、智能体配置、域名与证书',
          },
            h('span', { className: scanning ? 'dshg-spin' : '', style: { display: 'inline-flex' } }, h(Icon, { name: 'refresh', size: 14 })),
            scanning ? '扫描中…' : '重新扫描'),
          h('button', {
            className: `dshg-btn icon${autoRotate ? ' on' : ''}`,
            onClick: () => setAutoRotate(v => !v),
            title: autoRotate ? '停止自转' : '开始自转',
          }, h(Icon, { name: 'orbit', size: 15 })),
          h('button', {
            className: 'dshg-btn icon', onClick: () => engineRef.current && engineRef.current.resetView(),
            title: '视角归位',
          }, h(Icon, { name: 'target', size: 15 })),
        ),

        h('div', { className: 'dshg-chips' },
          overview
            ? h('span', { className: 'dshg-ovNote' },
              `概览 · ${ovGraph?.stats?.hosts || 0} 台主机 · ${ovGraph?.stats?.edges || 0} 条主干关系 · 主机名后的数字＝它聚合的实体数`)
            : h(React.Fragment, null,
              h('button', {
                className: `dshg-chip${!types ? ' on' : ''}`,
                onClick: () => setTypes(null),
              }, '全部 ', h('span', { className: 'n' }, String(stats.nodes))),
              allTypes.map(t => h('button', {
                key: t,
                className: `dshg-chip${!types || types.has(t) ? ' on' : ''}`,
                onClick: () => toggleType(t),
                title: `${tmeta(t).label}（${t}）`,
              },
                h('span', { className: 'd', style: { background: tmeta(t).color } }),
                tmeta(t).label,
                h('span', { className: 'n' }, String(byType[t] || 0)),
              )),
            ),
          h('label', { className: 'dshg-search' },
            h('span', { style: { color: '#5b6b85', display: 'inline-flex' } }, h(Icon, { name: 'target', size: 12 })),
            h('input', {
              value: query, placeholder: '搜实体…', spellCheck: false,
              onChange: (e) => setQuery(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Escape') setQuery('') },
            }),
          ),
        ),

        h('div', { className: 'dshg-stage' },
          h('canvas', { ref: canvasRef, className: 'dshg-canvas' }),

          h('div', { className: 'dshg-notices' },
            warnings.length
              ? h(WarningNote, { warnings, total: stats.warnings.length })
              : null,
            showDiff ? h(DiffNote, { diff: showDiff, onClose: () => { setDiff(null); if (meta) setMeta({ ...meta, lastDiff: null }) } }) : null,
            error
              ? h('div', { className: 'dshg-note warn', style: { position: 'relative' } },
                h('h4', null, h(Icon, { name: 'alert', size: 12 }), '扫描出错'),
                error)
              : null,
          ),

          empty
            ? h('div', { className: 'dshg-empty' },
              h('div', { className: 'dshg-emptyCard' },
                h(Icon, { name: 'graph', size: 26, color: '#7dd3fc' }),
                h('h3', null, loading ? '正在读取图谱…' : '还没有扫描过'),
                h('p', null, loading
                  ? '正在从磁盘加载上一次的扫描结果。'
                  : '第一次扫描会读本机的监听端口、进程、隧道配置、智能体绑定、域名与证书，只读，不改任何东西。'),
                h('button', { className: 'dshg-btn primary', onClick: () => void doScan(), disabled: scanning },
                  h(Icon, { name: 'refresh', size: 14 }), scanning ? '扫描中…' : '立即扫描'),
              ))
            : null,

          h('div', { className: 'dshg-hint' },
            '拖动旋转 · 滚轮/双指缩放 · 点节点看影响 · 虚线=推断关系',
            (stats.offline || []).length
              ? h('span', { className: 'dshg-hintExtra', title: '这些机器端口探测没有回应，但仍然在册：要么是登记过的会关机机器，要么有别的东西依赖它。主机清单里的旧记录不入图，也不在这里计数。' },
                `· 灰点 ${stats.offline.length} 台连不上`)
              : null,
          ),

          selectedNode
            ? h(DetailCard, {
              node: selectedNode,
              impact,
              loading: impactLoading,
              auditFindings: (meta?.lastAudit?.findings || []).filter(f => f.nodeId === selected),
              onClose: () => setSelected(null),
              onPick: (id) => setSelected(id),
            })
            : null,

          sheet === 'quality'
            ? h(QualityPanel, { graph, meta, decisions, status, onClose: () => setSheet('') })
            : null,

          sheet === 'butler'
            ? h(ButlerPanel, { onClose: () => setSheet('') })
            :
          sheet === 'events'
            ? h(EventsPanel, { onClose: () => setSheet('') })
            : null,

          sheet === 'decisions'
            ? h(DecisionSheet, { onClose: () => setSheet('') })
            : null,

          sheet === 'declared'
            ? h(DeclaredEditor, {
              graph,
              say,
              onClose: () => setSheet(''),
              onSaved: () => { void refreshGraph() },
            })
            : null,

          sheet === 'plan'
            ? h(PlanPanel, {
              graph,
              selected,
              onClose: () => setSheet(''),
              onPick: (id) => { setSelected(id); setSheet('') },
            })
            : null,

          toast
            ? h('div', { className: `dshg-toast${toast.err ? ' err' : ''}` },
              h(Icon, { name: toast.err ? 'alert' : 'spark', size: 13 }),
              h('span', null, toast.text))
            : null,
        ),
      )
    }

    /* ------------------------------- register ------------------------------ */

    function apply(ctx) {
      const styleId = 'dsh-depgraph-style'
      ctx.effect(() => {
        let el = document.getElementById(styleId)
        if (!el) {
          el = document.createElement('style')
          el.id = styleId
          document.head.appendChild(el)
        }
        el.textContent = CSS
        return () => {
          const node = document.getElementById(styleId)
          if (node) node.remove()
        }
      }, 'dsh-depgraph: styles')

      function MoreRow({ onDismiss }) {
        return h('button', {
          type: 'button',
          className: 'dshg-more',
          onClick: () => {
            try { onDismiss && onDismiss() } catch { /* ignore */ }
            ctx.layout.selectPanel(PANEL_ID)
          },
        },
          h('span', { style: { display: 'inline-flex', color: '#7dd3fc' } }, h(Icon, { name: 'graph', size: 16 })),
          h('span', null, '依赖沙盒'),
          h('span', { className: 'dshg-moreHint' }, '3D 图谱'),
        )
      }

      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, DepgraphPage))
      ctx.slots.inject('sidebar.panellist.actions', () => ctx.slots.register({
        name: 'sidebar.panellist.actions',
        id: 'dsh-depgraph.open',
        order: 51,
        label: () => '依赖沙盒',
      }, MoreRow))
    }

    exports.apply = apply
    exports.inject = inject
    exports.name = 'dsh-depgraph'
    return module.exports
  },
})
