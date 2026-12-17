# dsh-wallpaper-plus

[English](README.md)

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的壁纸增强 插件。

## 安装

```bash
dsh plugin --profile web add dsh-wallpaper-plus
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

v0.1.3 只修了元数据；在 DSH 0.2.x 上壁纸仍然完全不显示，因为外壳每一层都是不透明白底，把 `z-index:-1` 的图层整个盖住了。v0.1.4 把这些表面改成透明（包括 `body > div:has([class*="frame"])` 与 `[class*="frame"] [class*="root"]`），在图上一层半透明纱保证文字可读，卡片与输入框半透明加背景模糊，并把当前主题镜像到 `<html data-dsh-wallpaper-dark>`，让纱层在白/黑之间自动切换。

## 兼容性（v0.1.5，2026-12-15）

v0.1.5 适配 DSH 0.3.0-rc.2：`engines.dsh` 改为 `>=0.3.0-rc.2 <0.4.0`，peerDependencies 升级到 0.3.0-rc.2 线（`react` ^19.3.1、`@deepseek-ai/cordis` ~4.2.0、`@deepseek-ai/dsh-client-locale` 0.3.0-rc.2）。业务行为无变化。
