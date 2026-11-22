# Changelog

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
- 笔记本 DSH 0.2.1-rc.3 真机走查：1440×900 桌面（14 节点全展开、点 `wallet` 后 `apps → wechat → wallet` 链高亮、详情卡在右且不压节点）与 390×844 手机（头部不再挤成竖排、搜索独占一行、默认两层、点徽章展开 `wechat` 后自动重排为三列、点 `张三` 弹底部抽屉且画布自动上移）。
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
- 笔记本 `192.168.0.105` DSH 0.2.1-rc.3 真机走查：入口 → 建节点 → 保存 → 归档 → 恢复 → 搜索 → 再归档 → 输入确认词彻底删除 → 归档归零；桌面 1440 与 390 宽度各截图一张。
- 系统提示词实测：会话 `session-1b962f54` 第一轮 system message 第 123 字符起即 `【Perception records】` 块，内容为 `#1 _framework` 等标题。
- 已知外部阻塞：验收当天上游模型配额耗尽（`insufficient_quota`）且备用模型 `model_not_found`，**未能让模型真正发起一次 `perception` 调用**；工具的注册与执行由单测覆盖，`apply()` 中 `tools.register` 位于提示词段与路由之间，后两者均已在线生效。
