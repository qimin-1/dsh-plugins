# Changelog

## 1.4.0 — 2026-12-15

- DSH 0.3.0-rc.2 compatibility: `engines.dsh` moved to `>=0.3.0-rc.2 <0.4.0`. No behavior change.

## 1.3.3 — 2026-11-28

**触屏手势补上：单指拖动平移、双指捏合缩放。** 用户报「还有触屏也用不了」。图谱原来只有 mouse 的 `onMouseDown` 平移和 `wheel` 缩放，没有任何 touch 监听；`.dshp-graph` 虽然有 `touch-action:none`，但没有处理事件，所以手指既拖不动也缩不了。

- **绑定与 wheel 同一处**：`attachGraphWrap` 里注册 `touchstart/touchmove/touchend/touchcancel`（`touchmove` 非 passive），随画布挂载/卸载；列表→图谱切换自然重绑。
- **单指**：拖动超过 6px 开始平移（起点视图 + 总位移），此后 `preventDefault` 抑制拖动后的合成 click；未超过阈值则放行 tap，节点选中与徽标折叠保持原样。
- **双指**：按两指距离缩放（0.24–2.4×），并把「起始中点下的世界坐标」锚定到当前中点，捏合与双指拖动同时生效；捏合中途抬起一指则无缝转为单指平移。
- **CSS**：`touch-action:none` 同时加到 `.dshp-graphWrap`（原来只在 svg 上），Safari/WebView 不会把捏合当页面缩放。
- **测试 21/21**（`test/client.test.mjs` 增补：touch 三类监听、恰好一次、pinch 双触点分支、单指 slop），本地连跑 3 次；真机（CDP 触摸事件）验证平移、捏合、反向捏合、列表切换后重绑。

## 1.3.2 — 2026-11-28

**滚轮缩放真正可用。** 用户报「只能按按钮，不能鼠标放大缩小」。根因不是手感或逻辑，而是绑定时序：`wheel` 监听写在 `useEffect(..., [mode])` 里，面板打开时树还在加载，`graphWrapRef.current` 为 null，effect 提前返回且 `mode` 不变就再也不会重跑；按钮是 React 直接绑的所以一直能用，滚轮要等「列表→图谱」切一次（重建画布、effect 重跑）才恢复。真浏览器复现：首次打开 dispatch wheel 后 `defaultPrevented=false`、transform 不变；切一次后同一事件即缩放且 `defaultPrevented=true`。

- **改为画布 ref 回调绑定**：`attachGraphWrap` 在节点挂载时 `addEventListener('wheel', …, {passive:false})`，卸载时移除；列表/图谱切换自然重绑，不再依赖 effect 时机。
- **deltaMode 归一**：`deltaMode 1/2`（行/页，Firefox 与部分鼠标）按 16px/画布高换算成像素，一格的缩放手感跨浏览器一致。
- **顺带修 stamp 抖动**：`#reloadIfChanged` 原来只比 `mtimeMs`，两次写落在同一时间片（Windows 粗粒度时间戳）会被当成没变——测试偶发失败暴露；stamp 改为 `mtimeMs:size`，外部编辑检测确定性。
- **测试 20 → 21（0 失败）**：新增 `test/client.test.mjs`，按注册形状断言滚轮必须由画布 ref 绑定、非 passive、卸载可解绑、deltaMode 归一；全量连跑 3 次 21/21。

## 1.3.1 — 2026-11-27

**外部写入不再被内存副本盖掉。** 真实事故：一次性导入把 `tree.json` 从 61 节点写成 64，运行中的插件仍缓存 61（列表/API 都看不到新节点），而任何一次面板写入都会把 64 覆盖回 61。修复：`PerceptionStore` 记录文件 mtime，`list/get/children/pathOf/subtreeIds/add/listArchive/getArchive/search/skeleton/stats` 入口先 `#reloadIfChanged()`；`#persist` 写后同步刷新 stamp。文件被删时保留内存（与记忆插件同一口径：删文件更像挂载坏了，不是遗忘指令）。**19 → 20（+1，0 失败）**：外部改 tree.json 后无需重启即可读到，且下一次写入会保留它。

## 1.3.0 — 2026-11-27

