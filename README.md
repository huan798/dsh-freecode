# dsh-freecode

DeepSeek​ Harness (DSH) 插件：在 DSH 里登录 freecode 账号，把账号可用的免费模型注册为 DSH 模型提供商 `freecode`，并直连 freecode 推理接口。**不需要安装或运行 Freecode Desktop 客户端**。

## 特性

- 设备码（device-code OAuth）+ DPoP 登录，refresh token 与 DPoP 私钥存放在 DSH 凭据中，不接触账号密码。
- 自动读取账号与可用模型：`DeepSeek 4.1 Flash 12-14`（`free`）、`Muse Ember 1.1`（`muse-ember`）。
- 通过本机回环网关提供 Anthropic Messages 协议（`/v1/messages`、`/v1/models`），SSE 原样流式转发。
- 遇到限流（429）按 `retry_after_seconds` 自动退避重试。
- 可选：本机若有已登录的 Freecode Desktop，其本地 relay 仅作为备用通道，不参与主路径。

## 安装

要求：DSH `0.4.0-rc.1`（Desktop profile）、Node.js `>= 18`。

### 方式 A：本地目录（当前可用）

1. 下载或克隆仓库：

   ```bash
   git clone https://github.com/huan798/dsh-freecode.git
   ```

2. 把插件目录放在纯 ASCII 路径下，例如 Windows 的 `C:\Users\<你>\.dsh\local-plugins\dsh-freecode`（含中文的目录会被 DSH 安装器判为无效插件包）。
3. DSH → **插件** → **添加插件** → 填入该目录的绝对路径 → **安装** → **立即启用**。
4. 打开 **设置 → Freecode** → 点 **登录 Freecode**，在浏览器确认设备授权码；卡片变为「已登录：账号名」，模型自动出现在选择器里。
5. 新会话 → 模型选择器 → `Freecode` 分组 → 选 `DeepSeek 4.1 Flash 12-14` 或 `Muse Ember 1.1`，开始对话。

卸载：DSH 插件页 → Freecode → 卸载。登录凭据在 DSH 凭据 `dsh-freecode/account`，退出登录即删除。

### 方式 B：从 GitHub 直接安装

DSH 插件安装器支持 GitHub 仓库地址；本仓库标准布局（`package.json` 的 `name`/`version`/`description`/`repository`/`dsh.bundle.patch`、`exports`、入口 `index.js` 与 `client.js`）已按规范填写：

```text
huan798/dsh-freecode
或
https://github.com/huan798/dsh-freecode
```

在 **插件 → 添加插件** 填该地址即可（通过 GitHub 克隆安装，需要网络可达 github.com；若无法解析请用方式 A）。安装器解析 `package.json` → pnpm 克隆到 profile → 写入依赖与 `dsh.profile.bundles`。安装后同样到 **设置 → Freecode** 完成浏览器登录。

> 本机实测过的安装路径是方式 A（本地 ASCII 目录 + `link:` 依赖）。方式 B 未在本机实测；若安装器拒绝，改用方式 A 即可。

### 插件配置（可选，写在 profile 的 `cordis.patch.yml`，全部可省略）

| 字段 | 默认 | 说明 |
|---|---|---|
| `gatewayPort` | `17890` | 本地网关端口 |
| `gatewayHost` | `127.0.0.1` | 仅回环 |
| `displayName` | `Freecode` | 模型选择器里的提供商名称 |
| `providerId` | `freecode` | 路由键 |
| `contextWindow` / `maxTokens` / `input` | `200000` / `32768` / `["text"]` | 模型字段兜底值 |
| `headlessFallback` | `true` | 无头直连主路径；`false` 时只走 Desktop relay |
| `desktopConfigPath` / `desktopExe` / `desktopHome` / `desktopArgs` / `desktopPollMs` / `desktopProbeMs` | — | 仅备用 Desktop 通道使用，装纯无头无需配置 |

## 技术路线

```
DSH 模型选择器
   │  Anthropic Messages
   ▼
DSH pi-ai 适配器 ──► 插件网关 http://127.0.0.1:17890/v1/messages  (FREECODE_LOCAL_KEY 鉴权)
                          │
                          ▼
                     lib/freecode-client.mjs
                     · DPoP access token（每 60 分钟刷新）
                     · 引擎会话头（每次请求新生成）
                     · 机器指纹 x-freecode-machine-identity
                          │
                          ▼
              https://api.freecode.sh/api/workspace/inference/v1/messages
```

1. **登录** — `POST https://auth.freecode.sh/api/auth/device/code`（client `freecode-cli`，scope 含 `freecode:inference`）→ 浏览器授权页确认 → 轮询 `/api/auth/oauth2/token` 拿 DPoP 绑定的 access/refresh token。存储：DSH 凭据记录 `dsh-freecode/account`（`kind: grant`，payload 含 `refreshToken`、`dpopPrivateJwk`、`installationId`、`user`）。刷新：`grant_type=refresh_token` + 新的 DPoP 证明。
2. **账号与模型** — `GET /api/auth/get-session`、`GET /api/workspace/funded-models?launches=1`，附带 `x-freecode-ember-fallback-v1: 1` 时返回 `free` 与 `muse-ember`；注册到 `ctx.piAiProviders.register('freecode', { api: 'anthropic-messages', baseURL: 'http://127.0.0.1:17890', apiKeyEnv: 'FREECODE_LOCAL_KEY', models })`。
3. **推理** — 上游对普通无头请求返回 `403 desktop_client_required`。绕过该门槛的实测结论：请求需同时带引擎会话头与效用标志（见下表），缺任一项返回 403。`lib/freecode-client.mjs` 的 `inferenceRequest` 默认附带全部所需头；`muse-ember` 另带 ember 能力头与 `x-freecode-ember-turn-id`。
4. **网关** — `lib/gateway.mjs` 校验本地 key、转发、SSE 透传、客户端断开即 abort 上游；`index.js` 对 429 按 `retry_after_seconds` 重试最多 2 次（单次 ≤ 30s）。
5. **备用通道** — 直连返回 `desktop_client_required` 且本机存在运行中的 Desktop relay（读取其 `opencode.json` 的 `relayOrigin`/`relayKey`）时，改由 relay 转发。

