# dsh-freecode

一个 DeepSeek Harness (DSH) 插件：在 DSH 里登录 freecode 账号，自动把该账号的免费模型注册进模型选择器（自定义提供商 `freecode`），并通过本机回环网关转发推理请求。

**不需要安装 freecode 桌面客户端**。登录用的是 freecode 自己的 OAuth 设备码流程（`client_id=freecode-cli`，scope 含 `freecode:inference`），推理走桌面端同款的直连接口 `https://api.freecode.sh/api/workspace/inference/v1/messages`（Anthropic Messages 协议，带 DPoP 认证）。

## 工作方式

```
DSH Client 插件 (client.js)               DSH Host 插件 (index.js)
┌──────────────────────────┐   fetch    ┌───────────────────────────────────────────┐
│ 设置 → Freecode 卡片      │──────────▶│ /freecode/ui/status, login/start, sync,   │
│ [登录 Freecode]           │◀──────────│ login/cancel, logout  (owner-only)        │
└──────────────────────────┘            │                                           │
        │ window.open                     │ LoginManager: device-code + DPoP / refresh │
        ▼                                 │ Gateway: 127.0.0.1:<port>                 │
https://freecode.sh/activate?user_code=…  │   /v1/messages → freecode inference API   │
（用户用 GitHub/Google 登录并确认）        │ ctx.piAiProviders.register('freecode', …) │
                                          └───────────────────────────────────────────┘
```

1. **登录**：`POST https://auth.freecode.sh/api/auth/device/code` → 浏览器打开 `https://freecode.sh/activate?user_code=…` → Host 轮询 `POST /api/auth/oauth2/token`（设备码 + DPoP 证明 JWT）→ 拿到 access / refresh token。
2. **账号与模型**：`GET https://api.freecode.sh/api/auth/get-session` 取账号；`GET /api/workspace/funded-models?launches=1` 取免费模型列表（如 `free`、`muse-ember`、`gpt-astra`、`ergo`、`gemini-neon`）。
3. **注册模型**：宿主启动一个只监听 127.0.0.1 的网关（默认端口 `17890`），然后调用 `ctx.piAiProviders.register('freecode', { api: 'anthropic-messages', baseURL: 'http://127.0.0.1:17890', apiKeyEnv: 'FREECODE_LOCAL_KEY', models })`。模型立即出现在 DSH 模型选择器的 `Freecode` 提供商下；`sync` 或重新登录时用 `replace()` 更新；退出登录时撤回。
4. **推理**：DSH 的 pi-ai 适配器把 Anthropic Messages 请求发到本地网关；网关校验本地 key 后，给请求加上 DPoP `Authorization` / `dpop` 证明和 `x-freecode-surface: desktop`、`x-freecode-installation` 等头，转发到 freecode 推理接口，SSE 原样流回。

凭据存储（DSH credentials seam）：

- 记录 `dsh-freecode/account`（`kind: 'grant'`）：refresh token、DPoP 私钥 JWK、安装 id、账号摘要。
- 引用 `FREECODE_LOCAL_KEY`：本地网关的随机访问密钥（由 pi-ai 作为 `x-api-key` 发送）。

## 先做真账号 PoC（不装 DSH 也能验证）

```bash
cd dsh-freecode
node scripts/poc.mjs login      # 打印授权链接和授权码；浏览器登录 freecode 并确认
node scripts/poc.mjs status     # 打印账号与 funded-models
node scripts/poc.mjs models     # 仅打印可用模型
node scripts/poc.mjs infer --model free "用一句话解释 TCP 三次握手"
node scripts/poc.mjs infer --model gpt-astra --tools "北京今天天气怎么样？"
node scripts/poc.mjs infer --model muse-ember --raw "你好"   # 看原始 SSE
```

PoC 状态默认写在 `.freecode-poc.json`（已 gitignore，权限 600，包含 refresh token 与 DPoP 私钥）。

## 安装到 DSH

运行版本：DSH `0.4.0-rc.1`（Desktop profile）。

1. 打开 **插件** 页，选择 **添加插件 / Add plugin**，把本地目录 `D:\默认任务\dsh-freecode` 作为插件包添加（等同于 `plugin_manager` 的 `install_bundle`，target 为这个目录）。
2. 插件启用后，打开 **设置 → Freecode**（`settings.section` 卡片）。
3. 点击 **登录 Freecode**，浏览器会打开 `freecode.sh` 授权页，登录并确认授权码；卡片会自动变成已登录，并显示 `已自动添加 N 个模型`。
4. 回到模型选择器，选择提供商 `Freecode` 下的模型即可。模型变化时点卡片里的 **同步模型**；不在用了点 **退出登录**（撤回提供商并清除凭据记录）。

