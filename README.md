# Muse Bridge for VS Code

在 VS Code 里连远程 [Muse Bridge](https://github.com/Wode44398/muse-bridge) 服务器，和它上面的 Claude / Codex / Antigravity 对话。插件本身不跑模型，只调 bridge 的 agent API（`POST /agent/v1/<op>`，Bearer `bak_` 密钥）。

## 功能

- 侧边栏聊天：发消息、看 partial 进度与最终回复、停止、新会话；重开面板恢复上次会话历史（`sessions.read`）。
- 选区发送：选中代码 → 右键 / `Ctrl+Alt+B`（mac `Cmd+Alt+B`）→ 可选一句指令，连文件路径与行号一起发。
- 密钥配置：命令 `Muse Bridge: Set Agent Key`，密钥存 VS Code SecretStorage，不进设置、不进日志、不进 webview。
- agent 切换：设置 `museBridge.agent`（claude / codex / agy），`museBridge.project` 可选新会话项目。

## 前提

1. 一台已部署、能访问的 Muse Bridge 服务器（自己的域名或 localhost），且上面已启用你要用的 agent（Claude / Codex / Antigravity）。
2. VS Code 1.85 或更高版本（Cursor 基于 VS Code，一般也能装同一个 `.vsix`）。
3. 一个 bridge 的 agent 密钥（`bak_` 开头），生成方法见下面「配置」第 1 步。

## 安装

### 方式一：下载 `.vsix` 安装（推荐）

1. 打开本仓库的 [Releases](https://github.com/Alex-agent-muse/muse-bridge-vscode/releases)，下载最新版的 `muse-bridge-vscode-<版本>.vsix`。
2. 打开 VS Code，点左侧活动栏的「扩展」图标（或按 `Ctrl+Shift+X`，mac `Cmd+Shift+X`）。
3. 点扩展面板右上角的 `···`（更多操作）→「从 VSIX 安装… / Install from VSIX…」。
4. 选中刚下载的 `.vsix` 文件，等待安装完成；如提示重载窗口，点「重新加载」。
5. 安装成功后，左侧活动栏会出现 Muse Bridge 图标。

也可以用命令行安装：

```bash
code --install-extension muse-bridge-vscode-0.1.0.vsix
# Cursor：
cursor --install-extension muse-bridge-vscode-0.1.0.vsix
```

### 方式二：从源码调试运行

```bash
git clone https://github.com/Alex-agent-muse/muse-bridge-vscode.git
cd muse-bridge-vscode
npm test        # client 单测（mock fetch，无需 VS Code）
npm run lint
```

用 VS Code 打开该目录，按 `F5` 启动 Extension Development Host，在新窗口里试用。自己打包：`npx @vscode/vsce package`。

## 配置（首次使用）

1. **生成 agent 密钥**：浏览器打开你的 bridge 网页 → 设置 → Agent 接入 → 生成密钥（`bak_` 开头，只显示一次，复制保存好；丢了就重新生成）。
2. **填入插件**：VS Code 按 `Ctrl+Shift+P`（mac `Cmd+Shift+P`）打开命令面板，运行 `Muse Bridge: Set Agent Key`：
   - 第一次会先问 bridge 地址，填完整 origin，例如 `https://bridge.example.com`（必须 https；http 只允许 localhost；不要带路径）。
   - 再粘贴 `bak_` 密钥（输入框是密码框，不回显）。
   - 插件会自动调 `whoami` 验连，成功会弹窗显示可用 agent。
3. **开始聊天**：点左侧活动栏 Muse Bridge 图标，打开侧边栏面板，输入消息，`Enter` 发送、`Shift+Enter` 换行。

> 安全说明：密钥和它对应的 bridge 地址一起存在 VS Code SecretStorage 里；之后如果 bridge 地址被改（包括工作区 `.vscode/settings.json` 试图覆盖），插件会拒绝发送并提示重新运行 Set Agent Key，防止密钥和代码被发到别的服务器。`museBridge.origin` 设了 `scope: application`，工作区设置改不了它。

## 日常使用

- **发消息**：侧边栏输入框打字，`Enter` 发送。回复生成中会显示 partial 进度；上一轮没结束时再发会提示等待。
- **停止**：面板里的停止按钮，或命令面板 `Muse Bridge: Stop Current Turn`。
- **新会话**：面板里的新会话按钮，或命令 `Muse Bridge: New Session`。不点新会话则沿用上次会话（重开面板会自动恢复历史）。
- **选区发送**：在编辑器里选中一段代码 → 右键菜单「Muse Bridge: Send Selection to Chat」，或按 `Ctrl+Alt+B`（mac `Cmd+Alt+B`）→ 在弹出的输入框里写一句指令（可留空，如「解释这段代码」「找 bug」）→ 回车。文件相对路径、行号范围和选中代码会一起发给 agent。
- **切换 agent**：设置里改 `museBridge.agent` 为 `claude` / `codex` / `agy`（`Ctrl+,` 打开设置，搜 `museBridge`）。注意：切换后建议点一次新会话，避免拿旧会话 id 去读另一个 agent 的历史。
- **指定项目**（可选）：设置 `museBridge.project` 为 bridge 上的项目 id，新会话会建在该项目下；留空用服务器默认。
- **测试连接**：命令 `Muse Bridge: Test Connection`，显示连接的 bridge 地址与版本。
- **清除密钥**：命令 `Muse Bridge: Clear Agent Key`（换服务器、换密钥前先清，或直接重新运行 Set Agent Key 覆盖）。

## 更新与卸载

- 更新：到 Releases 下载新版 `.vsix`，按上面方式一再装一次即可覆盖旧版；配置和密钥保留。
- 卸载：扩展面板里找到 Muse Bridge → 齿轮图标 →「卸载」。卸载后如需彻底清掉密钥，先运行 `Muse Bridge: Clear Agent Key` 再卸载。

## 常见问题

- **提示「还没设置 agent 密钥」**：运行 `Muse Bridge: Set Agent Key`。
- **提示「bridge 地址变了…拒绝发送」**：当前设置的 origin 和存密钥时的不一致。确认地址无误后重新运行 Set Agent Key；如果不是你改的，检查设置里 `museBridge.origin`。
- **连接失败 / 地址不合法**：确认 bridge 网页在浏览器里能打开；地址要带 `https://`、不带路径（如不要写 `https://bridge.example.com/agent`）；http 只允许 localhost。
- **agent 提问或要工具审批（needs_input）**：MVP 插件里只提示，去 bridge 网页答完，再回插件继续发消息。
- **发送超时/断线**：`chat.send` 不自动重试（非幂等，避免重复送达）；对话可能还在服务器上跑，去 bridge 网页确认是否已送达，再决定是否重发。
- **回复没有 markdown 排版**：MVP 是纯文本渲染（防 XSS），属预期。

## 已知限制（MVP）

- 提问/工具审批（needs_input）先去 bridge 网页答，插件里只提示。
- 回复是纯文本渲染（防 XSS），不渲染 markdown。
- 发送失败不自动重试（chat.send 非幂等，避免重复送达）；断线后对话可能还在服务器跑，回面板继续发或看历史。
- 未在 VS Code GUI 里做过完整 F5 实测（开发环境无 GUI）；逻辑层有单测覆盖，欢迎反馈问题。

## 开发

```bash
npm test        # client 单测（mock fetch，无需 VS Code）
npm run lint
# 调试：VS Code 打开本目录，F5 起 Extension Development Host
# 打包：npx @vscode/vsce package
```

MIT
