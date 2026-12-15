# dsh-plugins

[参与开发](CONTRIBUTING.md) · [架构](ARCHITECTURE.md) · [安全](SECURITY.md)

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的 8 个插件，全部以 **cordis 补丁**形式安装：不改 DSH 核心源码，DSH 升级不会被覆盖，每个插件都能单独装、单独卸。

这里面多数东西很小——配色、提示音、壁纸，装上就完事。**真正有分量的是三个**：它们让 agent 记得住人、看得懂环境、动手之前先知道自己会打断谁。

---

## 三个改变 agent 工作方式的插件

| 插件 | 版本 | 一句话 |
|---|---|---|
| [dsh-depgraph](dsh-depgraph/) | 1.12.0 | **依赖沙盘**：把机器上真实的依赖关系扫出来画成 3D 星图，并给 agent 一把「改这里会影响谁」的尺子 |
| [dsh-memory](dsh-memory/) | 0.3.0 | **长期记忆**：三份记忆每轮整块注入，后台从会话日志自动整理，且**不删除** |
| [dsh-perception](dsh-perception/) | 1.4.0 | **感知档案**：一棵会自己长大的环境知识树，只注入标题骨架，细节按需读取 |

### dsh-depgraph —— 别在改东西的时候打断别人

环境里总有看不见的依赖：隧道指向端口，域名指向 vhost，agent 的配置指向某个中转。没人能把它们全装在脑子里，于是改动总会打断一些「没人记得还有关联」的东西。

常见做法是手工维护一份清单，一周内必然烂掉。这个插件的做法相反：

> **现实是唯一真相源，图谱只是可重建的缓存。**

它直接扫描机器（本机、远程、容器、nginx、证书），把结果画成 3D 星场，给 agent 一个**必须在改动前调用**的影响面工具，外加「预演：如果改这个，谁会受伤」的模拟。

技术上有意思的地方：节点 ID 只由**重启后仍然成立的事实**构成（`host:名字`、`svc:主机/单元`、`port:主机/端口`），每个节点另带一个 `stableKey`。所以每次重扫得到的图谱可以直接 diff——不会因为一次重启就报「全部删除 + 全部新增」，告警才不至于变成噪音。

前置条件（都是可选的）：

- 扫描本机依赖 **不需要额外权限**
- 扫远程主机需要 SSH 能免密登录（只扫本机也能用）
- `/var/lib/depgraph` 的 root 侧快照用于补端口 / cgroup 这类普通用户读不到的信息
- `laya` 关系分类器需要一个 Python 解释器，判断扫描没能确定的那部分关系（纯本地，不上传）

### dsh-memory —— 它记得你，而不是记得关键词

按**陪伴型助手**的需要设计，不是按搜索引擎的需要设计。三份记忆每轮都随请求整块发出——关于你的事实、工作记录、和它自己写下的笔记；钉住的条目单独抽成一段 `【Standing instructions】` 放在最前面。

后台整理**直接读磁盘上的会话日志**，把它们变成 `add` / `update` / `merge` 三种操作。**没有删除**：模型不能因为「觉得这条过时了」就丢掉你的记忆，`remove` 只在用户明确要求时才用。

前提是一句反直觉的话：**需要它去搜的记忆，就是它可能搜不到的记忆。**

### dsh-perception —— 一棵会自己长大的环境地图

把「这台机器上值得记住的一切」按一套固定语法挂成树。每轮只把**标题骨架**注入系统提示词，细节留在工具后面按需读取——所以树可以长得很大而不吃掉上下文预算。超出预算时显式追加 `… (+N more nodes not shown here …)`，从不静默截断。

`_framework` 节点建树时自动种入，存着这套树的语法说明，全体只读。`perception` 工具提供 7 个动作：`tree` / `read` / `add` / `update` / `delete` / `archive` / `restore`。

设计取自 `lin渊` 安卓端的「感知档案」功能，这里是同一套设计在 DSH 上的重写——**不是数据迁移，也没有和手机联动**。

---

## 五个界面增强

都很小，装上即生效，基本没有配置项。

| 插件 | 版本 | 作用 |
|---|---|---|
| [dsh-card-color](dsh-card-color/) | 0.1.5 | AI 回复卡片配色：柔和马卡龙预设，跟随亮/暗主题自动切换 |
| [dsh-event-sounds](dsh-event-sounds/) | 0.1.5 | 事件提示音：任务完成 / 提问 / 请求审批时播放提示音（WebAudio 合成，无音频文件） |
| [dsh-usage-monitor](dsh-usage-monitor/) | 0.1.1 | 悬浮用量面板：窗口角落常驻，显示 Go / DeepSeek / New API 用量 |
| [dsh-wallpaper-plus](dsh-wallpaper-plus/) | 0.1.5 | 全屏壁纸：支持图片或短视频作背景，导入视频自动切暗色，可切换视频声音 |
| [dsh-mobile-mode](dsh-mobile-mode/) | 0.3.0 | Web 端手机布局：单列对话、侧栏滑入抽屉、全屏设置面板（视口 < 768px 生效，桌面端零影响） |

---

## 安装

每个插件都是独立包，通用装法：

```bash
dsh plugin --profile web add <插件名>
```

例如：

```bash
dsh plugin --profile web add dsh-depgraph
dsh plugin --profile web add dsh-memory
```

装完去 DSH 的设置面板找对应开关（如 `设置 → 通用 → 回复卡片配色`）。

**每个插件的具体配置、权限要求和已知限制，看各自目录下的 README**：有中文版的看 `README.zh.md`，`dsh-mobile-mode` 和 `dsh-perception` 只有中文 `README.md`。

## 仓库结构

每个子目录都是一个独立 npm 包，包含：

| 内容 | 说明 |
|---|---|
| `package.json` | 包元信息，含 `license` 与 `files` 白名单 |
| `cordis.patch.yml` | 补丁声明，决定装进 DSH 的哪个位置 |
| `lib/` | **已构建产物，可直接用**，不需要自己编译 |
| `README.md` / `README.zh.md` | 插件自己的文档 |
| `CHANGELOG.md` | 该插件的改动记录 |
| `LICENSE` | MIT |
| `test/` | 单元测试（部分插件带），进目录跑 `npm test` |

插件之间互不依赖，可以只取其中一个用。

## 开发与贡献

- 每个插件独立开发，没有根级 workspace：`cd dsh-<名字>` 后跑它自己 `package.json` 里声明的检查命令（`npm test` 或 `npm run check`）。
- 加新插件、改现有插件、提交规范的完整说明见 **[CONTRIBUTING.md](CONTRIBUTING.md)**。
- 插件怎么被 DSH 加载、两半（host / browser）的职责边界、以及为什么升级 DSH 不会覆盖它们，见 **[ARCHITECTURE.md](ARCHITECTURE.md)**。
- 安全问题的报告方式和设计上的安全承诺，见 **[SECURITY.md](SECURITY.md)**。
- 所有测试都可离线运行：不需要真实服务器、账号或密钥。

## 版本与兼容性

各插件在 `package.json` 的 `engines.dsh` 里声明已验证的 DSH 范围：

| 插件 | DSH 范围 |
|---|---|
| `dsh-card-color` / `dsh-event-sounds` / `dsh-wallpaper-plus` | `>=0.3.0-rc.2 <0.4.0` |
| `dsh-memory` / `dsh-perception` / `dsh-depgraph` / `dsh-mobile-mode` | `>=0.3.0-rc.2 <0.4.0` |

超出声明范围的 DSH 版本可能不可用；升级 DSH 后插件没反应，先核对这一项。

## 许可

全部为 MIT，见各子目录下的 `LICENSE`。
