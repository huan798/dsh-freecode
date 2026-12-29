# dsh-freecode

一个 DeepSeek​ Harness (DSH) 插件：自动发现已登录的 **freecode Desktop** 客户端，读取账号与免费模型，把它们注册为 DSH 模型提供商 `freecode`，并通过本机网关把推理请求转发给 Desktop 的本地推理服务。

> **实测结论（2026-12-29）**：freecode 的直连推理接口 `/api/workspace/inference/v1/messages` 现在会拒绝所有非桌面客户端，返回 `403 desktop_client_required`（"Open the latest Freecode Desktop app and sign in to continue."）——即使用设备码或浏览器 PKCE 换到合法 DPoP token、带上机器指纹与引擎风格请求头也一样。**推理必须经过官方 Freecode Desktop。** 免费账号/模型列表接口仍可无头访问。

## 工作方式

```
DSH Client 插件 (client.js)                DSH Host 插件 (index.js)
┌──────────────────────────┐   fetch     ┌─────────────────────────────────────────────┐
│ 设置 → Freecode 卡片      │────────────▶│ /freecode/ui/status, sync, desktop/launch    │
│ [启动 Freecode Desktop]   │◀────────────│ 读取 Desktop 的 opencode.json:               │
└──────────────────────────┘             │   relayOrigin / relayKey / account / models  │
                                          │                                             │
Freecode Desktop（已登录）                 │ 本地网关 127.0.0.1:17890                     │
  engine 配置:                             │   POST /v1/messages                         │
  ~/.freecode/native/desktop/config/      │     + x-freecode-conversation / engine-     │
  opencode/opencode.json                  │       session / engine-prompt / account-    │
  relayOrigin http://127.0.0.1:<port>     │       turn / ember-turn-id, opencode UA     │
  relayKey   <随机密钥>                    │   → 转发 Desktop relayOrigin/v1/messages     │
                                          │                                             │
                                          │ ctx.piAiProviders.register('freecode', …)   │
                                          └─────────────────────────────────────────────┘
```

1. **发现 Desktop**：Host 插件读取正在运行的 Freecode Desktop 写出的 `opencode.json`，从中取 `relayOrigin`、`relayKey`、`account` 和 `models`（`free`、`muse-ember`，带上下文/输出/输入模态信息），并向 relay 发一个带 key 的轻量探测确认存活。
2. **注册模型**：调用 `ctx.piAiProviders.register('freecode', { api: 'anthropic-messages', baseURL: 'http://127.0.0.1:17890', apiKeyEnv: 'FREECODE_LOCAL_KEY', models })`。模型立刻出现在 DSH 模型选择器的 `Freecode` 提供商下；插件每 4 秒轮询 Desktop 状态，Desktop 登录/模型变化/退出时自动 `replace()` 或撤回。
3. **转发推理**：DSH 的 pi-ai 适配器把 Anthropic Messages 请求发到本机网关；网关校验本地 key 后，给请求加上 Desktop 引擎同款请求头（`ses_freecode_chat_<32hex>` 会话、`x-freecode-conversation-created-at`、`<ms>:msg_<uuid>` 的 `x-freecode-engine-prompt`、`x-freecode-account-turn`、muse-ember 的 `x-freecode-ember-turn-id`、`user-agent: opencode/...`），转发到 `relayOrigin/v1/messages`，SSE 原样流回。
4. **启动 Desktop**：没检测到 Desktop 时，卡片上点 **启动 Freecode Desktop** 会启动本机 `freecode.exe`（清理 `ELECTRON_RUN_AS_NODE` 等继承环境变量）；用户在 Desktop 窗口点 Sign in 完成浏览器登录后，插件自动连接并添加模型。

免费无头登录（设备码 / PKCE + DPoP）仍保留在 `lib/` 与 `scripts/poc.mjs` 中，用于读取账号、`/funded-models`、调试协议；但用它调用推理接口目前会被服务端以 `desktop_client_required` 拒绝，因此不作为主路径。

## 安装到 DSH

运行环境：DSH `0.4.0-rc.1`（Desktop profile）。

1. 安装并登录官方 **Freecode Desktop**（`https://freecode.sh/download`）。
2. 在 DSH 的 **插件** 页选择 **添加插件 / Add plugin**，把本地目录 `D:\默认任务\dsh-freecode` 作为插件包添加。
3. 打开 **设置 → Freecode**：
   - 若 Freecode Desktop 已运行且已登录：卡片显示「已连接 Freecode Desktop：账号名」，并列出自动添加的模型。
   - 否则点 **启动 Freecode Desktop**，在桌面端窗口点 Sign in 登录；卡片会自动变为已连接。
4. 回到模型选择器，选择提供商 `Freecode` 下的 `free` / `muse-ember` 即可。

### Host 配置项（`config`）

