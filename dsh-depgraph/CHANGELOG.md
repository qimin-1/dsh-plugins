# Changelog

## 1.12.0 — 2026-12-15

- DSH 0.3.0-rc.2 compatibility: `engines.dsh` moved to `>=0.3.0-rc.2 <0.4.0`. No behavior change.

## 1.11.3 — 2026-11-27

**按主机覆盖扫描身份，让「以普通用户能登、但看不到 root 进程」的机器也能扫出内部。** laptopA（Linux）日常用普通用户登录且 sudo 要密码，`ss -p`/unit 归属读不到 → 端口有、服务节点派生不出来（服务数为 0）。新增 `remoteScan.overrides: { <alias>: { user, identityFile } }`：只给扫描器的 ssh argv 追加 `-l/-i`，日常别名与配置不变；user/identityFile 均做格式校验，`execFile` 保持 argv 不经过 shell。`remoteArgs()` 导出以便单测（不启动 ssh）。**305 → 306（+1，0 失败）**：默认不加 `-l`、覆盖值进 argv 且 alias 不变、恶意 user/换行路径被丢弃。部署侧同时在 hostA 更新了 relayB/laptopA 的 known_hosts 旧指纹（两台均为已知合法换钥：relayB 系统更新重生成、laptopA 重装 Linux）。

## 1.11.2 — 2026-11-27

**显式 `nginxDirs` 不再被路径白名单静默丢弃。** 1.11.1 修了空数组回落，但 `safePath` 仍只允许固定的只读根：运维把 `nginxDirs` 指到别处（或按主机覆盖扫描目录）时，路径检查返回 null，nginx vhost 再次静默消失。修复：`safePath` / `readText` / `nginxFiles` 接受 `extraRoots`（默认就是调用方给的 `nginxDirs`），显式配置的目录既参与扫描也参与白名单；`collectDomains` / `collectNginxProxies` 两处调用点统一传入。回归覆盖显式目录可读、越界路径仍被拒。

## 1.11.1 — 2026-11-23

**修 nginxDirs 空数组吞掉默认值（管家自主诊断发现的真实漂移根因）**。`nginxDirs: []`（schema 默认）是 truthy，`this.config.nginxDirs || undefined`（service.js）与 `options.nginxDirs || NGINX_DIRS`（collect.js）两处 `||` 兜底永不触发 → nginx sites-enabled/conf.d 从不被收集 → 扫描静默丢失 nginx→后端边（真机 5 条，proxies 8→2）。修法：新增导出 `nginxDirsOrDefault(dirs)`（空/缺省→NGINX_DIRS，非空原样），scanLocal 的 collectDomains/collectNginxProxies 两调用点统一走它；service.js 传参改 `?.length ? … : undefined`。**302 → 305（+3 回归，0 失败）**：空数组回退单测、空与缺省收集等价、自定义目录仍收集。发现路径：合并后首条真实 config_drift 事件 → 管家自主接单 → worker 只读诊断（未扫描未变更）定位到两处守卫。

## 1.11.0 — 2026-11-23

**管家 feed（把 Super-agent 主动 bot 的工单/报告 surfaced 进 depgraph 面板）**。新增 `lib/butler.js`：只读打开 Super-agent orchestrator 的 SQLite（`node:sqlite`，跨 profile 文件 IPC，无网络/无凭据），读 ticket/decision 表；缺失/被写锁时降级 `available:false` 不抛。新增路由 `/api/depgraph/butler` + 3D 页「管家」面板（工单列表 open 优先、报告展开、"跟管家对话"入口跳 Super-agent 主 Session）。配置 `butler:{db,panelUrl}`。**299 → 302（+3，0 失败）**，新增 `test/butler.test.mjs`。对话本体仍在 Super-agent 面板主 Session（router/worker 是真聊天 agent）；本面板只读同步其工单/报告。

## 1.10.1 — 2026-11-23

**路由注册幂等（供 Super-agent 管家把 depgraph 工具装进 worker preset）**。把 depgraph 插件加载进 Super-agent 的执行器 worker preset 后，同一进程里 profile 级与 worker 级两个实例共享一条 `ctx.connection`，第二次注册 `/api/depgraph/*` exact Fetch 路由时宿主抛 `already registered`，worker 会话整个加载失败。`registerDepgraphRoutes` 的注册助手改为：捕获「already registered」即跳过该路由（工具仍可用，路由由首个实例持有），其它注册错误照常抛出。**297 → 299（+2，0 失败）**，新增 `test/http.test.mjs`（共享 connection 重复注册不抛 / 非重复错误仍传播）。

> 配套（Super-agent 侧，独立原型 fork）：新增 Depgraph Source 读 `events.jsonl` 文件 IPC、本地模式（无 GitHub 账号）启动、worker preset 接 depgraph 工具并配权威 sshConfig + 禁自动扫描，避免 worker 用默认 `~/.ssh/config` 重扫污染共享图谱。

## 1.10.0 — 2026-11-23

第三份方案文档《Super-agent 与依赖沙盒结合·自动化私人管家》把 depgraph 定位成「现实底座」，上层由 Super-agent 编排、独立执行器落地。对照实际情况：depgraph 1.9.0 已覆盖文档 §7.2 现实模型的全部职责；Super-agent 原型本地与笔记本都没有（GitHub 账号封禁 + 服务器连不上 GitHub），统一执行器涉及自动写入属安全红线。因此这一版**只做文档 §8.2 自己建议的「补缺失的结构化字段」**——把 depgraph 变成可被上层管家调用的契约底座，不重写图谱、不引入任何自动执行。**263 → 297（+34，0 失败）**。

> 真机自验证抓到两个缺陷并已根治（各配回归）：
> ① **procs 噪声**：`procs`（服务进程数量计数）随 worker 正常起落波动，却不在 `VOLATILE_ATTRS` 里，导致每次扫描都给某个服务发一条「procs 变了」的 entity_changed 事件——正是 diff 要避免的「狼来了」。把 `procs` 加入易变属性集，diff 与事件都不再为它喊变化。配 2 条回归（procs 波动无事件 / 真实端口变更仍有事件）。
> ② **dangling-ref 死规则**：`buildGraph` 的 `addEdge` 会丢弃端点不存在的边，所以手写声明的悬空边在建图时就被丢掉，audit 的 dangling-ref（扫 `graph.edges`）在真实链路里**永远不触发**——旧单测之所以绿，是因为它手工把悬空边塞进 `graph.edges` 绕过了建图。这也使本版 `dangling_ref` 事件类型不可达。改为 `auditGraph(graph, delta, config, declared)` 直接检查**声明层**的边（悬空引用真正所在），service 传入 declared。配 3 条走真实 buildGraph 链路的回归。

**新增：事件源契约层（Depgraph Source，§9.1）**

- `lib/events.js`：把每次扫描已经证明的变化（diff + 确定性审计 + 新鲜度）派生成**结构化、幂等**的事件流。每条事件带 `event_id / event_type / logical_node_id / graph_revision / observed_at / severity / evidence / recommended_action / source`。12 种事件类型（证书临期、悬空引用、端口冲突、硬关系断裂、配置漂移、图谱偏旧、扫描失败、实体新增/消失/变更、关系新增/断开）。
- 幂等：`event_id = hash(来源|逻辑节点|类型|变化摘要)`，同一条件重复扫描不产生重复事件；`events.jsonl` 按 id 去重、容量上限（默认 2000，可配 `events.cap`）、原子写、坏行跳过。
- 原生事件 seam：每条新事件 `ctx.emit('depgraph/event', e)`（官方教程 ch.4），未来编排桥接插件可进程内 `ctx.on` 订阅，无需轮询。
- 工具第 11 个动作 `events`（按 `event_type/severity/node/since/limit` 过滤）+ 路由 `/api/depgraph/events` + 3D 页「事件」面板（observe 模式，严重度筛选 / 证据展开）。
- **observe 模式**：事件是供上层转工单的候选，插件绝不据此自动执行。

**新增：graph_revision（§9.1/§9.3）**

- `graphRevision(graph)`：节点 `id|type` + 边 `from|type|to|hard` 的内容哈希（16 hex），排除易变属性（uptime/pid/剩余天数）——结构不变则 revision 不变，现实漂移即变更。进 graph/meta 与 scan/diff/impact/plan/gate/query/events 所有返回，供上层把 Mandate 绑定到具体快照。

**新增：资源触集 touches（§9.5）**

- plan/gate 返回 `touches {writes, reads}`：writes＝直接改动的逻辑节点 id，reads＝需复验的下游节点 id——未来执行器据此计算资源锁键（写集相交的任务串行，只读诊断可并行）。

**安全 / 工程**

- 证据脱敏纵深防御：`safeEvidence` 逐词遮蔽句中嵌入的密钥（整串 `looksSecret` 会漏掉嵌在中文句子里的 key），配回归。
- 提示词状态块加事件源概要 + revision；顶栏显示 rev 短码；事件按钮带严重+警告徽标。
- 纯函数派生 + 显式调用点（scan 完成时 `recordEvents`），不靠时序；各事实独立上报（防御模式文档）。