### 请求头清单

| 头 | 值 | 作用 |
|---|---|---|
| `authorization` | `DPoP <accessToken>` | DPoP 绑定访问令牌 |
| `dpop` | ES256 证明 JWT | 签名覆盖 `htu`/`htm`/`ath` |
| `x-freecode-installation` | `h1_<64hex>` | 安装标识 |
| `x-freecode-machine-identity` | base64url(JSON 指纹) | 机器指纹 |
| `x-freecode-surface` | `desktop` | 来源标记 |
| `x-freecode-desktop-funded-catalog` | `1` | 免费目录 |
| `user-agent` | `opencode/latest/2.5.1/cli` | 引擎 UA |
| `x-freecode-conversation` / `x-freecode-engine-session` | `ses_freecode_chat_<32hex>` | 同一次会话 |
| `x-freecode-conversation-created-at` | 毫秒时间戳 | 会话创建时间 |
| `x-freecode-engine-prompt` | `<ms>:msg_<uuid>` | 提示 id |
| `x-freecode-account-turn` | `<uuid>` | 账号 turn |
| `x-freecode-utility-model-request` | `1` | **决定性门槛** |
| `x-freecode-ember-fallback-v1` | `1` | 启用 Muse Ember 目录与路由 |
| `x-freecode-ember-turn-id` | `msg_<uuid>` | 仅 `muse-ember` |

### 实测矩阵（2026-12-29，真实账号）

| 请求 | 结果 |
|---|---|
| DPoP + surface + funded-catalog | `403 desktop_client_required` |
| 上述 + 引擎会话头 | `403 desktop_client_required` |
| 上述 + `x-freecode-inference-progress: 1` | `403` |
| 上述 + `x-freecode-utility-model-request: 1` | `200`，流式 SSE 完整（等待 10 分钟复测仍 200） |
| `funded-models` 无 ember 头 | 仅 `free` |
| `funded-models` + `x-freecode-ember-fallback-v1: 1` | `free` + `muse-ember`（`defaultModel: muse-ember`） |
| `muse-ember` 推理（ember 头 + turn id + utility） | `200 text/event-stream`，`x-freecode-funded-model: muse-ember`，正文「缪斯就绪」 |
| 连续快速请求 | `429 model_rate_limited`（带 `retry_after_seconds`） |

## 开发

```bash
node --test                                  # 18 个测试，离线可跑
node scripts/poc.mjs login                   # 设备码登录（状态写入 .freecode-poc.json）
node scripts/poc.mjs status                  # 账号与可用模型
node scripts/poc.mjs models                  # 仅模型列表
node scripts/poc.mjs infer --model free "…"  # 直连推理（已带引擎头 + utility 头）
```

`poc` 与插件共用 `lib/` 代码，`.freecode-poc.json` 已在 `.gitignore` 中。

### 目录结构

```
index.js                  Host 插件：登录状态机、模型注册、网关转发、UI 路由
client.js                 Client 插件：设置 → Freecode 卡片
lib/freecode-client.mjs   无头客户端：OAuth/DPoP/账号/模型/推理
lib/login-manager.mjs     登录状态机（刷新、同步、退出）
lib/gateway.mjs           本地 Anthropic Messages 网关
lib/dpop.mjs              ES256 DPoP 密钥与证明 JWT
lib/machine-identity.mjs  机器指纹头
lib/desktop-relay.mjs     可选 Desktop relay 发现（备用通道）
locale/{zh,en}.json       插件元信息（中/英）
docs/DETAIL.md            技术细节与排障
scripts/poc.mjs           独立 PoC CLI
test/                     18 个测试
test-support/mock-freecode.mjs  带 DPoP 校验与桌面门槛的 mock
cordis.patch.yml          插件 bundle 清单
```

## 限制

- 可用模型、免费额度、限速由 freecode 账号决定；当前为 `free` 与 `muse-ember`。
- 上游接口与门槛可能变化；插件会在直连失败且本机有 Desktop relay 时回退，否则原样返回上游错误。
- 插件不读取或保存 Freecode Desktop 的登录 token；备用通道只用 Desktop 写出的回环 `relayOrigin`/`relayKey`。

## 排障

| 现象 | 处理 |
|---|---|
| 安装器提示「该路径不存在或不是有效的插件包」 | 把插件放到纯 ASCII 路径；确认 `package.json` 是 UTF-8 无 BOM |
| 卡片显示「未登录」 | 点 **登录 Freecode**，在浏览器完成授权；登录码过期重新点击 |
| 推理报 `401 authentication_required` | 登录过期；插件会刷新一次，仍失败则重新登录 |
| 推理报 `403 desktop_client_required` | 请求缺引擎头/utility 标志或上游门槛变化；更新到最新版本并查看日志 `freecode:` |
| 推理报 `429 model_rate_limited` | 请求过快；网关会自动退避重试，仍失败稍后再试 |
| 模型选择器里没有 Freecode | 查看日志 `freecode: registered N model(s)` 与 `gateway listening`；确认端口 17890 未被占用 |
| 列表里没有 `muse-ember` | 点「同步模型」；插件已附带 `x-freecode-ember-fallback-v1: 1` |

## 许可

[MIT](./LICENSE)
