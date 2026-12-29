# Freecode

在 DSH 内登录 freecode 账号，把账号可用的免费模型（`free` / DeepSeek 4.1 Flash 12-14、`muse-ember` / Muse Ember 1.1）注册为 DSH 模型提供商 `freecode`，经本机网关直连 freecode 推理接口。**不需要安装或运行 Freecode Desktop**；本机若有已登录的 Desktop，只作为备用通道。

## 使用

1. DSH → **插件** → **添加插件** → 填本地插件目录（纯 ASCII 路径）→ 安装 → 立即启用。
2. **设置 → Freecode** → **登录 Freecode** → 浏览器打开 freecode.sh 授权页确认设备码。
3. 卡片显示「已登录：账号名」与 2 个模型；在模型选择器选 `Freecode` 分组下的模型即可对话。
4. **同步模型** 手动刷新账号与列表；**退出登录** 撤回提供商并吊销 refresh token。登录状态存于 DSH 凭据 `dsh-freecode/account`，重启 DSH 自动恢复。

## 技术路线

### 登录

- 设备码：`POST https://auth.freecode.sh/api/auth/device/code`，`client_id=freecode-cli`，`scope=openid profile email offline_access freecode:inference`，`resource=https://api.freecode.sh`。
- 轮询：`POST /api/auth/oauth2/token`，`grant_type=urn:ietf:params:oauth:grant-type:device_code`，带 DPoP proof（ES256 P-256，无 `ath`）。
- API 请求：`Authorization: DPoP <access_token>` + `DPoP: <proof>`（含 `htu`/`htm`/`ath`/`iat`/`jti`），头 `x-freecode-installation: h1_<sha256>` 与 `x-freecode-machine-identity`。
- 刷新：`grant_type=refresh_token`；refresh token 轮换写回 `dsh-freecode/account`（只存 `refreshToken`、`dpopPrivateJwk`、`installationId`、`user`，不存 access token）。

### 账号与模型

- `GET /api/auth/get-session` → 用户资料。
- `GET /api/workspace/funded-models?launches=1` → 模型列表。带 `x-freecode-ember-fallback-v1: 1` 时返回 `free`、`muse-ember`（`defaultModel: muse-ember`）；不带只有 `free`。
- 注册：`ctx.piAiProviders.register('freecode', { api: 'anthropic-messages', baseURL: 'http://127.0.0.1:17890', apiKeyEnv: 'FREECODE_LOCAL_KEY', models })`；模型列表变化时 `replace()`，无模型时撤回。

### 推理

上游 `POST https://api.freecode.sh/api/workspace/inference/v1/messages` 对普通无头请求返回：

```
403 {"type":"error","error":{"type":"api_error","message":"Open the latest Freecode Desktop app and sign in to continue."},"code":"desktop_client_required"}
```

同时携带以下请求头即被接受（`200`，SSE 正常）：

- `x-freecode-conversation: ses_freecode_chat_<32hex>`
- `x-freecode-conversation-created-at: <ms>`（`now - 1000`）
- `x-freecode-engine-session: <同一会话 id>`
- `x-freecode-engine-prompt: <ms>:msg_<uuid>`
- `x-freecode-account-turn: <uuid>`
- `user-agent: opencode/...`
- `x-freecode-utility-model-request: 1` ← 决定性的一项
- `x-freecode-surface: desktop`、`x-freecode-desktop-funded-catalog: 1`、`x-freecode-installation`、`x-freecode-machine-identity` 等常规头

`muse-ember` 请求另带：

- `x-freecode-ember-fallback-v1: 1`
- `x-freecode-ember-turn-id: msg_<uuid>`（与 `x-freecode-engine-prompt` 的 msg id 一致）

请求头矩阵（真实账号实测）：仅 surface + funded-catalog → 403；仅引擎会话头 → 403；引擎会话头 + `x-freecode-inference-progress: 1` → 403；引擎会话头 + `x-freecode-utility-model-request: 1` → 200（流式/非流式均通过，10 分钟后复测仍 200）。`muse-ember` 无 ember 头 → `403 unsupported_model_route`；带 ember 头 + turn id + utility → 200 SSE，`x-freecode-funded-model: muse-ember`，正文正常（响应体 `model` 字段显示 `free`，属上游标注）。

### 网关与重试

- 监听 `127.0.0.1:17890`；`POST /v1/messages`、`GET /v1/models`；`x-api-key`/`Authorization: Bearer` 必须等于 `FREECODE_LOCAL_KEY`（每次启动随机生成 64 hex，存 DSH 凭据引用）。
- 请求体上限 64 MB；SSE 原样透传；客户端断开即 abort 上游。
- 401：刷新 token 后重试一次；刷新失败且 `invalid_grant` 时登出。
- 429：读 `retry_after_seconds`（默认 5s，上限 30s）等待后重试，最多 2 次。
- 403 `desktop_client_required`：尝试本机已登录的 Desktop relay；无则原样返回上游错误。

### 可选 Desktop 备用

- 读取运行中 Desktop 的 `opencode.json`：`relayOrigin`、`relayKey`、`account`、`models`（候选路径：`$FREECODE_HOME/config/opencode/opencode.json`、`~/.freecode/native/desktop/config/opencode/opencode.json`、`%APPDATA%/freecode-desktop/config/opencode/opencode.json`）。
- 探测：`GET <relayOrigin>/model-fallback`（Bearer `relayKey`）。
- 转发：`POST <relayOrigin>/v1/messages`，`x-api-key: <relayKey>` + 引擎会话头。
- 不读取 Desktop 登录 token；模型列表始终以账号 funded-models 为准。

## 限制

- 可用模型、免费额度、并发与限速由 freecode 账号决定；无头账号当前可用 `free` 与 `muse-ember`。
- 上游可能随时调整门槛；直连失败且无 Desktop relay 时把上游错误原样返回 DSH。

## 排障

| 现象 | 处理 |
|---|---|
| 安装器提示「该路径不存在或不是有效的插件包」 | 插件放到纯 ASCII 路径；确认 `package.json` 无 UTF-8 BOM |
| 卡片显示「未登录」 | 点 **登录 Freecode** 完成浏览器授权；登录码过期重新点击 |
| 推理报 `401 authentication_required` | 登录过期；插件会刷新一次，仍失败则重新登录 |
| 推理报 `403 desktop_client_required` | 请求缺引擎头/utility 标志或上游门槛变化；更新插件并查看日志 `freecode:` |
| 推理报 `429 model_rate_limited` | 请求过快；网关自动退避重试，仍失败稍后再试 |
| 模型选择器里没有 Freecode | 查看日志 `freecode: registered N model(s)` 与 `gateway listening`；确认 17890 端口未占用 |
| 列表里没有 `muse-ember` | 点「同步模型」；插件已附带 `x-freecode-ember-fallback-v1: 1` |
