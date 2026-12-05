# GenUI 浏览器切片验收

日期：2026-12-05　UI：`feat/genui-mvp@d5c0b89`

## 启动

```bash
cd /Users/liuzhiwei/Desktop/workspace/git-code/zeus-ui
pnpm --filter @zeus-web/example-ai-showcase dev
# 浏览器打开 http://127.0.0.1:5190/#/genui
```

页面标题为“服务器资源”，并明确标注“示例数据”“A2UI 1.0 子集”。

## 合成回放

- 初始卡片显示 50%；点击“发送下一条样例消息”后，同一卡片显示 63%。
- 在备注框输入中文“值班中”，指标更新后备注、焦点、选区与输入 DOM 保持不变。
- 点击“刷新”一次，页面动作计数只增加 1。
- 目录卡片显示十二种组件；重排 preserves 原节点；“未知组件降级”只替换目标
  节点为占位；注入非法环时保留旧视图。
- 截图：`docs/acceptance/assets/genui-browser-2026-12-05.png`。

## 自动化

```bash
pnpm --filter @zeus-web/genui test
pnpm exec vitest --project ai-browser-e2e --run e2e/ai-browser/genui-resource.spec.ts
```

结果：包测试 `17/17`；Chromium、Firefox、WebKit 各 5 项，共 `15/15`。
浏览器验收覆盖的输入是合成 fixture，不代表真实 SSH 读数。

## 边界

- 本记录不证明 Electron/Tauri WebView；真实桌面证据见 Terminal 仓库
  `docs/acceptance/genui-schema-remediation-2026-12-05.md`。
- Windows/Linux 浏览器引擎已由 Playwright 覆盖，Windows WebView2、Linux
  WebKitGTK 未在本轮验证。
