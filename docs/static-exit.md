# 静态出口的 Windows 接入

`StaticExit/` 是通过标准输入输出通信的 Go 组件。Windows 和 macOS 共用订阅与 CSV 解析、Mihomo 配置生成、连接切换和公网 IP 检测。网页面板在 `UI/static-exit.js` 和 `UI/static-exit.css`，在现有 WorkNook 页面的 `render()` 中调用 `mountStaticExit()`。如果 Windows 版复用这些页面，可由宿主注入 `window.worknookDesktop.request(message)`。该方法返回 Promise，与 Mac 的 WebKit 消息桥使用相同的参数和结果。

## 编译

需要 Go 1.24 或更新版本。从仓库的 `StaticExit` 目录执行以下 PowerShell 命令。ARM64 构建将 `$env:GOARCH` 改为 `arm64`，并使用对应架构的 Mihomo。

```powershell
$env:CGO_ENABLED = '0'
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'
go build -trimpath -o WorkNookStaticExit.exe .
```

Windows 安装包应把 `geosite.dat` 和 `Country.mmdb` 放在 Mihomo 可执行文件旁的 `geodata/` 目录，使用与 `build.sh` 相同的固定版本和 `StaticExit/geodata.go` 中的 SHA-256 摘要。两端均在复制至内核工作目录前校验内容。

