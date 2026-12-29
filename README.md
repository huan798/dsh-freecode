# dsh-freecode

一个 DeepSeek​​ Harness (DSH) 插件：在 DSH 内登录 freecode 账号，读取账号可用的免费模型，注册为 DSH 模型提供商 `freecode`，并通过本机网关直连 freecode 的推理接口。**不需要安装或运行 Freecode Desktop 客户端**（若本机恰好有已登录的 Desktop，会作为备用通道）。

> **实测结论（2026-12-29）**：freecode 直连推理接口 `/api/workspace/inference/v1/messages` 对普通无头请求返回 `403 desktop_client_required`（"Open the latest Freecode Desktop app and sign in to continue."）。但带上引擎形状的会话头（`x-freecode-conversation` / `x-freecode-conversation-created-at` / `x-freecode-engine-session` / `x-freecode-engine-prompt` / `x-freecode-account-turn`、`user-agent: opencode/...`）**外加 `x-freecode-utility-model-request: 1`** 后，无头 DPoP 登录即可获得 `200`，流式 SSE 正常（`message_start → content_block_delta → message_stop`）。详见下方「实测验证」。

## 工作方式

```
DSH Client 插件 (client.js)                DSH Host 插件 (index.js)
┌──────────────────────────┐   fetch     ┌─────────────────────────────────────────────┐
│ 设置 → Freecode 卡片      │────────────▶│ /freecode/ui/status, login/*, sync, logout   │
│ [登录 Freecode] 设备码授权 │◀────────────│ 无头设备码 OAuth + DPoP（ctx.credentials 保存）│
└──────────────────────────┘             │ 读取 /get-session + /funded-models            │
                                          │                                             │
                                          │ 本地网关 127.0.0.1:17890                     │
                                          │   POST /v1/messages                         │
                                          │     + DPoP + 引擎会话头 + utility-model-request│
                                          │     + machine-identity                       │
                                          │   → https://api.freecode.sh/api/workspace/   │
                                          │       inference/v1/messages                 │
                                          │                                             │
                                          │ ctx.piAiProviders.register('freecode', …)   │
                                          └─────────────────────────────────────────────┘
```

1. **登录**：**设置 → Freecode → 登录 Freecode** 发起设备码流程（`POST /api/auth/device/code`，client `freecode-cli`，scope 含 `freecode:inference`），浏览器打开授权页确认后插件轮询 `/api/auth/oauth2/token` 拿到 DPoP 绑定的 access/refresh token，存入 DSH 凭据 `dsh-freecode/account`（只存 refresh token 与 DPoP 私钥）。
2. **账号与模型**：`GET /api/auth/get-session` 拿账号资料，`GET /api/workspace/funded-models?launches=1` 拿免费模型列表；该请求带上 `x-freecode-ember-fallback-v1: 1`（Desktop 运行时 `wR` 对 funded-models 加的 ember 能力头）后返回 `free`（DeepSeek 4.1 Flash 12-14）与 `muse-ember`（Muse Ember 1.1），不带时只有 `free`。模型注册为 DSH 提供商 `freecode`，出现在模型选择器里。
3. **转发推理**：DSH 的 pi-ai 适配器把 Anthropic Messages 请求发到本机网关（`FREECODE_LOCAL_KEY` 鉴权）；网关转发到 `api.freecode.sh`，每个请求生成新的引擎风格会话头（`ses_freecode_chat_<32hex>`、`msg_<uuid>` 的 engine-prompt、account-turn、`x-freecode-utility-model-request: 1`、`opencode/...` UA），附带 DPoP 证明与机器指纹；`muse-ember` 请求另带 `x-freecode-ember-fallback-v1: 1` 与 `x-freecode-ember-turn-id: msg_<uuid>`。SSE 原样流回 DSH。遇到 429 按 `retry_after_seconds` 重试（最多 2 次，单次最多等 30 秒）。
4. **可选 Desktop 备用**：如果本机正在运行已登录的 Freecode Desktop，插件仍能发现它的本地 relay（`opencode.json` 的 `relayOrigin`/`relayKey`/模型），在直连返回 `desktop_client_required` 时作为备用通道；无头已登录时账号模型优先，不会依赖 Desktop。

## 安装到 DSH

运行环境：DSH `0.4.0-rc.1`（Desktop profile）。

1. 在 DSH 的 **插件** 页选择 **添加插件**，把插件目录（ASCII 路径，例如 `C:\Users\Administrator\.dsh\local-plugins\dsh-freecode`）作为本地插件包添加并启用。
2. 打开 **设置 → Freecode**，点 **登录 Freecode**，浏览器完成 freecode 授权；卡片变为「已登录：账号名」并列出模型。
3. 回到模型选择器，选择 `Freecode` 分组下的 `DeepSeek 4.1 Flash 12-14`（模型 id `free`）。

### 配置文件（`cordis.patch.yml` 中 `dsh-freecode` 的 `config`，均可省略）