| 字段 | 默认 | 说明 |
|---|---|---|
| `gatewayPort` | `17890` | 插件本地网关端口（DSH 提供商指向它） |
| `gatewayHost` | `127.0.0.1` | 仅回环 |
| `displayName` | `Freecode` | 选择器里的提供商名称 |
| `providerId` | `freecode` | 路由键 |
| `desktopConfigPath` | 自动发现 | 覆盖 Desktop 的 `opencode.json` 路径；自动候选：`$FREECODE_HOME/config/...`、`~/.freecode/native/desktop/config/opencode/opencode.json`、`%APPDATA%/freecode-desktop/config/...` |
| `desktopHome` | 无 | 启动 Desktop 时传的 `FREECODE_HOME`（隔离安装目录时用），也会加入配置候选路径 |
| `desktopExe` | 自动查找 | Freecode Desktop 可执行文件路径；默认查 `%LOCALAPPDATA%\Programs\freecode\freecode.exe`、`%LOCALAPPDATA%\freecode\freecode.exe`、`%ProgramFiles%\freecode\freecode.exe` |
| `desktopArgs` | `["--no-sandbox","--disable-gpu"]` | 启动 Desktop 的参数（本机以 Administrator 运行时无 sandbox 才不崩） |
| `desktopPollMs` | `4000` | 轮询 Desktop 状态的间隔 |
| `desktopProbeMs` | `2500` | relay 探测结果缓存时间 |
| `headlessFallback` | `true` | Desktop 不可用时是否退回无头 DPoP 直连（当前会被上游 403 拒绝） |
| `contextWindow` / `maxTokens` / `input` | `200000` / `32768` / `["text"]` | Desktop 配置未给出的模型字段的兜底值 |

本地网关访问密钥：每次插件启动随机生成并写入 DSH 凭据引用 `FREECODE_LOCAL_KEY`；无头登录记录存在 `dsh-freecode/account`。

## 实测验证

- `node --test`：**18 项全部通过**（DPoP、登录状态机、网关、Host 插件接线、Desktop relay 解析与全链路 mock）。
- 真实 Desktop 实测（脚本 `freecode-research/live-plugin-test.mjs`）：
  - 用插件 `apply()` 读取本机正在运行的 Freecode Desktop 配置，`status` 返回 `desktop.connected=true`，注册的提供商包含 `free`、`muse-ember`（`input: [text,image]`、`contextWindow: 200000`、`maxTokens: 32768`）。
  - 通过插件网关 `POST /v1/messages`（model `free`，stream）收到真实 SSE：`message_start` → `content_block_delta` ×3 → `message_stop`，正文「**1+1 等于 2。**」。
- 真实直连 API 对照：设备码 token、PKCE token、带 `x-freecode-surface: desktop`、`x-freecode-desktop-funded-catalog`、`x-freecode-machine-identity`(strong)、引擎风格 conversation/account-turn/engine-prompt 头、刷新后的 token，全部返回 `403 desktop_client_required`。因此桌面端是必需的。

## 开发 / PoC

```bash
node --test                                  # 18 个测试
node scripts/poc.mjs login                   # 无头设备码登录（账号/模型可用，推理会被 403）
node scripts/poc.mjs status
node scripts/poc.mjs infer --model free "…"  # 预期 403 desktop_client_required
```

文件结构：

- `lib/desktop-relay.mjs` — Desktop 配置发现、relay 探测、引擎请求头生成、Desktop 可执行文件查找。
- `lib/dpop.mjs` — ES256 DPoP 密钥与证明 JWT。
- `lib/freecode-client.mjs` — 无头客户端：设备码/PKCE/刷新、get-session、funded-models、inference。
- `lib/login-manager.mjs` — 无头登录状态机。
- `lib/gateway.mjs` — 本地 Anthropic Messages 网关（`/v1/messages`、`/v1/models`、SSE 透传）。
- `lib/machine-identity.mjs` — 复刻 Desktop 的 `x-freecode-machine-identity` 指纹头。
- `index.js` / `client.js` — Host / Client 插件。
- `test/` — 18 个测试；`test-support/mock-freecode.mjs` 为带 DPoP 校验的 freecode mock。

## 回滚与清理

- 插件页停用/移除 `dsh-freecode`；或从 profile `cordis.patch.yml` 删除对应条目。
- 清除本地凭据：`$DSH_HOME/.credentials.yaml` 中删除 `FREECODE_LOCAL_KEY` 与 `dsh-freecode/account`。
- 若用本仓库的测试用 Desktop（`freecode-research/desktop-app` + `FREECODE_HOME=freecode-research/fc-home`）：退出 `freecode.exe`，删除这两个目录。
- 删除项目目录 `D:\默认任务\dsh-freecode`。

## 说明

- 插件不接触 freecode 密码；登录发生在官方 Desktop 的浏览器授权流程里。
- 推理请求始终经本机回环网关与 Desktop 自带 relay；额度、可用模型由 freecode 账号决定。
- freecode 的接口与门槛可能变化（本次门槛即为服务端新加）；如果未来直连 API 重新对用户态开放，可在 `index.js` 的 `forwardInference` 中把 `headlessFallback` 作为主路径启用。