Windows 宿主可从官方发布下载 Mihomo，解压后选择本机可执行文件。使用已支持 `-f -` 的版本，当前用 v1.19.35 验证。macOS 构建会校验并随应用打包官方 `darwin-arm64` 内核，许可证及源码链接位于 `Contents/Resources/ThirdPartyLicenses/Mihomo`。 [Mihomo 发布页](https://github.com/MetaCubeX/mihomo/releases)

打包组件时，附上 `go env GOROOT` 所在目录的 `LICENSE` 和 `PATENTS`，以及 `go list -m -f '{{.Dir}}' go.yaml.in/yaml/v3` 所在目录的 `LICENSE` 和 `NOTICE`。

## 宿主桥接

1. `chooseCore` 由宿主打开本地文件选择器来实现，将可信的 Mihomo 路径存入平台设置，并返回 `{ "coreReady": true }`。宿主用可信安装目录中的 `WorkNookStaticExit.exe` 启动子进程，通过参数 `-core <绝对路径> -cache <绝对路径> -state <绝对路径>` 传入内核、用户缓存目录和用户私有持久目录。`-state` 用于系统时区和 Chrome 语言的恢复记录。解析订阅、校验出口和导入 CSV 可以在未选择内核时使用，此时省略 `-core`。用重定向的标准输入输出和无控制台窗口模式启动进程。
2. 仅接收 WorkNook 本地界面的主框架消息。页面发送 `{ "action": "staticExit", "value": "<操作>", ...参数 }`。将 `value` 转为组件的 `action`，附带操作需要的字段，每次向标准输入发送一行 UTF-8 JSON。串行处理请求并保持管道打开，读取一行 `{ "result": ... }` 或 `{ "error": "..." }`。关闭标准输入后，组件会结束当前请求并停止其管理的 Mihomo 子进程。
3. `connect` 成功后，内置浏览器模式读取 `result.proxy`，切换到 `127.0.0.1` 的 HTTP CONNECT 代理并使用返回的端口和凭据。系统模式返回 `system: true`、`dns: true`，浏览器使用系统网络。`disconnect` 成功时恢复浏览器的默认网络。代理认证和无直连回退需由 Windows 宿主在所用浏览器控件中实现。
4. 返回页面前从连接状态删除 `proxy`，加上 `coreReady`。界面数据库的 `staticExit` 对象存储订阅、出口和选择项，与账号记录分开，提交到 Windows 版本的加密本地存储。切换过程中保留其中的 pending 字段，供下次启动恢复。它包含订阅令牌和代理密码。排除请求体日志、明文配置文件和 WebView 的 `localStorage`。
5. 窗口关闭和应用退出按 Windows 版本自己的生命周期处理。应用退出时关闭组件 stdin 并等待组件结束，给它清理子进程的机会。内核更换时在断开连接后关闭旧组件，并用新路径启动。
6. 宿主启动时发送 `recoverSettings`，恢复上次异常退出遗留的时区记录。Windows 10 1903 及以上由系统 ICU 将 IANA 时区转换为 Windows 时区，`tzutil` 使用当前 Windows 用户的时区权限。Chrome 语言使用当前 Windows 用户的默认 Google Chrome 用户资料，切换前需完全退出 Chrome。
7. `chooseBypassApplication` 由宿主在用户触发时打开一个可执行文件选择器。只允许 `.exe`，多选时返回 `{ "paths": ["绝对路径"] }`，单选也可返回 `{ "path": "绝对路径" }`，取消时返回空对象。将白名单路径随 `validateBypass`、`connect` 的 `apps` 发送。系统模式需要官方 Mihomo v1.19.35 的 `windows-amd64-v1` 或 `windows-arm64`。后端以系统 UAC 启动本次会话的管理员子进程，无需宿主以管理员身份运行。宿主应允许至少 105 秒完成 `connect` 的授权、启动和验证，不要在正常断开时强杀管理员进程。

8. CSV、YAML 和 Clash Verge 目录使用 WebView2 的文件选择器。保留主页面的文件选择事件，目录选择需支持 `webkitdirectory` 和 `File.webkitRelativePath`。页面只发送读到的内容和文件名。单文件与迁移内容总量限制为 16 MB，组件的 JSON 消息上限为 64 MB。

| 操作 | 输入 | 结果 |
| --- | --- | --- |
| `status` | 无 | `state`（`disconnected`、`connected`、`unverified`、`failed`），以及适用时的 `ip`、`expected`、`relay`、`exit`、`proxy` |
| `subscription` | HTTP(S) `url`，或 YAML `text` 和可选 `filename` | 自动获取的 `name`、仅保留节点的 `text`、`nodes` 和可用的 `usage`。选择 Mihomo 后会增加内核校验 |
| `subscriptionUsage` | 已保存的 HTTP(S) `url` | 只读取响应头中的 `usage`，无需读取或更新节点列表 |
| `importVerge` | 从用户选择的目录读取的 YAML `files` 映射，键为 `profiles.yaml`、`profiles/<文件名>`、`clash-verge.yaml`，也可单独传入 `active.json` | 缓存订阅、所选订阅标识、可选的 SOCKS5、HTTP 或 HTTPS 出口 |
| `csv` | CSV `text` | 校验后的 SOCKS5 出口数组 |
| `validateExit` | `exit` | 标准化后的静态 IP 出口 |
| `validateBypass` | `bypass`、可选的应用路径数组 `apps` | 白名单语法有效时返回 `true` |
| `normalizeBypass` | 同 `validateBypass` | 返回规范化、去重后的 `{bypass, apps}`，两类条目合计最多 500 条 |
| `startLatency` | 订阅 `text`，可选 `relay` 和 `subscriptionID` | 启动独立测速任务。命中缓存时返回 `{cached: [...]}`，否则返回 `true` |
| `latencyResult` | 无 | 进行中返回 `{ "pending": true }`，完成时返回 `{ "rows": [...] }`，结果只读取一次 |
| `cancelLatency` | 无 | 取消并释放测速进程，返回 `true` |
| `latency` | 订阅 `text`，可选节点名称 `relay`（留空测全部） | 节点名称 `name`、是否成功 `ok`、成功时的延迟 `delay`（毫秒）、超时时的 `timeout: true` 和测试时间 `testedAt`（Unix 毫秒）组成的数组。`latencyResult` 和缓存使用相同格式。测速使用独立内核 |
| `prewarm` | 与 `connect` 相同 | 预校验候选配置并缓存成功记录，返回布尔值 |
| `connect` | 可选的订阅 `text`、节点名称 `relay`、`exit`、`chinaDirect`、`followTimezone`、`bypass`、`system` 和 `apps` | 已通过检测的状态。内置浏览器模式含 `proxy`，系统模式含 `system` 和 `dns`。显式预期 IP 不匹配时返回错误 |
| `timezone` | `enabled` | 设置是否随出口调整系统时区，返回连接状态及可用的 `timezoneWarning` |
| `chromeLanguage` | `enabled` | 设置或还原 Chrome 英文语言，返回包含 `chromeLanguage` 的状态 |
| `recoverSettings` | 无 | 尝试恢复遗留的系统时区，返回状态及可用的 `timezoneWarning` |
| `verify` | 无 | 重新实测的连接状态。失败时，后续 `status` 显示 `unverified` 或 `failed` |
| `disconnect` | 无 | `disconnected`，必要时附上 `networkWarning` |

出口对象字段为 `protocol`（`socks5`、`http`、`https`，旧记录默认 `socks5`）、`name`、`server`、`port`、`username`、`password`、`expected`、`expires`。端口应使用整数。代理对象字段为 `port`、`username`、`password`。日期采用 `YYYY-MM-DD`。

## 验证

运行 `go test ./...` 检查解析与规则生成。设置 `WORKNOOK_TEST_MIHOMO` 为 Mihomo 可执行文件的绝对路径后重跑，可使用本机模拟 SOCKS5 中转、出口和 HTTPS 检测点验证实际代理链、回滚和断开。在 Windows 宿主接入后，还需用自己的浏览器控件验证代理认证、隔离的浏览环境，以及断开后恢复默认网络。

系统级测试使用官方内核的 `-t` 验证配置，并用模拟网络进程验证断开、宿主退出和无效替换。真实接管需分别在 Mac 和 Windows 上验证系统授权、两个应用的直连分流、DNS 接管、断开恢复以及连接中的网卡切换。 [Mihomo TUN 配置](https://wiki.metacubex.one/en/config/inbound/tun/)