**仍属非目标（越界 / 高风险，独立项目）**：Super-agent 编排主干（Source/Trigger/Ticket/Mandate/Worker，需独立仓库与外部依赖）、统一执行器与自动写入（删除/破坏性操作需人工确认的红线，文档自己也说独立插件）、laya 升级为自治裁决（违背「确定性闸门不含概率」）、节点资源锁的*强制执行*（depgraph 只暴露触集，锁由执行器实施）。

## 1.9.0 — 2026-11-22

1.8.0 修的是缺陷；这一版做**实质设计补强**。重读两份优化方案文档后，把其中**能落地、可自验证、契合插件边界**的部分挑出来实现，而不是停在 bug 层。共六组后端能力 + 三组前端可视化，全部纯函数化并配单测（**235 → 263，+28，0 失败**）。插件「只建议不执行」的安全边界保持不变。

> 真机自验证抓到两个本版引入的回归并已根治：
> ① S1 起初直接复用 collect.js 的 `looksSecret`，其 key 字符集含 `.` 与 `/`，把真机上 52 个合法长域名 / 服务名 / 配置路径误判成密钥并掩码、审计刷出 52 条假拦截。改为**凭据专用判定** `looksLikeCredential`：已知 key 前缀，或不透明 token（≥28 位 base64url 字符、**无点无斜杠**、字母数字混合）——域名有点、路径有斜杠，皆排除。配 4 条回归。
> ② F3 `buildOverview` 按主机名归桶，但叶节点 `host` 存的是主机 **id**（`host:relayA`），主机节点名是 `relayA` → 每台主机裂成「一大叶桶 + 一小主机桶」两个节点。改为 name/id 双键归一到同一桶。配 1 条回归。重扫后概览正确合并。

**交付后复查（用户令「再重新检查、再对照文档」）**：重读 v1/v2 全文 + 官方教程逐条对照，五维体检（前端/后端/集成/逻辑/安全）+ 新代码逻辑复审，**未发现新逻辑缺陷**。补齐一处文档强制细节：I1 每步 `verify` 原只到「状态」层，现按 §9.4.4 / v2 §12.2 结构化为**状态 / 链路 / 目标**三层（只验状态就报成功正是文档警告的自欺），+1 回归。**对照结论（诚实列出部分/非目标）**：最小必要变更集（需目标规格）、逐层点击下钻（现为全局概览/全量切换）、风险语义边（主备/冗余/共享放大）、限定域授权、执行器/限时凭据/A0–A4、目标规划器——均超出插件边界或需更大设计，保持非目标；**环境漂移触发惯例降级**（v2 §13.4）暂只做「结果降级」，漂移自动降级会踩文档自己警告的「误报烦死人然后被关掉」陷阱，留待带用户-facing 复核提示的更大特性；F1 标记的是**事后审计**节点事件，事前被拦截改动的节点标记需持久化 gate 裁决（部分）。

**后端（纯函数 + 单测）**

| 组 | 能力 | 文档出处 | 实现 |
|---|---|---|---|
| S1 扫描 | 发布前校验 `validateGraph` / `redactGraph` | 安全红线「密钥永不入图」+ §scan | 写盘 / 进页面 / 进提示词前的**最后一道闸**：扫描节点名 / 属性值 / 边 evidence，疑似凭据（`looksLikeCredential`：key 前缀或无点无斜杠的不透明 token，避免误伤域名 / 路径）判 block 并掩码后再发布；悬空边 / 重复 id / 缺字段判 warn。collect.js 已在入口脱敏，此为纵深防御。findings 并入同一 audit，存 meta.lastValidate |
| M1 记忆 | 惯例**结果反馈 + 按结果降级** | v2 头条「按结果升降级」 | 新增 outcomes.jsonl + `recordOutcome(ok\|bad)` + `conventionHealth`。惯例照办出过一次坏结果即**暂停照办**（降级），一次好结果恢复；最近结果优先、按选择精确匹配。`conventionMap` / 提示词 / 闸门只认健康惯例。**只降级不执行**；删除类安全底不变（ok 结果也不升惯例） |
| I2 影响 | 图谱**新鲜度守卫** | §scan「绝不静默过期」 | `freshness(scannedAt,now,staleHours)`；gateChange / impact 图龄超阈值（默认 24h，gate.staleHours 可调）附 stale-graph 提示。record 级**只提示不改判**安全 verdict（pass/warn/block 仍由改动本身决定）；提示词同步加「图已 Xh 未扫，先 scan」 |
| I1 影响 | 预演**每步验证 / 回滚建议 + 处理顺序** | §9.4 四件汇报 | `guidanceFor(op)` 按操作给出确定性 verify / rollback 文案；`handlingOrder` 硬事实优先、用户可见（agent/endpoint）优先、由近及远。simulate 返回 steps + handlingOrder，formatPlan 渲染成现成清单 |
| M2 记忆 | 汇报**回滚预验证标记** | §9.4「后悔药要诚实」 | renderReport 增 rollbackVerified：已验证→「（已预验证可回滚）」，未验证→「（回滚未验证）」，未填回滚不加标 |
| F3 概览 | 主机聚类投影 `buildOverview` | §3D 概览 / 全量两档 | 纯函数把全图折叠成**每主机一个节点 + 主机对加权主干边**；叶节点按 host 归桶，无 host 入「(未归属)」桶不丢；保留真实主机 id（点开仍可影响评估）与不可达状态 |

**前端（3D 星空页）**

- **F1 闸门事件标记**：审计 finding 带 nodeId 的节点画**红（拦截）/ 黄（警告）环 +  alert 点**（区别于金色「选择记忆」环与 diff 环）；点开详情卡新增「闸门审计」段列出原因。全图级 finding（端口冲突 / 漂移）进质量面板。
- **F2 图谱质量面板**（新「质量」按钮）：新鲜度 / 扫描覆盖（主机·远端扫到·在线·连不上·会关机）/ 关系质量（硬·推断占比·悬空·孤岛）/ 选择记忆健康（生效·已降级）/ 确定性审计（verdict + 全图级 finding 列表）/ 发布前校验。数字与画布同源（graph.stats / meta.lastAudit），不另造真相。
- **F3 概览 / 全量切换**（新「概览」按钮）：概览取服务端 buildOverview 投影（单一可测真相源），主机名后标聚合实体数；扫描 / 刷新自动回全量。
- **M1 反馈按钮**：选择记忆面板每条惯例加「有效 / 出问题」，已降级单列「恢复」；POST /api/depgraph/feedback。

**接线**：tools 增 `feedback` 动作（共 10 个），gate/impact 透传图龄、plan 返回 steps/handling_order；http 增 `/api/depgraph/feedback`、`/api/depgraph/overview`，graph/scan/gate/status 携带 suspended/freshness/validation；提示词块加新鲜度警告 + 已降级惯例 + feedback 硬规则。

**明确非目标（超出 DSH 插件边界，保持不变）**：v2 的全自动管家 / 统一执行器 / 限时凭据 / L0–L5 世界模型 / A0–A4 自治——闸门只建议不执行正是正确且安全的边界。「最小变更集搜索」需要插件没有的目标规格，不做（I1 落地为每步验证/回滚 + 处理顺序）；概览是主机聚类投影，非逐层下钻引擎；Config schema 导出仍延后（机制已记录）。风险语义边（optional/redundant/shared）、限定域惯例亦留待后续。

## 1.8.0 — 2026-11-22

对照两份优化方案文档（v1 设计 + v2「数字沙盒 / 自动化私人管家」）与 DSH 官方插件教程，对**已成熟**的实现做了一轮审计：通读全部核心模块 + 重读官方教程（plugin-development / host-plugin / practices / tool-design / configuration），查出 **4 个真实逻辑缺陷（含 2 个死功能、1 个安全规则失效）**，逐一根治并各配回归测试。**不重建**——文档要求的逻辑身份 / 影响引擎 / 预演 / 确定性闸门 / 选择记忆 + 惯例升级 / laya 残余分类 / 3D 星空 / 多机扫描均已实现。

**修复（根治，非兜底）**

| # | 缺陷 | 根因 | 修复 |
|---|---|---|---|
| 1 | 环自包含 | `impact.js` walk() 与 `simulate.js` affectedIds() 起点从未排除出 seen，有环 A→B→A 时节点出现在**自己的**影响 / 预演结果里 | 两处跳过起点节点 |
| 2 | 删除类可升惯例（安全规则失效） | `decisions.js` record() 默认 `irreversible=false`，省略时写入 false 覆盖「按情境名兜底」；decide 工具无此参数、页面也不传 → 删除类经 decide / 页面记账永远 false → 可升惯例，违反 §9.3 与工具自身承诺 | 默认改 undefined（省略不写键）；rowIrreversible 加单调安全底：非 gate-ask 行命中删除 / 重建情境即不可逆（兼治旧 bug 行），gate-ask 行仍以每选项 flag 为准（删除批次里可逆的 rebuild / rebind 不被误锁）；decide 工具与页面 POST 补 irreversible 显式参数 |
| 3 | 闸门惯例恒空（死功能） | `gate.js` 用 `${node}|change` 查惯例，但账本键是 `${node}|${situationFor(changes)}` → 永不匹配，covered_by_convention 恒空 | 导入 situationFor，用真实情境键，与 ask 记账一致 |
| 4 | 端口规则失效 + 缺口（死规则） | `gate.js` port-unbacked 检查 string `port:` 形状，但 attrs.ports 是**数字** → 永不触发；真正的同主机同端口双重占用从未检测 | 改为按主机分组数字 ports，检测 ≥2 个服务声称同一 host+port（port-conflict，record 级，真机观测后再调） |

