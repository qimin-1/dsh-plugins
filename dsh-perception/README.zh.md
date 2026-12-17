# dsh-perception · 感知档案树

[English](README.md)

给 DeepSeek Harness（DSH）加一棵**会自己长大的环境地图**：把「这台机器上值得记住的一切」按一套固定语法挂成树，只把**标题骨架**放进系统提示词（每轮刷新），细节留在工具后面按需读取。

设计取自 `lin渊` 安卓端的「感知档案」功能（`PerceptionStore`），这里是同一套设计在 DSH 上的重写：**不是数据迁移，也没有和手机联动**，只是把这套「4 种形态 / 4 层语法 / 一个节点格式 / 三个归档问题」的设计搬过来。

## 它做了什么

| 部分 | 行为 |
|---|---|
| `_framework` 节点 | 建树时自动种入，存《感知档案通用框架 v3.0（环境中性）》全文，**全体只读**（不可改名 / 删除 / 挂子节点）；旧版树在首次加载时**一次性换代**，每代原文留在数据目录 `framework.v<主版本>.bak.txt` |
| 系统提示词 | 每轮注入标题骨架 `#1 _framework` `#2 hosts` …，超出预算时**显式**追加 `… (+N more nodes not shown here …)`，从不静默截断 |
| `perception` 工具 | 7 个动作：`tree` / `read` / `add` / `update` / `delete` / `archive` / `restore` |
| 前端页面 | 左栏「更多」→「感知档案」，主区域整页：**图谱**（默认）/ **列表** 两种视图 + 详情 + 搜索 + 归档抽屉 |
| 删除语义 | `delete` 只把子树**快照进归档**，可 `restore`；永久销毁必须走 UI 的「彻底删除」并输入确认词 |

## 安装

```bash
# 从本地目录装（会自动写进 profile 的 dsh.profile.bundles 并 link）
pnpm dsh plugin --profile web add /path/to/dsh-perception

systemctl restart dsh-web     # 或你的 web 进程
```

验证：

```bash
pnpm dsh plugin --profile web list | tail -3
pnpm dsh --profile web --dump-config | sed -n '/== dsh-perception/,+8p'
```

## 入口与界面

左侧栏「更多（⋯）」菜单里多一行 **感知档案 · 知识树** —— 这是唯一入口，不会占用左侧面板图标位。

打开后是整页（`main` 槽位，panel id `dsh-perception`）。顶部有 **图谱 / 列表** 切换，两种视图共用同一份数据和同一套操作：

**图谱（默认）** —— 把整棵树画成横向布局图，一眼看见父子关系和层级：

- 布局：深度决定列（父在左、子在右），叶子自上而下顺排，父节点垂直居中于自己的子节点之上；连线是三次贝塞尔曲线
- 选中节点时，从根到它的**祖先链整条高亮**（蓝色加粗），其余连线保持灰色
- 右侧浮动详情卡（窄屏改为底部抽屉），画布会自动留出卡片占的位置，不会把节点压在卡下面
- 滚轮缩放、拖拽平移、`+ / − / 适应` 三个按钮；窗口尺寸或卡片开合变化会自动重新适配一次，之后不再干扰你手动平移的位置
- 节点上是「类型色条 + 标题 + 子节点数徽章」，**点子节点数徽章**就地展开 / 折叠该子树，橙色的数字表示下面还有被折叠的节点
- `_framework` 节点用琥珀色 + 锁形图标标出，不参与改名 / 删除

**列表** —— 传统缩进树，适合快速扫标题、双击改名：

- 左：树（缩进、折叠、子节点计数、双击改名）
- 右：详情（标题 + 类型徽章 + 正文编辑器 + 保存 / 新建子节点 / 移动到… / 归档）
- 顶：搜索（标题 + 正文，220ms 防抖）、新建、归档抽屉
- 底：节点数、归档数、骨架占用 / 上限
- 快捷键：`Ctrl+S` 保存、`Ctrl+F` 搜索、`Esc` 关闭弹层
- ≤767px 自动上下分栏（树在上 46%，详情在下），头部分两行

