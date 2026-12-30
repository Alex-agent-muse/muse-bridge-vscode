# Muse Bridge for VS Code

在 VS Code 里连远程 [Muse Bridge](https://github.com/Wode44398/muse-bridge) 服务器，和它上面的 Claude / Codex / Antigravity 对话。插件本身不跑模型，只调 bridge 的 agent API（`POST /agent/v1/<op>`，Bearer agent 密钥）。

## MVP 功能

- 侧边栏聊天：发消息、看 partial 进度与最终回复、停止、新会话；重开面板恢复上次会话历史（`sessions.read`）。
- 选区发送：选中代码 → 右键 / `Ctrl+Alt+B`（mac `Cmd+Alt+B`）→ 可选一句指令，连文件路径与行号一起发。
- 密钥配置：命令 `Muse Bridge: Set Agent Key`，密钥存 VS Code SecretStorage，不进设置、不进日志、不进 webview。
- agent 切换：设置 `museBridge.agent`（claude / codex / agy），`museBridge.project` 可选新会话项目。

## 配置

1. bridge 网页：设置 → Agent 接入 → 生成密钥（`bak_` 开头，只显示一次）。
2. VS Code 命令面板：`Muse Bridge: Set Agent Key`，填 bridge 地址（https，http 只允许 localhost）与密钥，会自动 `whoami` 验连。
3. 点活动栏 Muse Bridge 图标开聊。

## 已知限制（MVP）

- 提问/工具审批（needs_input）先去 bridge 网页答，插件里只提示。
- 回复是纯文本渲染（防 XSS），不渲染 markdown。
- 发送失败不自动重试（chat.send 非幂等，避免重复送达）；断线后对话可能还在服务器跑，回面板继续发或看历史。

## 开发

```bash
npm test        # client 单测（mock fetch，无需 VS Code）
npm run lint
# 调试：VS Code 打开本目录，F5 起 Extension Development Host
# 打包：npx @vscode/vsce package
```

MIT