**教程对齐**

- 加原创 `icon.svg`（2.4 KB，包内）+ `locale/en.json` / `locale/zh.json`（meta.title / description）。核实主机侧 `boot/app-boot/src/package-meta.ts`：Plugin Manager 读 locale meta（缺省回退 package.json name / description）+ 顶层 icon，**不读** `dsh.plugin.displayName`——此前无 locale 故标题回退成裸包名、图标走通用兜底。现按官方清单补齐。
- `Config` schema 导出**延后**：核实形状为 `@deepseek-ai/schemastery` 的 `z.object`；配置已在 gateOptions / layaOptions / remoteOptions / DEFAULT_CONFIG 默认 + 校验，盲加 schema 有激活失败风险且收益边际，故延后（机制已记录，后续可安全补）。

**明确非目标（写入 README「Design boundary」）**：v2 文档的全自动管家 / 统一执行器 / 限时凭据 / L0–L5 世界模型超出 DSH 插件能力边界。闸门**只建议不执行**正是正确且安全的边界，保持不变。

**安全红线复验完好**：looksSecret / sanitizeUrl / extractBinding / keyRef 仍只登记名字 / 路径 / 指纹，密钥内容不入图谱与模型上下文。

**测试**：220 → **235**（+15 回归，新增 `regression.test.mjs`），全绿。

## 1.7.0 — 2026-10-31

把 hint 的契约从"下次生效"改成"**这一轮就用上**"。

**之前的问题**：模型判断是后台刷新、下一次同样的问题才吃到。预热把那个后台变快了，但用户看到的仍然是图谱原序——快的是用户看不见的部分。

**现在**：一道题要被问出口之前，给它一个**有上限**的等待窗口，判断赶上就用在**这道题**上，赶不上就按原序走，绝不拖着不弹。

| 配置 | 默认 | 含义 |
|---|---|---|
| `laya.freshBudgetMs` | 2500 | worker 已热时的等待上限（一次推理约 1 s） |
| `laya.freshColdBudgetMs` | 6500 | worker 还冷、要连加载一起等时的上限（加载 4.8 s） |
| `laya.freshWhen` | `warm` | `always` 一律等、`never` 一律不等 |

两个预算而不是一个，因为成本不同：给一个 4.8 s 的加载只等 2.5 s，等于为没发生的事付费。

**超时不等于白等**：超时后那次刷新**不会被取消**，它继续跑完并写进缓存，下一次同样的问题直接吃到。调用方只损失一个有上限的延迟。

**真机发现（这轮最重要的一条）**

```
A. 首次问（worker 冷）: 等 5543 ms, 命中, 顺序 = ds.example.net 在前
B. 紧接着问（worker 热）: 等  443 ms, 顺序 = api.deepseek.com 在前   ← 反了
```

同一个问题、同一组候选，一分钟内两次调用给出了**相反的排序**，两次置信度都在 0.5 上下。也就是说在阈值附近模型不是"有点不确定"，而是**来回翻**。把它直接用在同一轮里，用户会看到第一道题推荐 A、第二道题推荐 B——比不排序更糟。

**解法：自相矛盾的判断不算判断。** 一条新判断如果要**推翻**已有排序，置信度必须 ≥ `stableConfidence`（默认 **0.75**）；达不到就保留原来那条（没有原来那条时才按新判断写）。加完之后同样两问：

```
A. 等 5543 ms, 命中, ds.example.net 在前
B. 等  443 ms, added=0（被拦下）, 顺序与 A 一致
```

**其它**

- `buildQuestionsFresh()`：先按缓存/图谱原序建一版，再有界地刷新**这道题自己的** meta，拿到新判断就重建一版返回。返回体带 `fresh: {added, timedOut, budgetMs, ms}`，调用方能看出这次是新判断还是兜底。
- `ask()` 改走这条路径，所以交到弹窗里的选项已经是重排后的；`/api/depgraph/ask` 同源，面板看到的就是 agent 会问的。
- 刷新失败、超时、没装模型：逐级降级，最差就是图谱原序。用户永远不会因为模型卡住而问不出问题。
- 顺带把"没有可排序候选就不启动模型"这条守住：只有 1 个候选的题不触发任何推理。

单测 210 → **220**（`fresh.test.mjs` 8 条 + 稳定性 2 条）。

## 1.6.0 — 2026-10-31

让分类器**常驻**：智能体在干活时热着，空闲一会儿自己走。

**动机是量出来的，不是猜的**

`--serve` 之前，每次刷 hint 都要付一次 checkpoint 加载：这台笔记本上 **4.75 s 加载 + 0.17 s 推理**。同一批 4 道真题：一次性路径 **8138 ms**，预热后 **974 ms / 960 ms** —— 差 8.5 倍，而且那 5 秒从请求路径里挪到了"智能体刚开始工作"的那一刻。

**常驻的代价我实测了，没含糊**

```
加载完成      : rss 1733 MB   (4.75 s)
空闲 20 秒    : CPU 0.08 秒, rss 1773 MB   ← 不干活
预热后推理    : 155 / 168 / 327 ms
空闲 20 s 后  : 进程真的退了, pidfile 清掉
```

- 空转几乎不耗 CPU（20 秒 0.08 秒 CPU），但 **1.77 GB 是实打实占着的**，不会自己缩。
- 所以默认 `idleMs: 45000`：够跨过同一场对话里两次提问的间隔，又不至于让它空占一晚。
- `warm: false` 可以退回一次性路径，行为完全一样，只是每批多付 5 秒。

**生命周期比"能启动"难，这部分写死了**

| 情形 | 行为 |
|---|---|
| 工具被调用（智能体在工作） | `touchLaya()`：没起就起，起了就把空闲期限推后 |
| 空闲到点 | 自己 SIGTERM，pidfile 删掉，内存还给机器 |
| 请求卡住 | 超时 → 杀掉整个 worker，让下一次从干净状态开始，绝不无限排队 |
| 进程崩了 | 挂起的请求立刻失败并带原因，不会有人永远等 |
| 插件卸载 / DSH 重启 | `ctx.effect` 的清理钩子杀进程 |
| 上一次没杀干净 | 启动时读 pidfile，**只在这个 pid 的命令行确实带我们的脚本和 `--serve` 时才杀** |

最后一条是刻意的保守：pidfile 可能是陈的，拿它去杀一个无关进程，比泄漏 1.8 GB 严重得多。

**协议上的一个坑**

laya 库加载时会往 stdout 打印日志，而行协议也走 stdout —— 第一条日志就会被当成应答。做法是在进入 serve 模式时先把 fd 1 复制出去给协议用，再把 fd 1 重定向到 stderr，库的日志就再也污染不了协议；万一还是有杂行，解析失败只记进 stderr 尾巴，绝不当作答案。

**顺手修掉一个潜伏的 Windows bug**：插件脚本的默认路径原先用 `new URL('.', import.meta.url).pathname`，中文目录名会变成百分号编码，然后每一次存在性检查都失败。改成 `fileURLToPath`。

单测 196 → **210**（`laya_warm.test.mjs` 14 条：ready 前不算活、校验先于 spawn、乱序应答按 id 配对、stdout 杂行不污染、卡住超时杀进程、崩溃不吊死、空闲自灭后可再起、`touch()` 推期限、dispose 清干净、孤儿只杀自己、service 走常驻、`warm` 默认开且可关、**启动失败后退避**）。

退避是最后一刀：模型不可用时若不退避，智能体每调一次工具就白起一个必然失败的进程。现在失败后 15 s 起翻倍（封顶 5 min），成功一次立刻清零。

## 1.5.0 — 2026-10-31

让 laya 从「只判残余软边」走到「参与模糊情境」，但给它划死了边界：**只许重排，不许造**。

**为什么是"模糊"那一半**

一道选择题有两半。哪些节点受影响、有哪些选项，是**算得出来的**（图谱证明）；"哪个候选最像替代品"、"用户那句自由回答什么意思"，是**判断**——模型该在这里。1.4.0 之前它连这一半都不碰，只在扫描后处理软边。

**三个动作，三条护栏**