也可在 profile 的 `cordis.patch.yml` 中手动插入：

```yaml
- insert:
    - id: dsh-freecode
      name: dsh-freecode
      config: {}
```

### Host 配置项（`config`）

| 字段 | 默认 | 说明 |
|---|---|---|
| `gatewayPort` | `17890` | 本地网关端口；模型提供商的 baseURL 会指向它，建议固定 |
| `gatewayHost` | `127.0.0.1` | 仅本机回环 |
| `authBase` | `https://auth.freecode.sh` | OAuth 地址 |
| `apiBase` | `https://api.freecode.sh` | 工作区/推理 API 地址 |
| `displayName` | `Freecode` | 模型选择器里的提供商显示名 |
| `providerId` | `freecode` | 路由键（`GenerateOptions.provider`） |
| `contextWindow` | `200000` | 注册给 DSH 的模型上下文窗口 |
| `maxTokens` | `32768` | 注册给 DSH 的最大输出 token |
| `input` | `["text"]` | 注册的输入模态（确认模型支持图片后改为 `["text","image"]`） |
| `registerProvider` | `true` | 是否注册到 DSH 模型选择器 |
| `fallbackModels` | 5 个内置模型 | `funded-models` 为空时的兜底列表 |

## 开发与测试

```bash
node --test          # 15 个测试：DPoP、设备码登录状态机、本地网关、Host 插件完整接线
```

- `lib/dpop.mjs` — ES256 DPoP 密钥与证明 JWT（`htm/htu/iat/jti/ath`）。
- `lib/freecode-client.mjs` — 无头 freecode 客户端：device code、token 轮询/刷新、get-session、funded-models、inference。
- `lib/login-manager.mjs` — 登录状态机与 token 生命周期（可注入 transport，测试覆盖）。
- `lib/gateway.mjs` — 本地 Anthropic Messages 网关（`/v1/messages`、`/v1/models`、SSE 透传）。
- `index.js` — DSH Host 插件：凭据、路由、提供商注册、生命周期。
- `client.js` — DSH Client 插件：`settings.section` 页签 `Freecode`。
- `scripts/poc.mjs` — 真账号 PoC CLI。
- `test/` — `mock-freecode.mjs` 模拟并校验 DPoP 的 freecode 服务，外加 5 个测试文件。

## 已验证 / 待验证

已验证（本仓库实测）：

- `node --test`：15 项全部通过（DPoP 签名与校验、设备码轮询、刷新/失效处理、网关鉴权与 SSE 透传、提供商注册/替换/注销、启动时恢复会话）。
- 用本仓库 `lib/freecode-client.mjs` 调用真实 `POST https://auth.freecode.sh/api/auth/device/code`，成功返回 `user_code` 与 `https://freecode.sh/activate?user_code=…`（`resource=https://api.freecode.sh`）。

待验证（需要真实 freecode 账号完成一次授权，`scripts/poc.mjs login`）：

- `freecode-cli` 设备码换到的 DPoP token 能否调用 `/api/workspace/inference/v1/messages`；服务端是否额外要求 `x-freecode-machine-identity`（当前插件只发送 `x-freecode-surface: desktop` 与 `x-freecode-installation`）、是否返回 `device_verification_required`。
- 推理端对 `stream`、`tools`、thinking 的实际支持情况；模型真实上下文/输出上限与输入模态。
- 安装进 DSH 后客户端卡片在 Desktop 壳中的实际显示与交互（本仓库测试用 fake ctx 验证了 Host 接线）。

如果推理端点要求桌面硬件指纹，下一步是补 `x-freecode-machine-identity`（桌面端发送的是 base64url 的 `{v,f,q,c}` 机器指纹 JSON，并非 TPM 签名），或改用桌面端登录一次复用其凭据。

## 回滚

- 在插件页停用/移除 `dsh-freecode` 插件；或从 profile `cordis.patch.yml` 删除对应条目。
- 清除登录信息：设置 → Freecode 点“退出登录”，或在 `$DSH_HOME/.credentials.yaml` 删除键 `dsh-freecode/account` 与 `FREECODE_LOCAL_KEY`。
- 删除本地目录 `D:\默认任务\dsh-freecode`（含 `.freecode-poc.json`，如有）。

## 安全说明

- 登录走 freecode 官方设备码授权页，插件不接触你的 freecode 密码，也不读取浏览器 cookie。
- refresh token 与 DPoP 私钥只存在 DSH 凭据存储（或 PoC 的 `.freecode-poc.json`）中；卷宗文件权限 600 且被 gitignore。
- 本地网关只监听 `127.0.0.1`，并要求随机 `FREECODE_LOCAL_KEY`（仅 DSH 的 pi-ai 适配器从凭据存储取得）。
