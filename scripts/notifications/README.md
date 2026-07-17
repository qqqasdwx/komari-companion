# Komari Telegram 通知脚本

`tg.js` 是用于 Komari JavaScript 消息发送器的 Telegram 通知脚本。它支持普通文本消息和结构化事件，可展示节点信息、脱敏后的 IP、事件时间以及节点详情按钮。

当前实现已对照以下版本验证：

- Komari：`7f128509e91e9320251a2af2fa4f487bd23b229a`
- Komari Web 默认分支 `radix`：`fbb4d96f0aad5138e461d0d76db68da8d768885a`
- Komari Web `main`：`f9546ed211ac04f6773df04702e98ca5c292605b`

## 安全边界

仓库中的脚本必须保留无效占位符，禁止写入真实 Bot Token。

Komari 当前只向 JavaScript 运行时注入 `console`、`fetch`、`XMLHttpRequest` 和 `setTimeout`。脚本无法读取容器环境变量，`process.env` 和 `require("process")` 均不可用。因此，真实 Token 需要填写在 Komari 后台保存的脚本副本中，并会随消息发送器配置存入 Komari 数据库。

应使用专用 Telegram Bot，并保护 Komari 后台、数据库及其备份。不要在日志、问题报告或版本库中粘贴已配置的脚本。

## 配置

编辑实际部署到 Komari 的脚本副本顶部 `CONFIG`：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `TOKEN` | 是 | Telegram Bot Token，格式类似 `123456789:token` |
| `CHAT_ID` | 是 | 数字 Chat ID 或 `@channel_username` |
| `BASE_URL` | 否 | Komari 公开站点根地址，末尾不加 `/` |
| `DASHBOARD_NODE_PATH` | 否 | 当前主题的节点路由前缀；默认主题使用 `/instance/` |
| `BRAND_NAME` | 否 | 消息顶部显示的名称 |
| `TOPIC_ID` | 否 | Telegram Forum Topic 的数字 ID；不使用时设为 `null` |
| `TIMEZONE_OFFSET_MINUTES` | 否 | 相对 UTC 的固定分钟偏移，默认 `480` |
| `TIMEZONE_LABEL` | 否 | 时间后显示的标签，默认 `CST` |
| `MASK_IP` | 否 | 是否对节点和登录通知中的 IP 脱敏，默认启用 |
| `SHOW_DASHBOARD_BUTTON` | 否 | 是否显示节点详情按钮 |
| `DASHBOARD_BUTTON_TEXT` | 否 | 节点详情按钮文案 |
| `MAX_MESSAGE_LENGTH` | 否 | 分片目标长度，应小于 Telegram 的 4096 字符限制 |
| `MAX_BUTTONS_PER_MESSAGE` | 否 | 单条消息最多附带的节点按钮数 |
| `DEBUG` | 否 | 是否输出不含凭据的调试日志 |

`BASE_URL` 应填写站点根地址，例如 `https://status.example.com`。当前默认 `radix` 主题使用 `/instance/:uuid`，节点链接会生成为 `https://status.example.com/instance/<uuid>`。旧版 `main` 主题使用 `/server/:uuid` 时，将 `DASHBOARD_NODE_PATH` 改为 `/server/`。保留默认的 `example.invalid` 时不会显示按钮。

## 安装

1. 在 Komari 后台选择 JavaScript 消息发送器。
2. 将 `tg.js` 内容放入脚本配置。
3. 仅在后台副本中填写 `TOKEN`、`CHAT_ID` 和其他部署配置。
4. 启用通知并执行 Komari 的测试通知。
5. 检查 Komari 日志和 Telegram 消息；确认无误后再启用登录、离线和负载等事件。

若不需要结构化样式，可改用 Komari 内置 Telegram Provider。内置 Provider 同样将 Token 保存在数据库配置中，但减少了 JavaScript 运行时相关风险。

## 行为说明

- 使用同步 `XMLHttpRequest`，避免 Komari 当前异步 `fetch` 实现从后台协程访问 Goja。
- 所有进入 Telegram HTML 的动态内容都会转义。
- IPv4 默认保留前两段；IPv6 最多保留前三个明确的网络段，压缩地址不会从右侧取出主机段。
- 登录事件按照 Komari 当前的 `登录方式: IP (位置)` 格式隐藏 IP；格式无法识别时隐藏整个来源首行。
- Komari 会将失败的通知整体重试三次。脚本在内存中保留两分钟的分片进度，后续重试从失败分片继续。

分片进度不是严格的一次投递保证：Komari 重启、消息发送器重载、缓存过期或并发发送相同内容时，仍可能产生重复消息。Telegram Bot API 本身没有适用于该流程的幂等键。

## 已知限制

Komari 当前为 JavaScript Provider 复用同一个 `goja.Runtime`，但发送入口没有对所有调用串行化。同步 XHR 可以减少异步运行时访问，无法消除 Komari 同时触发多个通知时的上游并发风险。

脚本采用固定 UTC 偏移，不处理夏令时。如果部署地区存在夏令时，应在切换时更新偏移，或者统一使用 UTC。

## 验证

本地检查不会访问 Telegram：

```bash
node --check scripts/notifications/tg.js
node scripts/notifications/tg.test.js
```

测试使用 Mock XHR，覆盖配置占位符、IPv4/IPv6 脱敏、登录 IP 隐藏、HTML 转义、节点链接、上线时间和失败分片续传。

真实联调会发送 Telegram 消息，只能在明确指定的测试 Chat 中执行。

## 升级与回滚

Komari 或默认前端升级后，应重新确认：

- JavaScript Provider 仍提供同步 `XMLHttpRequest`；
- `EventMessage` 仍包含 `event`、`clients`、`time`、`message` 和 `emoji`；
- 当前主题的节点详情路由与 `DASHBOARD_NODE_PATH` 一致；
- `Client` 字段名与脚本读取字段一致。

回滚时，在 Komari 后台恢复之前的脚本配置，或切换到内置 Telegram Provider。回滚不需要修改 Komari 源码或数据库结构。