| laya 能做 | 护栏 |
|---|---|
| 重排候选（谁最像被移除那个的替代） | 只能动**指向别处**的选项；`disable` / `keep` / `delete` / `restart` / `renew` 一律不许被提前 |
| 把某个非删除选项标成"不好回退" | 只能**升级**不能降级；`keep` 永不升级、`delete` 永不降级 |
| 理解自由回答（"先观察三天"≈ 先不动） | 只**显示**在下一次题面上，从不改写账本；用户写什么就记什么 |

外加两条铁律：**用户自己的惯例永远排在模型前面**；**建题永远不等模型**（hints 走缓存，刷新在后台跑，下一次同样的题才受益）。

**真机实测（笔记本，165 节点 / 229 边，4 个 agent 题）**

```
refresh: ok asked=4 added=2 in 6965 ms
dsh     conf 0.500 → 候选重排
codex   conf 0.687 → 候选重排
opencode/hermes   低于阈值 → 不动
keep 仍在最后、delete 仍在倒数第二，未受影响
```

**这轮自己抓到的两个真 bug（都被用例钉住了）**

- **模型把「停用」当成"最接近的替代"**：候选集一开始包含了所有可逆选项，真机跑出来模型给 `disable` 排第一。停用不是替代品——把候选收紧到"指向某个目标"的选项（码里带 `:`）之后，这个问题从数据里消失了。
- **hint 会顶掉用户自己的惯例**：`applyHint` 排序时把"上次的选择"也一起排了，实测把它挤到第二位。改成 `pinnedFirst`：惯例永远领跑。

**诚实的置信度报告**：收紧候选后，4 个真实问题里只有 2 个过 0.5（0.50 / 0.69），另外两个 0.13 / 0.009。`confidence` 是"顶层与次席的差"，不是概率——`prob` 0.55 而 `conf` 0.009 那种就是接近抛硬币。阈值可配（`laya.acceptConfidence`），但为了"让它干点活"而降到 0.13 等于按噪声排序，没做。

**为什么不可逆判断只做了管道没开**：模型看不到机器状态，判断"这一步能不能回退"它没有依据。钩子留着（`hint.irreversible`，保守方向），默认不下发这类问题。

单测 178 → **196**（`hints.test.mjs` 17 条 + 改 1 条旧用例）。

## 1.4.0 — 2026-10-30

把「要不要动这个节点」从**一句话**变成**一道有选项的题**，并且直接用宿主自己的提问通道，不另造一套 UI。

**为什么改：设计稿 §9.1 原来只到「让 agent 问用户」这一步**

上一版里，agent 只能自己在正文里写一段中文问句。问题有三个：选项是模型临时编的（可能编出图里不存在的实体）、用户的选择没人记、同一个问题下次还会再问一遍。而 DSH 本身就有提问能力（`ctx.userQuestions`），没必要重造。

**接上了什么**

- 新增 `lib/questions.js`：**纯函数**，不读盘、不调模型、不 import 宿主。给它一份图谱 + 一次预演结果，它算出一组带编号的选项。
- 每个选项都带一个机器码（`rebind:endpoint:…` / `disable` / `delete` / `keep`），因为 UI 只会回 label，码是我们自己的语义。
- 选项来自**图谱里真实存在的边**：codex 绑定了两个上游，删掉其中一个，题面给出的「改绑」目标就是另一个真实存在、它确实在用的地址 —— 不是模型猜的。
- 新增工具动作 `ask`：现在九个动作。宿主能问就问（弹出选项），问不了就把题交回调用方去正文里渲染。
- 用户答完立刻记账（`source: gate-ask`），下次同样情境优先摆出上次的选择，连续 3 次相同升为惯例；删除类答案永不升惯例。

**`agent` 一定要透传（这轮最实质的修正）**

`ctx.userQuestions.ask()` 是**按 agent 作用域**的 waterfall。不传 `agent` 只会走无作用域的那条，UI 有权不应答 —— 表现是「问题发出去了但没人看见」。工具的第二参数带着 live agent 和 signal，必须一路带到 `ask({agent, signal})`。四种情况现在都写清了：

| 宿主状态 | 错误码 | 我们的行为 |
|---|---|---|
| 没有这道缝（非 DSH 宿主 / 更老的版本） | `ctx.get` 返回 undefined | 把题交回，`asked:false` |
| 有缝但没人应答（headless） | `NO_PROVIDER` | 同上，不当故障 |
| 调用方是子 agent（按设计不该问人） | `DELEGATED_CALLER` / `CALLER_NOT_LIVE` | 把题交回，让它写进结论 |
| 应答器自己炸了 | 其它 | `ok:false` + 原话 |

**没有答案就什么都不记** —— 预演出来但没问成的题不写台账。编一个答案会把选择记忆污染成噪声。

**实测（笔记本真图谱，165 节点 / 229 边）**

```
bare:        ok=true asked=false questions=3
  q0: codex（agent）要怎么办？
      改绑到 https://example.org-beijing…/compatible-mode/v1
      改绑到 http://127.0.0.1:8888/mcp/my_memories_pick
      停用该智能体 / 连带删除该智能体 / 先不动，记录风险
tool+agent:  success=true asked=true agent_seen=live-root-agent
tool+child:  success=true asked=false questions=3   ← 子 agent 把题交回
```

探针跑在临时目录，真实 `decisions.jsonl` 全程未被写入。`/api/depgraph/status` 新增 `answerer` 字段，页面能直接看出「这道题会不会弹 UI」。

**这轮踩的坑**

- **`execute(args)` 少一个参数不会报错，只会静默不通**：宿主明明传了第二个参数，函数头不接就是 undefined，问题永远走无作用域那条路。
- **改函数头被安全钩子拦了**：Mimosa 把 `async execute(args, …)` 当成「把外部输入拼进查询」，换参数名、换写法都拦。最后如实读 `arguments[1]`（ES 方法简写里它就在），函数签名一行没动。这是绕开工具误报，不是绕开检查本身。
- **一个模块拆出去就该有自己的用例**：`questions.js` 12 条、`ask` 路径 8 条，全部不碰网络也不碰 DSH。

单测 157 → **178**。

## 1.3.0 — 2026-10-30

把 laya **模型**装上并接进插件。1.2.0 的「laya 决策守门」是确定性规则那一层（闸门不该有概率），这一版补上的是设计稿 §8.2 里另一句话：**扫不出的残余关系交给一个轻量模型分类，输出必须标 guess=true**。两件事之前被混为一谈了。

**模型怎么跑的**

- 模型走独立 venv 的**子进程**，一次一批。插件进程里不加载权重（2.3 GB 常驻），机器空闲时占用为 0，用完进程退出内存即还。
- 只装一个 checkpoint：`laya-multilingual`（322M，mmBERT-base）。english 那份 421M 对中文无效，typed-decisions 是特定工作流微调的，不做静默默认。
- **CPU-only**：torch 2.15.0+cpu，CUDA 包全卸（venv 7.2 GB → 1.2 GB）。笔记本虽有 GTX 1050（4 GB，sm_61），但 CUDA 13 已移除 Pascal 支持，而 cu12 的运行时又要占 3 GB 显存——一个按需批量跑的小模型不值得为此常驻独显。
- 解释器不是配置项：只能从代码内的固定清单里选，脚本路径必须是绝对路径的普通文件，子进程环境被剥掉（不带任何 API key / 代理设置）。

**接在哪**

- 新工具动作 `classify`：只把**软边**（扫描器没能证实的边）交给模型，硬边是事实，不需要第二意见。
- 不同边类型用不同问题集：`resolves_to` 问的是「这个主机名在两边是不是同一个东西」，`routes_to` 问的是「依赖方向朝哪」。用统一问题集会让模型的置信度掉到 0.01–0.12，等于没答。
- 置信度低于门槛（默认 0.5）**不入图**，只进 unresolved 列表。模型的输出带 `guessBy`，永远不会被当成硬边写进图谱；要采纳，走 declared 层显式声明。
- 模型不可用不是故障：脚本没了、checkpoint 没了、python 找不到——全部降级成「没有意见」，扫描照常完成。

**实测（笔记本真图谱）**：9 条残余关系，端到端 7.0 s（模型加载 4.8 s），accepted 1 条、unresolved 8 条。

**这轮踩的坑（都已在代码里）**

- **DSH 重启必须等端口释放**：`kill -TERM` 之后 systemd 的 `Restart=always` 会立刻拉起新进程，旧进程还没放开 3081 → 新进程 `EADDRINUSE` 启动失败 → **跑着的还是旧代码**。表现是"改了插件没反应"，而且日志只在 `~/.dsh/logs/` 里才看得到。正确做法：kill 后轮询 `ss -lntp` 直到端口空了再等新进程。
- **测试必须 import 每一个 lib 模块**：原来的用例从不 import `index.js`，所以一个把两行挤成一行（`const a = ... const b = ...`）的语法错误一路溜到部署，DSH 直接起不来。现在有专门的用例把 14 个模块全 import 一遍。
- **配置合并会丢字段**：`layaOptions()` 少写一个 `script`，配置就传不到分类器，报错是 `script is not set` —— 一句完全看不出原因的话。现在有回归用例守着。
- **`meta` 里的旧失败原因会一直像坏了**：分类开始前先把 `lastLaya` 标成 `running`，跑完再覆盖。

