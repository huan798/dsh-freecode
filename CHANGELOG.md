# Changelog

## 0.3.1 — 2026-12-29

- 恢复无头模式下的 `muse-ember`：`funded-models` 与推理请求附带 `x-freecode-ember-fallback-v1: 1`，`muse-ember` 推理附带 `x-freecode-ember-turn-id`。
- 429 限流重试最多 2 次，单次等待按 `retry_after_seconds`（上限 30 秒）。

## 0.3.0 — 2026-12-29

- 无头直连成为主路径：引擎会话头 + `x-freecode-utility-model-request: 1` 通过上游门槛。
- Freecode Desktop relay 降为可选备用通道。
- 恢复设备码登录 UI（登录 / 等待授权码 / 退出登录 / 同步模型）。

## 0.2.0 — 2026-12-29

- 接入 Freecode Desktop 本地 relay、机器指纹头与 Desktop 发现/启动。
- 修复 `package.json` 与测试文件的 UTF-8 BOM（安装器拒绝带 BOM 的 manifest）。

## 0.1.0 — 2026-12-29

- 初版：设备码 OAuth + DPoP、登录状态机、本地 Anthropic Messages 网关、DSH 提供商注册。