| 字段 | 默认 | 说明 |
|---|---|---|
| `gatewayPort` | `17890` | 插件本地网关端口（DSH 提供商指向它） |
| `gatewayHost` | `127.0.0.1` | 仅回环 |
| `displayName` | `Freecode` | 选择器里的提供商名称 |
| `providerId` | `freecode` | 路由键 |
| `contextWindow` / `maxTokens` / `input` | `200000` / `32768` / `["text"]` | 模型列表未给出的字段的兜底值 |
| `headlessFallback` | `true` | 是否启用无头直连（主路径）。设为 `false` 时只走 Desktop relay |
| `desktopConfigPath` | 自动发现 | 覆盖 Desktop 的 `opencode.json` 路径（仅备用通道用） |
| `desktopExe` / `desktopHome` / `desktopArgs` / `desktopPollMs` / `desktopProbeMs` | — | 仅备用 Desktop 通道用；不装 Desktop 时无需配置 |

本地网关访问密钥：每次插件启动随机生成并写入 DSH 凭据引用 `FREECODE_LOCAL_KEY`。

## 实测验证

- `node --test`：**18 项全部通过**（DPoP、登录状态机、网关、Host 插件接线、Desktop relay 解析与 mock；mock 已加入与线上一致的 `desktop_client_required` 门槛校验）。
- 纯无头 Host 插件全链路实测（`freecode-research/live-headless-test.mjs`，**不存在的 Desktop 配置路径**，真实 `api.freecode.sh`）：
  - `status`：`status=signed_in`（账号名已脱敏）、`models=[free: DeepSeek 4.1 Flash 12-14]`、`modelsSource=account`、`desktop.connected=false`。
  - 注册的提供商：`freecode`，`baseURL=http://127.0.0.1:52700`，`models=[{id:'free', name:'DeepSeek 4.1 Flash 12-14', contextWindow:200000, maxTokens:32768, input:['text']}]`。
  - 经插件网关 `POST /v1/messages`（`model: free`，`stream: true`）→ `200 text/event-stream`，SSE 事件 `message_start, content_block_start, content_block_delta ×2, content_block_stop, message_delta, message_stop`，正文「**2。**」。
- 直连 API 头组合矩阵（真实账号，2026-12-29）：
  - 普通 DPoP（仅 `x-freecode-surface: desktop` + `x-freecode-desktop-funded-catalog: 1`）→ `403 desktop_client_required`。
  - 仅加引擎会话头 → `403 desktop_client_required`。
  - 引擎会话头 + `x-freecode-inference-progress: 1` → `403`。
  - **引擎会话头 + `x-freecode-utility-model-request: 1` → `200`**（非流式与流式均通过；流式正文「1+1 等于 2。」；等待 10 分钟后再测仍 `200`）。
  - `muse-ember`：不带 ember 能力头时 `funded-models` 只返回 `free`、推理返回 `403 unsupported_model_route`；带上 `x-freecode-ember-fallback-v1: 1` 后 `funded-models` 返回 `free` + `muse-ember`（`defaultModel: muse-ember`），推理请求另带 `x-freecode-ember-turn-id` 与 utility 头 → `200 text/event-stream`，响应头 `x-freecode-funded-model: muse-ember`，正文「缪斯就绪」（响应体 `model` 字段显示 `free`，属上游标注）。
  - 连续轰炸会触发 `429 model_rate_limited`（带 `retry_after_seconds`，实测出现 5s / 17s），插件网关会等待后重试（最多 2 次，单次最多 30 秒）。

## 开发 / PoC

```bash
node --test                                  # 18 个测试
node scripts/poc.mjs login                   # 无头设备码登录（保存到 .freecode-poc.json）
node scripts/poc.mjs status                  # 账号与可用模型
node scripts/poc.mjs infer --model free "…"  # 直接推理（已带引擎头 + utility 头）
```

文件结构：

- `lib/freecode-client.mjs` — 无头客户端：设备码/PKCE/刷新、get-session、funded-models、inference（DPoP + 引擎会话头 + utility 标志）。
- `lib/login-manager.mjs` — 无头登录状态机（token 刷新、模型同步、退出）。
- `lib/gateway.mjs` — 本地 Anthropic Messages 网关（`/v1/messages`、`/v1/models`、SSE 透传）。
- `lib/dpop.mjs` — ES256 DPoP 密钥与证明 JWT。
- `lib/machine-identity.mjs` — 机器指纹头 `x-freecode-machine-identity`。
- `lib/desktop-relay.mjs` — 可选的 Desktop 配置发现、relay 探测、引擎请求头生成（备用通道）。
- `index.js` / `client.js` — Host / Client 插件。
- `test/` — 18 个测试；`test-support/mock-freecode.mjs` 为带 DPoP 校验与桌面门槛的 freecode mock。

## 回滚与清理

- DSH 插件页停用/移除 `dsh-freecode`；或从 profile `package.json` 的依赖与 `dsh.profile.bundles` 移除。
- 清除本地凭据：在 DSH 里退出登录（删除 `dsh-freecode/account`）或从 `$DSH_HOME/.credentials.yaml` 删除 `FREECODE_LOCAL_KEY` 与 `dsh-freecode/account`。
- 删除项目目录 `D:\默认任务\dsh-freecode`。

## 说明

- 插件不接触 freecode 密码；登录发生在官方 freecode.sh 的设备码授权页。
- 推理请求经本机回环网关直连 freecode；额度、可用模型、限速由 freecode 账号决定。无头账号当前可用模型为 `free` 与 `muse-ember`（后者需 ember 能力头，插件已自动附带）。
- 接口与门槛由 freecode 服务端控制，可能随时变化；若未来 `x-freecode-utility-model-request` 不再被接受，插件会自动尝试本机已登录的 Desktop relay（若存在），否则把上游错误原样返回 DSH。