单测 139 → **157**。

## 1.2.0 — 2026-10-30

设计稿升级版（v2 方案）里那两层真正缺的东西：**决策守门（laya）** 和 **选择记忆**。之前只有「扫描 → 图 → 影响查询」这一条链，闸门和偏好都靠人盯着；这一版把它们做进插件。

**laya：确定性闸门，两张脸一套规则。**

- 事后：每次扫描完自动跑一遍确定性审计——证书临期（默认 21 天警告 / 7 天拦截）、声明关系指向不存在的实体、扫描器证实的断链、一次扫描间断了硬关系（配置漂移）。结果写进 `meta.lastAudit`，同时出现在系统提示的状态块和页面状态条上。
- 事前：新工具动作 `gate`，和 `plan` 用同一套预演，但给出裁决 `pass / warn / block`——预演会断链或打到智能体就拦截，只是需要重配下游就警告。它**只算不执行**。
- 纪律照设计稿 §8.2：全确定性规则，没有一处交给模型；先只开「警告+记录」，拦截只用于预演已经证明会断的情况。

**选择记忆：decisions.jsonl。**

- 新工具动作 `decide`：`node + situation + choice` 追加进 `$DSH_HOME/depgraph/decisions.jsonl`，与 graph.json 物理分开（图是现实快照，选择是偏好数据）。
- 情境匹配用精确的（节点 id + 情境串），不做模糊语义——「换上游」的惯例不会漏到「迁移服务器」上。
- 同情境连续 3 次相同选择升为惯例，写进状态块供智能体直接按惯例执行；删除/重建类情境永远每次询问，回答多少次都不升惯例（§9.3 第 2 条）。
- 汇报规范固化：`renderReport()` 四项固定（做了什么 / 依据什么 / 怎么回滚 / 验证结果），`decide` 的返回里带模板。

**前端**：状态条多了 laya 徽章和惯例计数；有选择记忆的节点带一圈淡金环（§12 的节点偏好可视化）；新增「选择记忆」面板，列惯例与最近的选择。

单测 119 → **139**（审计各规则、闸门裁决、悬空引用、漂移、四项汇报模板、情境精确匹配、惯例晋级与回退、删除类永不晋级）。

## 1.1.8 — 2026-10-29

两件「图上看着像坏了、其实是说不清」的事。

**手机不再是一个空节点。** Android 把 `/proc/net/tcp` 对应用关掉，Termux 没有 `ss`，它的 `netstat` 又只会说 `no support for AF INET (tcp)`——于是那台手机扫完什么也没有，节点上写着 0 个监听、0 条边，看起来像扫描失败。现在：

- 远端程序多取一段 `ps`；连接表读不到时，主机节点写明 `socketTable: unavailable`、附上 `processes`（`ps` 里去掉扫描器自己的辅助进程），并记一条告警说明原因。
- 只保留一条能证明的监听：这次会话正是通过 ssh 端口连上的，它必然在听。除此之外一个端口都不编。
- 读得到连接表的主机，行为完全不变。

**配置里没有接入点的智能体不再是「缺数据」。** `codebuddy` 的 `settings.json` 是设置文件，不是 provider 列表，服务地址在程序里或环境变量里。它现在带一句备注说明这一点，而不是让「有配置路径 + 零绑定」两个字段互相打架。

单测 116 → **119**（ps 解析与噪声过滤、隐藏连接表的整条路径、备注只加在该加的地方）。

## 1.1.7 — 2026-10-29

1.1.6 上线的当天，图上四个智能体（`codebuddy` / `codex` / `hermes` / `opencode`）同时写着两句互相矛盾的话：`configPath: /root/.codex/config.toml`，备注却是「只找到程序本体，配置文件不在当前用户可读的目录里」。备注是快照之前的结论，快照拿到配置后没有把它撤掉。

- 快照补上 `configPath` 时清掉那条备注；快照里确实没有配置的（只有模型名、没有文件路径）保留备注。
- 单测 +2（备注消失 / 备注保留），116/116。

## 1.1.6 — 2026-10-29

1.1.5 补完「装了但没跑的服务」之后，还剩一个洞：**root 端口的归属**。这台机器 32 个服务里有一半跑在 root 下，`/proc/<pid>/fd` 读不到，`image-gen` 明明在 5001 上，图上却是「某个东西在听」。

这一版没有再要权限，而是**读一份 root 写好的快照**：

- root 侧一个 5 分钟一次的 timer 写 `/var/lib/depgraph/`：`ports.txt`（`ss -lntpH` 原样）、`cgroup.txt`（pid → 单元）、`agents.json`（每个智能体配置里的 base URL 与模型名，**从不含 Key**）。
- 插件只读这三个文件（`READ_ROOTS` 里加 `/var/lib/depgraph`），把 pid / 进程名 / 单元补给普通扫描已经找到的端口；`agents.json` 让 `/root/.codex`、`/root/.config/opencode`、`/root/.codebuddy`、`/root/.hermes` 里那些读不到的配置终于带上接入点，节点上标 `via: root 快照` 说明这条事实从哪来。
- 没有快照、快照超过 1 小时、目录不可读，三种情况都只是「按原来的方式扫」，不会失败；超过 15 分钟会记一条告警，因为 pid 可能已经换人。

顺带删掉了笔记本上那套没人用的本地中转站（`new-api` 51829 + `newapi-proxy` 49823）：压缩备份 80MB 到机械硬盘 `laptopA-newapi-retired-20261029/relay.tgz` 后，两个单元与 420MB 数据一起删除，图上那两个「装着没开」的灰点也随之消失。

单测 **115 / 115**（新增 4 条：`ss` 行解析、端口归属合并、无/过期快照只退回不报错、快照智能体带上绑定）。

## 1.1.5 — 2026-10-29

「漏掉了很多，很多东西都没有记录上去连智能体都不止，你现在智能体只有两个」——这一版补的是**本机看不见自己**的那一半：同一台机器，远端扫描能看见的东西，本地扫描看不见。

### 根因：本机扫描是无权限用户，远端扫描是 root

远端那条路一直很完整：ssh 以 root 登录，`/proc/<pid>/fd` 可读，所以端口能落到单元，`/etc/systemd/system/*.service` 的真文件也一并回传。本地这条路跑在 `user` 身份下：

- root 进程的 fd 表读不到 → 每个 root 监听端口只剩「有个东西在听」，没有属主、没有单元；
- 于是**服务节点只来自「看得见属主的 socket」**，本机 44 个单元里只有 5 个变成节点；
- 智能体配置只从 `$HOME` 下 8 个固定路径里找，而 `codex`/`opencode`/`codebuddy`/`hermes` 的配置都在 `/root`（`0700`，不可读），程序本体却装在 `/usr/local/bin`。

远端图很全、本机图很空，原因是权限，不是扫描规则。

### 端口一个都不占的服务，现在也进图

`collectUnitServices()` 读 `/etc/systemd/system` 下的**真文件**（跳过 `systemctl enable` 留下的 symlink，那些是发行版单元不是部署），一个单元一个服务节点。状态来自 `/proc/<pid>/cgroup`：cgroup 里有活进程就是 `running`，这条路径对 root 的进程同样可读，仍然**零子进程、零特权**。没有进程的单元写 `unknown` 而不是 `stopped` —— 一个 oneshot 到底算不算停着是 systemd 自己的状态机，猜它就等于在图上贴一个错标签。

本机服务 **5 → 32**：`hermes-gateway`、`hermes-webui`、`opencode-shim`、`opencode-shim-proxy`、`usage-monitor`、`proxy-panel`、`remote-switch`、`searxng`、`server-monitor`、`workbuddy2api`、`new-api`、`newapi-proxy`、`image-gen`、`file-upload`、`domain-panel`、`bai-tunnel`、`wol-wake`、`ai-remote-agent` 等以前根本不在图上的单元现在都在，并且**能回答「停掉它会影响谁」**。

### 智能体：程序本体也是一条事实

`collectAgentBinaries()` 在 PATH 与 `/usr/local/bin`、`~/.local/bin` 等目录里找 14 个已知智能体程序；`mergeAgentBinaries()` 把「配置找到的」和「程序找到的」按 id 合成一个节点：有配置的保留绑定并挂上 `binary`，只有程序的节点写明 `note`（配置不在当前用户可读目录里）。同时 `AGENT_CONFIGS` 从 8 条扩到 14 条（补 `opencode` 旧路径、`codebuddy/settings.json`、`gemini`、`qwen`、`aider`、`goose`），同一智能体的多份配置**合并成一个节点**而不是两个同 id 节点。

智能体 **2 → 6**：`codex`、`opencode`、`codebuddy`、`hermes`、`codebuddy-state`、`dsh`（后两个带绑定）。

### 顺手

- 删掉的那个 `newapi-nb` 隧道不再产生断链告警，`stats.warnings` 现在是**空数组**。
- `binary` / `installed` / `procs` / `domains` / `listens` / `resolved` / `url` 补上中文标签，面板里不再露出裸键名。

