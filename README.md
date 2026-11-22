# dsh-plugins

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的一组独立插件，都以 **cordis 补丁**形式安装，不改 DSH 核心源码，DSH 升级不会被覆盖。

## 插件列表

| 插件 | 版本 | 作用 |
|---|---|---|
| [dsh-card-color](dsh-card-color/) | 0.1.4 | AI 回复卡片配色：柔和马卡龙预设，跟随亮/暗主题自动切换 |
| [dsh-event-sounds](dsh-event-sounds/) | 0.1.4 | 事件提示音：任务完成 / 提问 / 请求审批时播放提示音（WebAudio 合成，无音频文件） |
| [dsh-usage-monitor](dsh-usage-monitor/) | 0.1.1 | 悬浮用量面板：窗口角落常驻，显示 Go / DeepSeek / New API 用量 |
| [dsh-wallpaper-plus](dsh-wallpaper-plus/) | 0.1.4 | 全屏壁纸：支持图片或短视频作背景，导入视频自动切暗色，可切换视频声音 |
| [dsh-mobile-mode](dsh-mobile-mode/) | 0.1.0 | Web 端手机布局：单列对话、侧栏滑入抽屉、全屏设置面板（视口 < 768px 生效，桌面端零影响） |
| [dsh-depgraph](dsh-depgraph/) | 1.9.0 | 依赖沙盘：扫描本机与远程的依赖图（含容器、nginx、证书），3D 星场视图，改动前先算影响面 |
| [dsh-memory](dsh-memory/) | 0.1.6 | 长期记忆：三个存储（关于你 / 做过的事 / 它自己），每轮全量注入，后台从会话日志整理 |
| [dsh-perception](dsh-perception/) | 1.1.0 | 感知档案：分层环境知识树，配套完整 Web 编辑器 |

## 安装

每个插件都是独立包，进到对应目录看 README，通用装法是：

```bash
dsh plugin --profile web add <插件名>
```

例如：

```bash
dsh plugin --profile web add dsh-card-color
```

装完去 DSH 的设置面板找到对应开关（如 `设置 → 通用 → 回复卡片配色`）。

## 仓库结构

每个子目录都是一个独立 npm 包，自带 `package.json`、`cordis.patch.yml`、`lib/`（已构建产物，可直接用）、`README.md` / `README.zh.md`、`LICENSE` 和 `screenshots/`。

插件之间互不依赖，可以只取其中一个用。

## 许可

全部为 MIT，见各子目录下的 `LICENSE`。