**标准改中性（v3.0, environment-neutral）：一份文本服务所有环境。** 用户问「要不要改成中性的提示词，这样都通用」——要。v2 把插图换成服务器世界，等于把 v1 的病反着得一遍（回手机又错配）；而这套框架自己的承诺就是 universal。中性≠抽象：纯抽象会掉建档质量（活树里模型自创 `projects` 就是证据），所以 v3 = **超集域提示 + 跨环境具体示例 + 示例降级为插图**。

- **framework.txt v3.0**：去掉 phone/server 版后缀；L1 提示明说「hints, not a closed set」，超集 `hosts / services / projects / apps.<app> / persons / events / tasks / files / inbox`，真正的新世界可自开域；四个示例跨环境（服务器主机+磁盘 / 手机应用钱包状态 / 与环境无关的人际承诺事件+任务 / 新容器内存上限，并注明手机步数同模具归档）；**新增硬规则：附录示例是插图不是观察，永不因示例而建节点**（活树 5 个假节点的根因）；source 中性超集 + 「用符合你所在环境的那个，别发明」；凭据禁令、`- ` 格式行、旧树不搬移全部保留。
- **迁移备份按旧主版本命名**：`framework.v1.bak.txt` / `framework.v2.bak.txt`……每换一代留一份，互不覆盖（v1 那份与 1.2.0 写下的同名兼容）。
- **prompt / tools / client 中性措辞**：注入块抬头「this user's world - machines, services, projects, apps, files, people」+「域提示是脚手架不是闭集」+「示例是插图」；工具描述与根级 add 附注同步；面板 placeholder 的 source 示例改 manual。
- **测试 19/19**：迁移测试扩到 v1→v3 与 v2→v3 两段（各自备份、互不覆盖、此后不写盘）；硬规则/中性措辞断言同步。

## 1.2.0 — 2026-11-27

**建档标准换到电脑/服务器口径（v2.0）。** 插件是从安卓手机原版搬来的，语法没问题，但示例、域提示和 source 枚举全是手机世界（WX钱包截图、小米健康步数、`apps.<app>` 优先），服务器上的真实事实（主机/服务/项目/迁移/证书）只能挤进 `system` 或自创域。这次只换口径，不动语法、不动用户数据。

- **framework.txt v2.0**：L1 提示改为 `hosts / services / projects / apps.<app> / persons / events / tasks / files / inbox`；四个示例换成主机对象+磁盘状态、nginx 服务状态、证书续期事件+任务、新容器内存上限（通用性证明）；`source` 枚举 `manual|agent|ssh|scan|log|screenshot`（screenshot 只在看真屏幕时用）；**新增硬规则：节点里永不写密码/token/私钥值，只记凭据在哪**；格式行要求带 `- ` 前缀（旧节点宽容读）。v1 的 `system/device/media` 旧树明确仍有效、读作 hosts、不强制搬移。
- **一次性迁移**：`store.#ensureFramework` 发现 `_framework` 内容缺 `Universal Framework v2.0` marker 时换全文一次，旧文写 `framework.v1.bak.txt`（已存在则不覆盖）；此后不再写盘。用户数据节点一个不动。
- **prompt.js**：注入块抬头改「computing environment - hosts, services, projects, files, people」；路标加「新机器事实归 hosts/services/projects；旧 system/device 仍有效」与凭据禁令。
- **tools.js**：描述与根级 add 附注的域列表同步；描述加凭据禁令。
- **client.js**：空态引导域列表、只读标准提示（去掉写死的 v1.0）、编辑器 placeholder 的 source 示例改 ssh。
- **测试 19/19**（原 14）：+2 store（v1→v2 一次性迁移+备份不重写、服务器版硬规则）、+1 tool（根级 add 域提示/v2 全文/凭据禁令）、+2 prompt（注入块口径、空树路标）。

## 1.1.0 — 2026-10-28

把「数据本身」画出来：新增默认的**图谱视图**，列表降为可选模式。

### Client