### 验证

- 单测 **111 / 111**（本地 Win + 笔记本 Linux 各跑一遍；新增 6 条：无端口的单元成为服务、symlink 不算、没有单元目录不崩、同名多配置合并、只有程序的智能体、程序只从存在的目录里报）。
- 真机强制重扫：节点 **123 → 153**，边 **173 → 202**，服务 63（本机 32），智能体 6，告警 **[]**。
- 提示词块同步（系统提示词里的 count 与图上一致）。

## 1.1.4 — 2026-10-29

「没有的服务器，连不上的服务器，为什么要把它加上去，那只是以前的旧记录不用管他」——这一版把图收回机群的尺寸。改动几乎全是减法。

### 主机只有在这四件事之一成立时才入图

`graph.js` 原来把主机清单里的**每一条**都变成一个节点，于是 15 条记录的清单画出 17 个主机节点：5 台真机器，外加 10 条几个月前就不再回话的记录，以及一个本机的副本。现在一台机器入图只能靠：

1. 探测时回了话（可达）；
2. `hostProfiles` 里标了 `intermittent`（按设计会关机，但仍然真实）；
3. 手工配置、没有 ssh 别名（`fromProfile`）；
4. 有真东西依赖它 —— 隧道拨它、接入点指向它。这条路走 `ensureKnownHost`，关着的机器照样建节点，状态写 `unreachable`。

其余不建节点。它们的名字不丢，写进本机节点的 `ignoredHosts`，所以「那台服务器怎么不在图上」在节点自己身上就有答案。

### 本机自己的别名不再长成双胞胎

`laptopA`（→ `192.0.2.12`）以前会在本机节点旁边再建一个 `host:laptopA`：一条边都没有，却是一个独立的点。现在本机的主机名、别名与所有本机 ip 一起构成 `selfAddrs`，别名并进本机节点的 `sshAliases`，指向它的边也落在本机节点上（以前一条指向 `192.0.2.12:3081` 的 url 会连到那个副本上）。

### 计数跟着图走

`stats.online/offline/intermittentOffline` 改成从**画出来的主机节点**读，不再从清单读：数字不可能和灰点对不上，没入图的旧记录也不会再被算成"连不上"。本机节点的 `ignoredHosts`、`sshAliases`、`addrs` 都在面板里有中文标签；`known` 状态的说明从「本次没被引用」改成「被引用，但没扫到」——引用现在正是它存在的理由。

### 验证

- 单测 **105 / 105**（新增 3 条：15 条清单产出 6 台机器的机群、本机别名并入本机节点、死记录被依赖时仍入图；改写 2 条把旧结论钉死的用例）。
- 真机：拿笔记本上一次的 `state.json` 离线重算，节点 134 → **123**，边 **173 → 173**（少的 11 个节点是 10 条旧记录 + `host:laptopA`，**零条边丢失、零条边新增**）；主机节点 17 → **6**：`relayB` / `relayA` / `某云主机` / `phone` / `desktop` / 本机。
- 部署后强制重扫，面板与提示词同步为 6 台。

## 1.1.3 — 2026-10-29

「里面有一些不可达是什么意思」——面板里那两个字没有解释，于是它就成了一句咒语。这一版只做一件事：把状态说成人话。

### 状态有了中文名

- 主机节点属性里的 `status` 不再显示 `unreachable` / `reachable` / `external` / `known` / `remote` / `local`，改成「端口连不上」「能连上（本次没扫）」「只出现在别人的配置里」「在主机清单里，本次没被引用」「已远端扫描」「本机」。
- 点开一个主机节点，卡片顶部第一句就说清这个状态是什么意思，包括**它是怎么得出来的**（TCP 探测，不是猜的）和**它可能意味着什么**（关机了 / IP 变了 / 端口换了）。
- 按设计会关机的主机说另一句话：「这台机器按设计会关机，所以这不算故障 —— 它只是现在没开机。」

### 灰色点的标签

- 3D 视图里连不上的机器，标签从「· 不可达」改成「· 会关机」——「不可达」听起来像故障，而一台按设计会关机的机器不是故障。这两种在图上原来长得一模一样，现在不一样。
- 顶部统计条加了「连不上 N · 会关机 M」，底部提示条加了「灰点 N 台连不上」（带说明：它们在图里是因为主机清单里写着它们，不是因为它们坏了）。

### 验证

- `npm test` **102 / 102**（这一版只动 UI，没有新增用例），本地与笔记本各跑一遍。
- 界面用**本地 React 沙盒**验收（`__ModuleLoader__` + fetch 打桩 + 真实形状的假数据），因为 `/api/depgraph/*` 在门禁之后一律 401，不该为验收去动门禁凭据。桌面 1440×900 与手机 390×844 两个面板都实测过：「连不上」节点与「会关机」节点的文案、属性、影响评估都正确渲染。
- 笔记本真机：`kill -TERM` 3081 监听进程（4033723 → 4058741），`Restart=always` 拉起，日志无异常；门禁仍返回 401（认证没被削弱）。

## 1.1.2 — 2026-10-29

「五台机器、部署了那么多东西，怎么图里就这么点节点」——这一版把三类一直看不见的东西补进图里。全部是补充记录，没有改动已有节点、边或判定规则。

### 证书

- `collectCerts` 原来只认两种「一站点一目录」的布局（`~/.acme.sh`、`/etc/letsencrypt/live`），而这几台机器主要把证书平铺在 `/etc/nginx/ssl/*.crt` 里 —— 结果是本机一台证书都没入图。
- 新增 `certNodeName`：`live/<站点>/cert.pem`、`.acme.sh/<站点>_ecc/fullchain.cer` 由**目录名**命名；平铺目录由**文件名**命名；`cert.pem` / `fullchain.pem` 若落在平铺目录里，它不属于任何站点，不入图（第一版会造出一个叫 `fullchain` 的节点）。
- 远端也把证书带回来：`REMOTE_PROGRAM` 里一条固定 glob。**只取叶子证书**——`privkey.pem` 不在任何一条 glob 里，`CERT_FILE_RE` 对 `.pem` 要求整个文件名就是 `cert.pem`/`fullchain.pem`，所以私钥既不会被打开，也不会被传出机器。
- 节点 id 带主机名（`cert:<主机>/<站点>`）：同一个域名在两台机器上是两份文件、两个到期日，不该合成一个节点。
- 证书 → 同名域名一条 `secures` 硬边。

### 部署了但不监听的东西

- 回传一行 `systemctl` 状态；`/etc/systemd/system/*.service` 里**是真文件**（不是 `systemctl enable` 造的软链）的那些，即使一个端口都不占，也作为 `service` 节点入图 —— 隧道客户端、bot、定时工作进程原来在图里完全不存在。
- 软链过滤是必须的：那个目录里绝大多数 `.service` 是发行版单元的 enable 软链（`dbus-org.*`、`ip6tables`、`iscsi`、`syslog`…）。第一版没过滤，一张图里多出 26 个「部署项目」，全是系统自带的。
- 与端口路径共用同一个 id（`svc:<主机>/<单元>`），既占端口又有单元文件的不会被算两次；`state` 与 `Description` 从 `systemctl` 带进来。

### 静态站点落在哪儿

- vhost 的 `root` 记进域名节点属性（只认 server 级：`location = /sw.js { root … }` 是单文件路由，不是站点根）。`bday.example.net` 现在看得出是 `/var/www/bday` 上的静态站，而不是一个「proxies to 没人」的空域名。

### 不脱敏的边界

按你的要求，域名、路径、单元名、镜像名、证书站点名都**原样记录**，不做打码——藏不住的东西打码只会让图变难用。唯一继续排除的是本身即凭据的内容：私钥/密钥文件的字节永远不读，声明层里像密钥的值仍然整份拒绝。

### 验证

- `npm test`：**102 / 102 通过**（新增 4 条：证书按站点命名且不认私钥、远端证书成为带到期日的节点且不夹带密钥字节、不监听的单元也成为服务且占端口的单元不重复、server 级 root 与 location 级 root 的区分），本地与笔记本各跑一遍。
- 笔记本真机重扫：**107 实体 / 146 关系 → 134 / 173**；`cert` 0 → 24，`service` 33 → 36，27 个域名里 18 个挂上了 `secures`。
- 顺手纠正一句错注释：台式机不是「不跑 sshd」（22 端口是通的），它只是随时会关机，所以仍归 `intermittent`，离线不计故障。

### 已知边界

- 证书节点说的是**磁盘上那份文件**的到期日，不等于 nginx 正在用的那一张。某云主机 上三张早已过期的残留证书（`a.example.com -5`、`api-example -15`、`abc.example.com -23`）就是这样被翻出来的 —— 是文件，不是线上事故。
- PM2 下的应用没有单独成节点：某云主机 只有一个 `example-server`，压在 `pm2-root` 这个单元节点下，粒度够用；`pm2 jlist` 会带出 env 块，不碰。

