# dsh-usage-monitor

[English](README.md)

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的悬浮**用量面板**：应用角落里的可折叠面板，显示 Go / DeepSeek / New API 用量。

## 功能

- 可折叠的悬浮面板（右上角开关按钮）
- 显示内嵌的用量仪表盘 iframe
- 可用条件：需要 **DeepSeek Harness 桌面壳**（Electron）提供仪表盘 URL；在普通浏览器里会显示「仅桌面版」提示

## 安装

```bash
dsh plugin --profile web add dsh-usage-monitor
```

## 截图

## 开发

```bash
npm run check
npm publish --registry https://registry.npmjs.org
```

## 许可证

MIT

## 发布

```bash
npm version patch
npm publish --registry=https://registry.npmjs.org/
```
