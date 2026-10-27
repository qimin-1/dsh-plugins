# dsh-mobile-mode

给 **DeepSeek Harness (DSH) Web 端**加手机布局的插件。以前是靠改核心源码（`ui-layout` / `ui-settings-general` 的四个文件）实现，每次 DSH 升级都会被覆盖；这个插件把同样的效果做成**独立插件**，升级 DSH 不用再补源码。

## 效果（只在视口 < 768px 生效）

- 三栏壳子变成**单列**，对话区占满手机宽度（不再被 56px 侧栏竖条挤着）
- 侧栏变成**从左边滑入的抽屉**：左边缘一个半圆把手点开，280px 宽，带遮罩；点遮罩或选完会话自动收起
- 设置面板变成**全屏 + 顶部横向可滑动标签条**（不再是 800px 宽的桌面弹窗挤在手机里）
- 核心自带的"折叠侧栏竖条"在单列布局下会被拉成一条全宽横条，插件在手机端把它隐藏，只保留半圆把手
- 桌面端（≥ 768px）**完全不受影响**

## 原理（为什么升级不会丢）

不碰任何核心源码，全部通过公开扩展点实现：

1. `package.json` 里声明 `dsh.client`（`platform: web`），DSH Web 宿主会把 `lib/client.js` 作为客户端模块加载（官方 [Client 模块](https://github.com/deepseek-ai/deepseek-harness) 机制，`/plugins/??<pkg>/client.js` 路由）。
2. 客户端模块 `apply(ctx)` 用 `ctx.slots.inject("shell.overlay")` + `ctx.slots.register(...)` 往 **`shell.overlay`** 这个 root 作用域槽位注册一个组件——官方文档说明该槽位默认没人占用，正好留给这类外壳扩展。
3. 组件做三件事：
   - 注入一段 `<style>`：全部规则包在 `@media (max-width: 767px)` 里，通过 `[data-dsh-mobile]`（插件给外壳 frame 打的标记）和 `html[data-dsh-mobile-drawer="open"]` 控制单列 / 抽屉 / 遮罩；
   - 渲染左边缘半圆把手 + 遮罩；
   - 点把手时**程序化点击核心侧栏自己的「打开侧边栏」按钮**，让抽屉里渲染的是真正的侧栏（会话列表、工作区、全局面板都在），布局状态仍由 `ui-layout` 的 store 管理，插件不复制状态。
4. 设置面板用核心自带的稳定锚点 `[data-shortcut-modal="settings"]` 做全屏化，不依赖哈希类名。

依赖的 DOM 锚点都是核心现有语义：
`[data-shell-overlay]`、`[class*="sidebarCol"]`、`[data-side]`、`[data-shortcut-modal="settings"]`、侧栏按钮的 `aria-label`（打开/收起侧边栏）。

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

> 当前部署（笔记本）就是按上面登记的，`node_modules/dsh-mobile-mode` 是指向插件目录的软链，与 `dsh-companion` 同一形态。

## 验证

1. 手机/浏览器开发者工具切到 390×844：
   - 对话区满宽、左侧出现半圆把手；
   - 点把手 → 侧栏抽屉滑出 + 遮罩；点遮罩收起；
   - 打开设置 → 面板占满屏幕、标签在顶部横排。
2. 切回 1440×900：侧栏 280px 正常、无把手、无回归。
3. 手机上如果还是旧界面：DSH 的 Service Worker 会缓存旧 CSS，**彻底关掉 PWA 再开**（或清站点数据）。

## 与源码补丁的关系

- 本插件**已替代** `patch-9/10/11/12`（那套是直接改 `ui-layout` 与 `ui-settings-general` 源码）。
  2026-10-26 起笔记本上的四处源码改动已回退、重新构建，手机布局全部由本插件提供；两者不要再同时启用（会叠出两个把手和两份 CSS）。
- 若某次 DSH 升级改动了上面列出的 DOM 锚点（概率低），插件会自动"静默降级"——不会报错，只是手机布局失效。此时可以：
  - 调整 `lib/client.js` 里的选择器（全部集中在一处 CSS 字符串 + `coreToggle()`），或
  - 临时回到源码补丁（`your-own-patch-script.py`，需按当时的源码重锚定）。

## 升级 DSH 之后要不要做什么

不用。插件在 profile 里，不在源码树里，`pnpm build` / 升级源码都不会碰它。
只有两种情况需要动：① profile 的 `node_modules` 被重装（重跑上面第 3、4 步即可）；② 上面的 DOM 锚点变了。

**实测记录**：DSH `0.2.1-rc.2` 与 `0.2.1-rc.3` 两次都直接可用。rc.3 改动了 167 个 client/ui 文件，
但这个插件依赖的锚点（`[data-shell-overlay]`、`sidebarCol`、`data-shortcut-modal="settings"`、
侧栏按钮的 aria-label）全部保留；唯一变化是核心不再渲染"折叠竖条"这个 frame 直属按钮，
插件里那条隐藏规则因此自然失效（无害）。

## 许可

内部使用；按需可开源（无第三方依赖，纯 React + CSS）。