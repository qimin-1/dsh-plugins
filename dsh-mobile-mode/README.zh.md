# dsh-mobile-mode

[English](README.md)

给 **DeepSeek Harness (DSH) Web 端**补手机布局的插件。以前是靠改核心源码（`ui-layout` / `ui-settings-general` 的四个文件）实现，每次 DSH 升级都会被覆盖；这个插件把同样的效果做成**独立插件**，升级 DSH 不用再补源码。

## 效果（只在视口 < 768px 生效）

- **单列外壳与侧栏抽屉**：DSH 0.2.3 起由核心自带（`data-sidebar-drawer`、遮罩 z-index 70、`selectPanel` 自动收起），本插件**不再重复实现**，也不再覆盖 `sidebarCol` —— 早期版本正因为覆盖了它，导致核心的折叠按钮被遮住、"点了没反应、只有屏幕变暗"。
- 设置面板变成**全屏 + 顶部横向可滑动标签条**（不再是 800px 宽的桌面弹窗挤在手机里）。
- 手机触摸层：所有按钮/页签/菜单项最小 36px 热区（页签 40px），密集面板里 9–10.5px 的微量文字提到 11.5px。**只在 `pointer: coarse` 且 < 768px 时生效**。
- 桌面端（≥ 768px）**完全不受影响**。

## 原理（为什么升级不会丢）

不碰任何核心源码，全部通过公开扩展点实现：

1. `package.json` 里声明 `dsh.client`（`platform: web`），DSH Web 宿主会把 `lib/client.js` 作为客户端模块加载（官方 [Client 模块](https://github.com/deepseek-ai/deepseek-harness) 机制，`/plugins/??<pkg>/client.js` 路由）。
2. 客户端模块 `apply(ctx)` 用 `ctx.slots.inject("shell.overlay")` + `ctx.slots.register(...)` 往 **`shell.overlay`** 这个 root 作用域槽位注册一个组件。
3. 该组件**只注入一段 `<style>`**，不渲染任何 UI、不接管抽屉状态：

   ```js
   ctx.slots.inject("shell.overlay", () => ctx.slots.register(
     { name: "shell.overlay", id: "mobile-mode", order: 100 },
     MobileShell   // 只返回 <style data-dsh-mobile-mode>
   ))
   ```

4. 设置面板用核心自带的稳定锚点 `[data-shortcut-modal="settings"]` 做全屏化，不依赖哈希类名。
5. 手机触摸层用通用选择器（`button` / `[role=tab]` / `[role=menuitem]` / `a[href]`）提升热区，因此对**所有插件**生效，包括第三方插件市场。

依赖的 DOM 锚点只有两个核心语义：
`[data-shortcut-modal="settings"]`、`[data-shell-overlay]`。

## 安装

```bash
# 1. 把本目录放到 DSH 机器上，例如 /path/to/mobile-mode-plugin
# 2. 在 Web profile 里把它登记为依赖（link: 本地目录）并加入 bundles
#    ~/.dsh/profiles/web/package.json：
#      "dependencies":   { "dsh-mobile-mode": "link:/path/to/mobile-mode-plugin" }
#      "dsh.profile.bundles": [ ..., "dsh-mobile-mode" ]
# 3. 安装依赖
cd ~/.dsh/profiles/web && pnpm install --no-frozen-lockfile
#    （profile 的 lockfile 里还没有这个 link 依赖，不带该参数会被 frozen-lockfile 拦下；
#      无 TTY 的环境还要加 --config.confirmModulesPurge=false，或者在 CI=true 下运行）
# 4. 重启
systemctl restart dsh-web
```

也可以走官方 CLI：`dsh plugin --profile web add dsh-mobile-mode`（发布到 npm 后）。

## 验证

1. 手机/浏览器开发者工具切到 390×844：
   - 对话区满宽，左上角有核心自己的折叠按钮；
   - 点它 → 侧栏抽屉滑出 + 遮罩；点遮罩收起；
   - 打开设置 → 面板占满屏幕、标签在顶部横排。
2. 切回 1440×900：侧栏 280px 正常、无回归。

## 与源码补丁的关系

- 本插件**已替代** `patch-9/10/11/12`（那套是直接改 `ui-layout` 与 `ui-settings-general` 源码）。
  2026-10-26 起核心源码上的四处改动已回退、重新构建；两者不要再同时启用（会叠出两份 CSS）。
- 若某次 DSH 升级改动了 `[data-shortcut-modal="settings"]`（概率低），插件会自动"静默降级"——不会报错，只是设置面板不再全屏。

## 升级 DSH 之后要不要做什么

不用。插件在 profile 里，不在源码树里，`pnpm build` / 升级源码都不会碰它。
只有两种情况需要动：① profile 的 `node_modules` 被重装（重跑安装步骤）；② 设置面板的锚点变了。

**实测记录**：DSH `0.2.1-rc.2`、`0.2.1-rc.3`、`0.2.3-alpha.2` 三次都直接可用。

## 版本历史

### 0.3.0 — 2026-12-15

适配 DSH 0.3.0-rc.2：`engines.dsh` 改为 `>=0.3.0-rc.2 <0.4.0`（`dsh.engines` 同步）；业务行为不变。

### 0.2.1 — 手机触摸层
只加了 `@media (max-width:767px) and (pointer:coarse)` 一节：按钮/页签/菜单项 36px（页签 40px）最小热区、链接徽标 24px、密集面板 9–10.5px 文字提到 11.5px。
真实 390×844 冷启动实测：Superagent 小热区 19 → 0；插件市场 199 → 9（剩下 9 个是 12px 的仓库徽标链接）；Bot 小字 35 处 → 1 处。

### 0.2.0 — 把抽屉还给核心
DSH 0.2.3 起核心自己就有手机抽屉（视口 < 768 时 `data-sidebar-drawer`，侧栏 absolute z71，遮罩 z70，`selectPanel` 自动收起）。
0.1.x 仍保留自建的抽屉，并把 `sidebarCol` 覆盖成 `display:none` 只认插件自己的属性——**这就是"官方折叠按钮点了没反应、只有屏幕变暗"的根因**：
核心状态已经变成"展开"，而插件的 `display:none` 让侧栏宽度为 0。
0.2.0 删掉了自建抽屉、半圆把手、`coreToggle`、重复遮罩与层级覆盖，只保留设置面板全屏。

### 0.1.1 — 修复手机“更多 → 插件”只变暗
把侧栏层级抬到核心遮罩之上，删除重复 scrim，并在选择菜单项/插件后关闭抽屉。
（0.2.0 之后这一节整体被核心接管，仅作历史记录。）

```bash
npm test
```

## 许可

[MIT](LICENSE)
