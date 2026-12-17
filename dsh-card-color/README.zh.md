# dsh-card-color

[English](README.md)

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的回复卡片颜色 插件。

## 安装

```bash
dsh plugin --profile web add dsh-card-color
```
## 开发

```bash
npm run check
npm publish --registry https://registry.npmjs.org
```
## 许可证

MIT

## 兼容性（v0.1.3，2026-10-26）

本插件最初为 DSH **0.1.x** 编写。在 DSH **0.2.1-rc.3** 上有两处不适配，v0.1.3 已修掉（只改元数据，业务代码未动；真正让功能生效的是 v0.1.4，见文末兼容性）：

1. `dsh.client.inject` 里的 `@deepseek-ai/dsh-client-runtime` 在 0.2.x 已不存在 —— 它在客户端模块图里是**悬空边**。已换成本机实有的 `@deepseek-ai/dsh-client-locale` / `-ui-settings` / `-ui-settings-general`（壁纸另加 `-ui-theme`）。
2. `peerDependencies` 里同一个包要求 `^0.1.0-rc.6`，会触发 0.2.x 的**版本闸门**，整个包被 `dsh: skipping profile bundle` 跳过（现象：装了、链接也在，但界面里没有）。已改为 `^0.2.1-rc.3` 并标记 optional。

另外 `cordis.patch.yml` 原来带 UTF-8 BOM + CRLF，YAML 解析时 `- insert:` 前被塞了 BOM，条目落不下去，已统一为 UTF-8 无 BOM + LF。

依赖的槽位与服务在 0.2.1-rc.3 仍然存在：`settings.general.item`、`slots`、`locale`、`theme`（壁纸）。已在 0.2.1-rc.3 实测生效。

## 兼容性（v0.1.4，2026-10-26）

v0.1.3 只修了元数据；在 DSH 0.2.x 上颜色仍然不生效，因为核心已经不读 `--dsh-card-*` 变量，AI 回复也不再是卡片容器。v0.1.4 自己把卡片样式注入到 `[data-chat-flow-kind="assistant-step"]`，并且改用主题服务（`getTheme().active.colorScheme`）判断深浅，不再探测 `body` 的背景色——壁纸会把 body 变透明，那套判断会误报。

## 兼容性（v0.1.5，2026-12-15）

v0.1.5 适配 DSH 0.3.0-rc.2：`engines.dsh` 改为 `>=0.3.0-rc.2 <0.4.0`，peerDependencies 升级到 0.3.0-rc.2 线（`react` ^19.3.1、`@deepseek-ai/cordis` ~4.2.0、`@deepseek-ai/dsh-client-locale` 0.3.0-rc.2）。业务行为无变化。