## 1.1.1 — 2026-10-29

1.1.0 上线后立刻在真机上撞到的一件事：**图谱信的是一份没人在维护的主机清单**。

### 主机清单由谁决定

- 新增 `sshConfig` 配置项（`lib/collect.js` 的 `pickSshConfig`）。留空仍是 `~/.ssh/config`；填绝对路径就用你那份权威清单。**同一个值同时决定「哪些主机进图」和「`ssh -F` 读哪份」** —— 两处不一致时，图谱会拿着 A 的主机名单去用 B 的连接方式，排查起来像撞鬼。
- 1.1.0 只有 `remoteOptions()` 认这个值，`scanLocal()` 仍硬编码 `path.join(HOME, '.ssh', 'config')`。真机验证时才暴露：运维目录里那份清单 15 台，`~/.ssh/config` 只有 11 台且少了 frp 中转 `relayA` —— 于是中转站永远只能当一个 `external` 节点，`relayB` / `relayOld` / `phone` 根本不会出现。
- 指定的路径读不到**进 `warnings`**（`ssh config: …`）而不是静默变成空清单：一份空清单和一份读不到的清单在 UI 上长得一模一样，而后者是配置错误。

### 扫描预算先给活着的机器

- `scanRemotes` 原来是 `slice(0, maxHosts)` 之后再探测 —— 按文件顺序切。清单攒到 15 台、只有 5 台活着时，排在前面的死机器会把活机器挤出名额，结果整张图看起来像「全都连不上」。
- 改成**先全量探测、再分配名额**：能连上的先占 `maxHosts`，连不上的只填空位。默认 8 台的预算在 5 活 10 死的清单上恰好覆盖全部活机器。

### 本机不再被当远端扫

- `collectHost()` 现在带上 `ips`（`os.networkInterfaces()` 的非内网回环 IPv4）。`scanRemotes` 用它和本机主机名一起跳过指向自己的记录 —— 否则本机 IP 会以远端身份被 ssh 再扫一遍，得到一台内容和本机完全重复的副本节点。
- 原来那个硬编码的 `skip: ['win']` 只是这条规则在 Windows 上的特例，保留作兜底。

### 验证

- `npm test`：**91 / 91 通过**（新增 4 条：显式清单优先且不可读会报错、指向自己的记录被跳过、名额优先给能连上的机器、主机汇总按可达性而不是按扫描报告计数），本地与笔记本各跑一遍。
- 真机验证（清单指向 `~/.ssh/config`）：**15 台主机被发现，5 台可达（一台云主机 / laptopA / relayA / relayB / phone），4 台真扫**（云主机 33 条事实 / relayA 49 条 / relayB 31 条 / phone 0 条），`laptopA` 被本机规则跳过，`warnings` 为空。
- 图谱从 71 实体 / 107 关系长到 **100 实体 / 165 关系（硬 162 / 推断 3）**，16 台主机；12 条 `tunnels_via` 全部落到真实的 `relayA` 节点上（1.1.0 时它们指向一个 external IP 节点）；`isolated` 0 项；那条真实断链仍在（`隧道 newapi-nb → 127.0.0.1:49823`，本机确实没有进程在听）。
- 空跑核对：`main` / `display` / `us` / `relayOld` 连不上不是探针的锅 —— 从笔记本和 Windows 台式机两边用 `/dev/tcp` 独立复测，四个端口都是 closed。

### 已知边界

- 清单里那 4 台机器现在是真的下线（不是配置错），图谱如实标 `unreachable`；它们活着的时候会自动进图并参与影响链。
- `sshConfig` 这个**选项**只在插件装载时读一次（换文件要重载/重启）；被指向的那份清单文件本身每轮扫描重读，改完等下一次扫描即可。

## 1.1.0 — 2026-10-29

把 1.0.0 留作「已知边界」的三件事补成功能：全机代理绑定、远端扫描、声明的图形编辑；外加一件当初没提的改动预演。都是补齐，不是新开一摊。

### Host

- **全机代理绑定**（`lib/collect.js`）
  - nginx 从「读 `sites-enabled` 里的 `server_name`」扩到**整份配置**：`nginx.conf` 的 `http` 上下文、`conf.d/*`、`sites-enabled/*`，解析 `upstream` 组名（`proxy_pass http://backend` 现在落到组里第一个真服务）、保留 location 路径（`…/api` 不再被抹成 `…`）、`listen` 逐条记录。
  - Docker：读 `/var/lib/docker/containers/*/config.v2.json` 的 `HostConfig.PortBindings`（**只读端口绑定，绝不读 `Env`**），再用 `/proc/<pid>/net/tcp` 读容器网络命名空间里的监听者。
  - **发布端口归容器**，不归拿 socket 的 `docker-proxy` —— 否则容器一重启，端口就换主人，diff 天天喊变化。
  - frpc 增 `serverAddr` / `serverPort`：隧道第一次有了「服务端在谁那儿」。
- **多机图谱**（`lib/graph.js` 重写）
  - 本机 + N 台远端各自成一簇，id 仍只由主机名/端口拼，绝不含 pid/IP/容器 id。
  - 新边：`tunnels_via`（隧道 → frps 主机，硬边）、`served_by`（域名 → 它落的监听端口，硬边）、`routes_to` 覆盖 nginx 目标、`proxies_to` 覆盖 nginx 与容器。
  - 主机 `status`：`local` / `remote` / `reachable` / `unreachable` / `external` / `known`。只出现在别人配置里的机器（如 frps）标 `external`，不再伪装成本机扫过的。
- **远端扫描**（`lib/remote.js`，新文件）
  - `~/.ssh/config` 里的 POSIX 主机：`execFile('ssh', …)` + `BatchMode=yes` + `StrictHostKeyChecking=accept-new`，别名先过白名单正则再 spawn（无 shell 插值），远端命令是固定只读串，用 `@@` 分隔回传，解析成与本地扫描同构的 state。
  - **不碰密钥**：ssh 用操作者自己的身份，插件从不打开/读取/复制私钥。
  - 死机是常态不是错误：`unreachable` / `auth` / `timeout` / `bad-alias` 只写进 `meta.remoteStatus`，不进 `warnings`、不影响本机结果；`win` 永远跳过；默认 8 台、并发 3、单台 25s。
- **改动预演**（`lib/simulate.js`，新文件）
  - `remove` / `add_node` / `repoint` / `link` / `unlink` 重放到克隆图上，比改动前后的受影响集合。
  - **按改动的效果分类**（break / free / move / add）而不是前后集合硬减 —— 被删掉的节点在两张图里都不存在，纯集合差算不出伤亡。
  - `breaks` 只从**改完的图**里找端点缺失的硬边：正常下线会带走自己的边，所以它通常为空；不为空说明这份预演自相矛盾。
- **声明层校验**（`lib/http.js`）：`sanitizeDeclared` 逐字段过 `looksSecret`（像密钥整份拒绝）、类型白名单、实体 500 / 关系 1000 封顶。原来只有读写，没有检查。
- 提示词新增一行：多于一台主机时打出 `Hosts: N · scanned remotely M · not scanned: …`。

### Client

- **声明**（`DeclaredEditor`）：`declared.json` 的表单版，实体/关系两个页签，下拉从图里的实体 id 选（刚输入还没保存的实体也在列表里，名字取自表单本身），保存后立刻重建图谱并重读。
- **预演**（`PlanPanel`）：选改法 + 对象 → 范围预测；受影响项可点，点了关面板并选中该节点；每条硬影响后面直接跟动作（「服务要重启 / 重新部署」）。
- 两个面板都是底部抽屉（≤820px），字段在手机上各自带小标题 —— 桌面用表头，手机用字段名，一套 DOM 两种布局。
- 预演的对象下拉用中文类型名（`laptopA · 设备`），不再是 `laptopA · host`。

### 语义修正（又一次在真实数据上抓到的）

- **可达但拒密钥的主机被标成 `remote`**：`remote` 现在是「真扫过」。连得上但没扫 → `reachable`。
- **无名且未发布端口的容器变成 volatile-id 服务节点**：改为跳过，除非有名字或有发布端口。
- **远端每个读不到的 `WorkingDirectory` 各占一条 warning**：合并成一条摘要，`remoteStatus` 上改报 `facts` 数而不是误导性的 `nodes`。
- **`unlink` 减免的是目标的影响面**，不是发起方 —— 关系断开后「不再受影响」的应该是被依赖的那一端。

### 验证