窄屏（<720px）下图谱默认只展开两层（根 + 第一层子节点），更深的子树折叠起来，点徽章逐级展开 —— 否则整棵树会被压到看不清字。

类型徽章不额外存字段，直接从正文的 `- type: object|state|event|task` 解析（沿用手机端约定）。

## 工具

```
perception({ action: 'tree' })
perception({ action: 'read', id: 2 })
perception({ action: 'add', parent: 2, title: 'WX', content: '- type: object\n- summary: ...' })
perception({ action: 'update', id: 5, title: '...', content: '...' })
perception({ action: 'delete', id: 5 })            # → 进归档
perception({ action: 'archive', limit: 20 })
perception({ action: 'restore', archive_id: 1 })
```

对顶层节点执行 `add` 时会附上 `filing_standard`（框架全文）与 `filing_standard_note`，保证第一次建树就有标准可依。

## 数据与配置

默认落 `$DSH_HOME/perception/tree.json`（原子写：先写 `.tmp` 再 `rename`）。

```yaml
# cordis.patch.yml
- insert:
    - id: perception
      name: dsh-perception
      config:
        dataDir: ''              # 留空 = $DSH_HOME/perception
        skeletonMaxNodes: 5000
        skeletonBudgetTokens: 20000
        promptOrder: 55
        treeMaxNodes: 5000
```

骨架预算按「ASCII/4 + 全角×1.5」估算 token；`skeletonMaxNodes` 与 `skeletonBudgetTokens` 任一先到就截断，并在骨架末尾写明隐藏了多少。

## 测试

```bash
npm test        # node --test，25 个用例，不依赖 DSH 运行时
```

覆盖：框架节点只读、增删改查、移动防环、子树归档 / 恢复 / 永删、骨架预算与显式截断、8 条 HTTP 路由、工具 7 动作。

## 目录

```
lib/index.js      host 入口（prompt section + tool + fetch 路由）
lib/store.js      JSON 存储：树 / 归档 / 骨架 / 搜索
lib/prompt.js     系统提示词骨架块
lib/tools.js      perception 工具
lib/http.js       /api/perception/* 8 条 exact Fetch 路由
lib/client.js     浏览器端：main 面板 + 「更多」菜单行
lib/framework.txt 《感知档案通用框架 v3.0（环境中性）》原文
```

## 与手机端的三处偏离

1. **存储**：手机端是 SQLite（`PerceptionStore` + Room），这里换成单文件 JSON —— 外部插件不需要解析 DSH 的 storageDomain / zod 依赖，铺开成本最低；节点量级（数千）足够。
2. **永久删除**：手机端只有「归档 / 恢复」，这里按需求补了 `purge`，仅在 UI 出现，且必须输入「删除」二字。
3. **建档标准中性化（v3.0）**：语法不变（4 形态 / 4 层 / 统一格式 / 三问 / 扩展规则）。v1 是手机插图、v2 曾换成服务器插图，v3 回到框架自己的承诺——**一份标准服务所有环境**：L1 提示是超集且明说「脚手架、不是闭集」（`hosts / services / projects / apps.<app> / persons / events / tasks / files / inbox`），示例跨环境各取一个模具，`source` 为中性超集（`manual|agent|ssh|scan|log|screenshot`，用符合所在环境的那个）；**节点里永不写凭据值**；**附录示例是插图不是观察，永不因示例而建节点**。旧版树（v1 手机 / v2 服务器 / 更早的 system/device 布局）都仍有效、不强制搬移；每代标准原文按主版本留备份。

## 兼容性

v1.4.0 适配 DSH 0.3.0-rc.2（`engines.dsh >=0.3.0-rc.2 <0.4.0`）；业务行为不变。
