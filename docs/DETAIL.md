# Freecode

在 DeepSeek Harness 里登录 freecode 账号，自动把该账号当前可用的免费模型添加为自定义模型提供商 `freecode`。不需要安装 freecode 桌面客户端，也不读取浏览器 cookie。

## 使用

1. 安装并启用本插件后，打开 **设置 → Freecode**。
2. 点 **登录 Freecode**：浏览器会打开 `https://freecode.sh/activate`，用 GitHub/Google 登录 freecode 并确认页面上的授权码。
3. 卡片自动变为“已登录”，并显示已添加的模型数量与列表；模型选择器里出现提供商 **Freecode**。
4. 模型在 freecode 端变化后点 **同步模型**；不再使用时点 **退出登录**，插件会撤回提供商并清除本机保存的登录信息。

## 行为与限制

- 登录使用 freecode 的 OAuth 设备码流程（`client_id=freecode-cli`，DPoP 绑定令牌）；推理请求经本机回环网关（默认 `127.0.0.1:17890`）转发到 `https://api.freecode.sh/api/workspace/inference/v1/messages`（Anthropic Messages 协议，SSE 透传）。
- 模型注册在启用期间通过 `ctx.piAiProviders.register()` 生效；退出登录或停用插件会让提供商消失。模型配置不会写入你的 profile `cordis.patch.yml`。
- 免费额度、可用模型与并发限制由 freecode 账号决定；额度耗尽、登录失效等错误会以 Anthropic 错误格式返回给 DSH。
- 当前未发送桌面端的机器指纹头（`x-freecode-machine-identity`）；如果 freecode 对非桌面来源启用设备校验，推理请求可能被拒绝，此时需要完成额外验证或改用桌面端登录后复用凭据。
- 模型能力（上下文窗口、最大输出、是否支持图片）目前按下表声明；实际以上游为准，可在插件配置中修改 `contextWindow`、`maxTokens`、`input`。

## 故障排查

| 现象 | 处理 |
|---|---|
| 卡片一直“未登录” | 确认插件已启用；查看插件日志里 `freecode:` 开头的输出 |
| 点登录后浏览器没打开 | 卡片里保留“打开 freecode 登录页”按钮，手动点击；或用显示出的授权码在 `https://freecode.sh/activate` 输入 |
| 登录后显示错误 `access_denied` / `expired` | 重新点登录，授权码 15 分钟过期 |
| 模型选择器里没有 Freecode | 确认 `同步模型` 后有模型；查看日志中的 `freecode: registered N model(s)`；确认 `piAiProviders` 服务可用（标准 Desktop/Web profile 均可用） |
| 推理报 `authentication_error` / `not_signed_in` | 在卡片里点退出登录后重新登录 |
| 推理报 403 `device_verification_required` | 上游要求桌面设备校验；需要补机器指纹头或使用桌面端 |
| 推理无响应 | 检查本机 `17890` 端口是否被占用（日志 `gateway failed to listen`），在插件配置里改 `gatewayPort` |