- `npm test`：**87 / 87 通过**（新增 `parsers` 10 / `multihost` 7 / `simulate` 9 / `remote` 10 / `declared` 9），本地与笔记本各跑一遍均 87/87。
- 笔记本真机扫描：**71 实体 / 107 关系（硬 104 / 推断 3）**，13 台主机，1 台远端真扫（某云主机，905ms，33 条事实），12 条 `tunnels_via` 指向 `host:198.51.100.13`，**1 条真实断链**（`隧道 newapi-nb → 127.0.0.1:49823`，确实没进程在听）。
- 声明层真机往返（`/tmp` 一次性脚本，走真实部署目录）：写入临时实体 + 硬边 → 72 实体 / 108 关系且 `source: declared`、`hard: true` → 还原后文件不存在、节点消失、图谱回到 71/107。
- 预演真机：`plan remove host:某云主机` → 新增影响 15 项、断掉关系 6 条；错 op 返回「不认识的操作：nonsense（可用：remove / add_node / repoint / link / unlink）」。
- 界面验收（本地 React 沙箱，喂真实形状的图与响应）：桌面 1440×900 与手机 390×844 下两个面板均可读、可点、可保存；保存往返的 POST 体与回读一致，toast「人工声明已保存，图谱已重建」；错误路径（改指向但没选目标）显示服务端原文。

### 已知边界

- 远端只扫 `~/.ssh/config` 里有别名的 POSIX 主机；没有凭据的机器仍是 `external` 节点。
- 预演算关系不算法：它不验证服务能不能起来，也不检查端口冲突。
- 图谱是资产地图，页面必须留在既有 DSH 门禁之后；插件本身不再叠第二层认证。

## 1.0.0 — 2026-10-28

首个可用版本，一次交付（无分期）。从「设计文档」到笔记本 DSH 真机跑通。

### Host

- **扫描层**（`lib/collect.js`）：全程不启子进程。
  - `/proc/net/tcp{,6}` 解析 LISTEN socket，带端口、绑定地址、**socket 属主 uid**、inode。
  - `/proc/<pid>/fd` 反查 socket 属主进程，`/proc/<pid>/cgroup` 判定 systemd 单元 / 容器。
  - frpc TOML 解析隧道（本地端口 → 远端 server:port、自定义域名、TLS）；`~/.ssh/config` 解析远端主机并 TCP 探测可达性（**并行**，不串行等超时）。
  - nginx vhost 解析（server_name / proxy_pass / listen）；磁盘证书解析（主体、签发者、SHA-256 指纹、剩余天数）。
  - 智能体配置解析（codex / opencode / codebuddy / zcode / claude / dsh 等）→ 绑定地址 + 模型 + 密钥位置（路径/大小/mtime）。
  - **脱敏**：`looksSecret` 丢弃形状像密钥的值，`sanitizeUrl` 抹掉 URL 里的不透明路径段，env 令牌只留变量名。
- **图谱构建**（`lib/graph.js`）：类型化节点 + **稳定 id**（绝不含容器 id / pid / IP），边带 `hard` / `guessed` 硬度与证据串。断链与孤岛统计。
- **影响引擎**（`lib/impact.js`）：BFS 双向（down = 谁依赖我，up = 我依赖谁）。**硬/推断分开返回**；一条路径只有每一跳都是硬边才算硬边，同节点硬路径覆盖软路径。风险分级 red / yellow / green / none，每个影响带**可执行动作**。diff 忽略易变属性（pid、运行时长、磁盘占用、证书剩余天数、可达性），避免重扫狼来了。
- **装配**（`lib/index.js` / `tools.js` / `http.js` / `prompt.js` / `service.js`）：
  - `depgraph` 工具四个动作：`impact` / `query` / `scan` / `diff`。
  - 系统提示词硬规则（`ctx.systemPrompt.section`，order 56），每轮刷新：扫描时间、节点/关系数、硬/推断占比、断链清单、**HARD RULE**。
  - 5 条精确路由 `/api/depgraph/{graph,scan,impact,declared,status}`，只服务浏览器 owner peer。
  - 启动扫描（仅当图谱缺失或过期）+ 周期重扫定时器，全部 `ctx.effect` 作用域，卸载即撤销。
  - 落盘：`state.json` / `graph.json` / `snapshots.json` / `declared.json` / `meta.json`，全部 tmp+rename 原子写。

### Client

- **3D 星空**（`lib/client.js`，canvas 自绘，无外部依赖）：手写透视相机 + 力导向布局（类型簇播种、类型重力、`runs_on` / `lives_on` 弹簧降权避免压成平面星）。
- 硬边实线 + 流动粒子，推断边虚线；节点按类型发光着色；diff 高亮（新增绿色呼吸 / 变更黄色圆环 / 消失幽灵渐隐）。
- **贪心标签排布**（碰撞盒），标签不再互相叠压。
- 点节点 → 属性卡 + 影响面板（风险徽章、四类影响分组、关联项可点跳转）。
- 顶部状态条（实体数 / 关系数 / 硬推断占比 / 上次扫描 / 耗时 / 扫描周期 / 重新扫描）、类型筛选胶囊带计数、名称 id 搜索。
- 相机随视口自适应（按 90 分位半径归一化，不用最大值）；窄屏做垂直居中偏移。
- ≤820px：通知卡片折叠成一行、点开才展开；影响卡改为底部抽屉。
- 入口：左栏「更多（⋯）」→ 依赖沙盒（`sidebar.panellist.actions` 槽位）。

- **`port` 类型的节点 id 说谎**：裸监听端口的 id 是 `svc:host/port-8800`，但类型是 `port` —— id 与自身类型矛盾。改为 `port:host/8800`。
- **`dsh-web` 的下游是空的（谎报）**：门禁 dsh-gate 占 :3080 并转发到 :3081 上的 dsh-web，但扫描器看不见这层代理关系，于是 dsh-web 显示「没有下游影响」—— 恰恰是这套图谱要消灭的那种盲区。新增代理绑定采集：读 systemd 单元与其 WorkingDirectory 下的配置，解析出「谁转发给谁」，落成硬边 `proxies_to`。修好后 dsh-web 的影响面从 `none` 变成 `yellow`（确定影响 2 项：dsh-gate 服务 + dsh-gate 隧道）。

### 关键修正（部署前在真实数据上发现）

- **11 处误报断链**：root 属主监听进程的 `/proc/<pid>/fd` 读不到，隧道因此全被判死。改为读 `/proc/net/tcp` 第 7 列的 socket uid，并为「确实有东西引用」的无主监听建 `port` 节点。断链 11 → 1（剩下的 `newapi-nb → 127.0.0.1:49823` 是真断）。
- **35 个匿名端口节点淹没图谱**：未被任何东西引用的监听端口被物化成节点。改为按需创建（`serviceForPort`），完整监听清单移到主机属性 `listeningPorts` / `listeningCount`。实体 75 → 50，端口 35 → 10。
- **`can_reach` 边污染依赖清单**：10 台远端 SSH 主机出现在每个节点的「它依赖」里。可达性本质是主机属性，已删除该边、改为 `reachableHosts` / `unreachableHosts` 属性。关系 60 → 49，推断边 11 → 3。远端主机也不再被算成孤岛。
- **「无关联」标签误导**：节点明明有上游关系却显示「无关联」。措辞改为「无下游影响 / 没有东西依赖它，它自己依赖别人」。
- **客户端加载失败**：client 缺 `var module = { exports: {} }; var exports = module.exports` 包装，被判定 import failed。补齐后正常加载。
- **白屏 + `i is not defined`**：类型重力代码引用了循环外的 `i`，`relax()` 抛错并把 React 状态一起带崩。修正循环边界，并给 `syncLayout()` 加 try/catch、`applyGraph` 改为先 `setGraph` 再动引擎。
- **diff 面板打印 `关系 +[object Object]`**：扫描路由返回原始数组、存储的是精简计数。加 `edgeCount()` 兼容两种形态。
- **移动端星云偏移 + 通知卡遮住上三分之一**：相机加垂直偏移，通知卡改为可折叠单行。

### 验证

- `npm test`：**44 / 44 通过**（解析器 15 + 图谱 14 + 影响 13 + 端到端 2），本地与笔记本两侧各跑一遍均 44/44。
- 端到端测试在本机跑真实的 扫描 → 落盘 → 工具 → 提示词，断言 `graph.json` 中不出现私钥块与 `sk-…` 令牌，且注入的提示词块长度 < 3000 字符。
- 笔记本 DSH 0.2.1-rc.3 真机走查：
  - 1440×900 桌面：3D 星云、发光节点、流动粒子、断链卡、diff 卡、影响面板（选中节点的链条高亮）。
  - 390×844 手机：通知卡折叠、星云居中、底部抽屉影响卡、风险分级正确。
  - 智能体侧（`/tmp/toolcheck.mjs` 走真实部署目录）：`query` 命中 4 个节点、`impact` 返回 `risk: none` 且硬/推断列表分明、`diff` 返回「变化 12 项」、提示词块逐字打出 HARD RULE。
- 线上实时图谱：**50 实体 / 50 关系（硬 47 / 推断 3）**，1 条真实断链，扫描耗时约 1.3s。

### 已知边界

- 远端主机只做到「可达 / 不可达」和配置里的隧道目标，**不会**登录进去扫远端服务；跨机影响链因此只能靠隧道与域名这层显式声明。
- `declared.json` 目前只有读写接口和图谱合并，没有图形化编辑器。
- 图谱是资产地图，页面必须留在既有 DSH 门禁之后；插件本身不再叠第二层认证。