- 图谱视图（SVG）：深度分列、叶子顺排、父节点居中于子节点，连线为三次贝塞尔曲线；节点卡带类型色条、标题截断（中日韩按 1em 估宽）、子节点数徽章。
- 选中节点时**祖先链整条高亮**（蓝色加粗），详情卡显示面包屑。
- 交互：滚轮缩放（0.24–2.4×）、拖拽平移、`+ / − / 适应`；`fitGraph` 用签名守卫，仅在布局 / 画布尺寸 / 卡片开合变化时重新适配，不与用户手动平移打架。
- 画布避让浮动详情卡：宽屏在右侧预留卡片宽度，窄屏按卡片实测高度在底部预留；窄屏另留 46px 顶部安全区，节点不再钻到缩放按钮下面。
- 子节点数徽章改为**可点**（`stopPropagation` + 折叠切换），触屏不必靠双击展开；橙色数字表示该子树处于折叠状态。
- 窄屏（<720px）默认只展开两层（根 + 第一层），更深的子树折叠，避免整树缩到 3px 字；`detailOpen` 在窄屏初始为关闭，点节点才弹底部抽屉。
- 视图切换：头部 `图谱 / 列表` 分段控件；列表模式保持原样（缩进树 + 右侧详情 + 拖拽分栏）。
- 头部、详情卡、搜索面板、图例、缩放按钮全套视觉重做（不透明色板 + 深色模式变量 + 描边图标），不再透出壁纸。

### 验证

- `npm test` 仍 14/14 通过（本次只动 `lib/client.js`，未触及 store / tools / http）。
- 笔记本 DSH 0.2.1-rc.3 真机走查：1440×900 桌面（14 节点全展开、点 `wallet` 后 `apps → wx → wallet` 链高亮、详情卡在右且不压节点）与 390×844 手机（头部不再挤成竖排、搜索独占一行、默认两层、点徽章展开 `wx` 后自动重排为三列、点 `Morgan` 弹底部抽屉且画布自动上移）。
- 已知外部阻塞未变：上游配额耗尽 + 备用模型 `model_not_found`，模型端仍未真正发起 `perception` 调用。

## 1.0.0 — 2026-10-27

首个可用版本，与安卓端「感知档案」设计对齐，一次交付（无分期）。

### Host

- `PerceptionStore`：单文件 JSON（`$DSH_HOME/perception/tree.json`），原子写。
  - 建树自动种入只读 `_framework` 节点（框架全文来自 `lib/framework.txt`）。
  - `add / update / move / removeSubtree / restore / purge / search / skeleton / stats`。
  - `move` 拒绝移到自身或后代；`removeSubtree` 只做子树快照入归档。
  - 骨架按 `maxNodes` + `budgetTokens` 双上限截断，截断时追加 `… (+N more nodes not shown here …)`。
- 系统提示词：`ctx.systemPrompt.section({ name: 'perception.records', order: 55 })`，每轮刷新，含 `_framework` 指针行。
- `perception` 工具：`tree / read / add / update / delete / archive / restore`；顶层 `add` 附带框架全文。
- 8 条 exact Fetch 路由（全部以 `/api` 开头，符合 DSH 路由校验），只服务浏览器 owner Peer。

### Client

- `main` 槽位整页面板：树 / 详情 / 搜索 / 归档抽屉 / 拖拽分栏（默认 38%）。
- 左侧栏「更多」菜单新增入口行（`sidebar.panellist.actions`），**不占左侧面板图标位**。
- 正文里的 `- type:` 解析成 4 色徽章；`_framework` 显示「标准」琥珀色徽章。
- 归档确认弹窗写明「及其 N 个节点，可随时恢复」；彻底删除需输入「删除」。
- 快捷键 `Ctrl+S` / `Ctrl+F` / `Esc`；未保存显示小圆点。
- ≤767px：上下分栏 + 头部换行 + 搜索独占一行（1.0.0 内修复：窄屏标题被挤成竖排、归档按钮出血）。

### 验证

- `npm test`：14/14 通过（树操作、移动防环、归档恢复永删、骨架预算、HTTP 路由、工具动作、框架只读）。
- 笔记本 `192.0.2.12` DSH 0.2.1-rc.3 真机走查：入口 → 建节点 → 保存 → 归档 → 恢复 → 搜索 → 再归档 → 输入确认词彻底删除 → 归档归零；桌面 1440 与 390 宽度各截图一张。
- 系统提示词实测：会话 `session-1b962f54` 第一轮 system message 第 123 字符起即 `【Perception records】` 块，内容为 `#1 _framework` 等标题。
- 已知外部阻塞：验收当天上游模型配额耗尽（`insufficient_quota`）且备用模型 `model_not_found`，**未能让模型真正发起一次 `perception` 调用**；工具的注册与执行由单测覆盖，`apply()` 中 `tools.register` 位于提示词段与路由之间，后两者均已在线生效。
