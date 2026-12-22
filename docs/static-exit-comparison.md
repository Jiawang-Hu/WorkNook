# WorkNook 静态出口与独立版 0.3.21 源码对照

比对基准为本机安装的「静态出口管理器独立版」0.3.21（构建 26）及本地检出的同版源码。安装包与检出目录的 `backend.py` SHA-256 一致。覆盖上游 Git 跟踪的全部 47 个文件，按入口、配置、持久化和实际执行路径对应到 WorkNook 当前工作区。行号指固定版本的上游文件。第三方库按依赖和用途对照，二进制按版本或摘要核对。[上游固定版本](https://github.com/zhilideng/static-exit-manager/tree/16a61e77b8ecf0d8e28893ad2c74f91bd96654cb)

## 外部 Chrome 与系统出口

原版的连接入口固定使用系统 TUN。WorkNook 旧版默认把 HTTP CONNECT 代理交给内置 WebKit，验证通过只能说明该代理的出口正确。外部 Chrome 继续使用系统路由。节点延迟只反映中转可用性，也不能证明 Chrome 的流量经过该出口。

macOS 连接、切换和恢复旧配置时统一走系统 TUN。原生桥接层也强制使用系统连接，校验 TUN 和 DNS 状态。不再向 WebKit 单独注入代理。发现其他 utun 已接管时拒绝叠加。Chrome 或目标域名被列入直连白名单时仍遵守用户规则。

## 0.3.21 连接概览与系统检测

- `App.swift` 第 1308–1510 行对应 `UI/static-exit.js`、`UI/static-exit.css` 和 `Sources/StaticExit.swift`。Mac 顶栏只有刷新、检查更新和原生设置菜单。未安装服务时单独显示安装提示。安装后仅在断开时可重新安装。更新和发布记录对应 WorkNook 自身。
- `backend.py` 第 1330–1350、1488–1526、1677–1754 行对应 `StaticExit/system_probe_darwin.go`、`verification.go` 和 `tun_manager.go`。旧版 WorkNook 的系统检测首批只用域名，并强制每个站点都先解析到本次虚拟网段。缓存的地址可能导致所有请求都未发出。旧错误能定位到公网检测阶段，无法单凭该提示确定具体失败原因。
- 当前 Mac 版通过系统 `/usr/bin/curl` 禁用环境代理和用户配置，校验 HTTPS 证书。IPv4 首批并发请求 `1.1.1.1` 和 `1.0.0.1` 的 Cloudflare trace，系统出口验证在 120 毫秒后仍无结果或首批均可重试时补发 ipify 与 icanhazip。单次上限 10 秒，系统校验总预算 25 秒。随机域名的 DNS 检测与出口验证并行，按需在开始后 0、40、400 毫秒发起，单次最多 3 秒。各轮使用独立队列，每个请求使用新名称，过期结果无法验证其他请求。连接前后通过 macOS 路由套接字核对实际接口，查询失败时回退到系统 route 命令。每次重新核对预期出口。热切换和重新检测复用同一条验证路径。
- 当前 macOS 构建使用 WebKit、常驻 Python 后端和 Swift 网络服务。网络服务保留 WorkNook 自己的标识，使用 `utun78` 和 `198.18.0.0/16`。服务在本机确认内核状态和中转选择，Python 后端验证实时出口与 DNS。

## 测速失败的复现与修复

在同一台 Mac 上运行独立版的 `offline_node_delays` 和两版 WorkNook 的 `subscription → startLatency → latencyResult`。32 个模拟节点仅连接本机，其中 24 个使用同一自签名 HTTPS 代理并明确声明 `skip-cert-verify: true`，另外 8 个使用 HTTP。代理接收发往 Cloudflare 检测地址的 CONNECT，在本机返回 HTTP 204。

| 测试 | 独立版 0.3.21 | 修复前 WorkNook | 修复后 WorkNook |
| --- | ---: | ---: | ---: |
| 全部 32 个节点 | 32/32 | 8/32 | 32/32 |
| 单测其中一个 HTTPS 节点 | 未单测 | 0/1 | 1/1 |

- **已复现的差异**　上游 `backend.py` 第 729–804 行保留节点的证书选项，`NetworkPolicy.swift` 第 222 行将其限定为布尔值。WorkNook 之前在导入时删除此项，导致这 24 个节点在 TLS 握手时失败。修复后按节点保留显式布尔设置，测速和系统模式使用同一份设置。独立的反例测试确认，未声明该选项的节点仍拒绝同一张自签名证书。旧缓存无法还原已删除的字段，未连接时会自动重新获取选中的旧版链接订阅。下载失败或选中节点消失时保留原记录，提示手动更新。本地订阅需重新选择原 YAML。
- **另一个可能原因**　原版离线测速绑定物理网卡，使用直连 DoH 解析中转域名。旧版 WorkNook 依赖系统路由与 DNS，已有 TUN 时可能拿到虚拟地址。修复后 macOS 测速按当前物理网卡、`redir-host` 和 `https://223.5.5.5/dns-query#DIRECT` 配置，禁用临时内核的 TUN。无法定位物理网卡时返回整批错误。上表只覆盖回环 IP。后续隔离对照中，部分超时发生在域名已有解析结果之后。
- **界面与缓存**　后台正测全量时，手动「测当前节点」会抢占全量任务。新结果区分超时和失败，旧版测速缓存失效。两边目标均为 `http://cp.cloudflare.com/generate_204`，单节点 5 秒，每批最多 256 个。独立版并发上限为 16，当前 WorkNook macOS 版为 128。出口验证经过完整代理链，节点测速单独检查中转，二者可能出现不同结果。
- **在线与离线路径**　macOS 已连接时核对完整订阅内容，通过运行内核的私有 Unix socket 测量已加载的节点。第 6 版网络服务通过系统 libcurl 同时调度多个请求。服务明确支持进度通知时，应用使用 `start_node_delays` 获取分批结果。早期服务继续使用 `node_delays` 获取整批结果。两种请求都只允许测试当前订阅中的中转节点。未连接时使用临时内核，Python 通过单个事件循环访问私有套接字。两条路径都无需为每个节点启动 curl 进程。Windows 仍走临时内核的回环端口和随机令牌。

### 同一批节点集中超时

独立版 0.3.21 自带 Mihomo v1.19.33，WorkNook 自带 v1.19.35。用同一份订阅缓存、同一物理网卡和独立临时内核交叉测速，两种版本都出现过部分失败。保留系统现有连接，不启用第二个 TUN。订阅中的多个中转域名共用地址池，短时失败可能同时影响一批节点。对照能确认旧调度把单次失败直接保存为最终结果，无法据此断定运营商、线路或哪个地址发生故障。

`StaticExit/latency.go` 保留原版的检测目标、5 秒单次时限和 Mihomo 多地址拨号。不同之处如下。

- 以 55 毫秒间隔启动探测，普通批次最多 8 个同时进行。大批次按数量扩展到最多 16 个，以覆盖 256 个节点。
- 仅复测本批失败项，最多两轮，分别最多并发 4 和 2 个，合计另限 13 秒。保留本批成功项，不使用上一批缓存填补失败。切换或取消会停止并回收旧任务。
- 旧版已经安装的服务在连接中只支持单测和全测。至多 32 个节点时可补测一次，仅缺一个时单测，否则再跑一批并按名称只合并失败项。不需要重新安装服务。离线测速由应用自己的内核执行。
- 诊断只在各协议的本机计数中增加复测数量和复测成功数量。`StaticExit/latency_test.go` 覆盖集中超时、永久故障、取消、缓存和旧服务。回环故障注入测试让前 14 个请求超时，原版与旧版均成功 2/16，新调度在后续请求恢复后成功 16/16。

## 后端操作对照

上游 `backend.py` 共 2,748 行，`dispatch` 提供 29 个操作。下表覆盖全部操作及其辅助函数。Go 文件均在 [StaticExit](../StaticExit) 下，页面操作均在 [static-exit.js](../UI/static-exit.js) 中。

| 上游区域与操作 | WorkNook 实现 | 差异和影响 |
| --- | --- | --- |
| 1–144、519–634、2393–2424、2664–2748 · `status` | `main.go`、`engine.go`、`local_settings.go`、`Sources/StaticExit.swift` | 独立版按请求启动 Python，文件锁协调并发。WorkNook 保持 Go 子进程，串行处理 JSON 行，异步收集测速、归属地和网页检查。页面隐藏后继续调度，界面操作和后台请求在原生桥接层排队。 |
| 145–348 · `exit_location` | `location.go`、`deferred.go` | 两边都查询 ipinfo.io 和 ipwho.is，缓存 7 天，旧地点最多保留 30 天。两边均以 ipinfo.io 为主，同国且坐标距离不超过 150 公里时采用第二来源的中文地名。WorkNook 在界面补译常见美国州名和机房城市。 |
| 349–416 · `set_sync_timezone` | `timezone.go`、`platform_darwin.go`、`platform_windows.go` | 独立版交给已安装的网络服务。WorkNook 的 macOS 网络服务同样负责时区写入。应用记录原值、待写入值和应用值，恢复时检查用户是否已手动改过。保留系统自动时区偏好。 |
| 417–518 · `set_browser_language` | `chrome.go`、`platform_darwin.go`、`StaticExitBridge` | 独立版调用 AppleScript，必要时发送 SIGTERM。本次在 macOS 通过 AppKit 请求正常退出，最多等 20 秒，再修改语言并用原应用路径请求恢复上次会话。未运行则下次启动生效，写入失败也尝试重开。多个实例或退出受阻时会提示。WorkNook 处理 Default 与 Profile 资料，并保留原 AppleLanguages 及用户之后手改的字段。 |
| 635–719 · `list`、`save`、`delete`、`import` | `import.go`、`mergeExitCSV`、`writeStaticExit`、`Sources/Vault.swift` | 均按地址、端口、用户名匹配 CSV。独立版逐项保存并使用钥匙串存出口密码。WorkNook 整批校验后写加密资料库，另支持 expected 列、日期规范化和最多 1,000 行。 |
| 720–818、1956–2300 · `add_subscription`、`import_subscription`、`update_subscription`、`refresh_subscription_usage`、`delete_subscription` | `import.go`、`subscription_validation.go`、`updateExitUsage` | 同样支持 YAML、HTTP(S)、响应头命名与用量。下载超时 25 秒，使用同一 User-Agent，WorkNook 限制降级跳转。原版保存信息节点但隐藏它们，WorkNook 导入时即过滤。WorkNook 额外接受 SSR 和部分插件，WireGuard 仅限非系统模式。 |
| 819–1074、2481–2509 · `node_delays` | `latency.go`、`startExitLatency`、`readExitStatus` | 上述测速差异。独立版缓存每个名称和测试时间，WorkNook 用订阅及节点摘要隔离，悬停可查看选中节点的测试时间。应用运行时约每 10 分钟测一次，切到其他页面也会继续。 |
| 1075–1158、1897–1934 · `prewarm` | `subscription_validation.go`、`geodata.go`、`tun_worker.go` | 原版预热候选配置并跟踪内核和地理数据文件变化。WorkNook 缓存规范化订阅与内核内容的校验摘要，复制分流数据时校验，系统连接前重验完整配置。macOS 断开时后台预检候选配置，首次连接缺少缓存时应用和服务可并行校验。服务仅复用同一进程、同一规范化配置和未变资源的成功校验，每次仍检查策略。支持预热的服务还会在无节点、无 TUN、无 DNS、无代理端口的空内核中预载分流数据，待机约 90 秒。用户发起连接后才会通过私有套接字加载已校验的配置。 |
| 1159–1317、1879–1896 · `set_global_static`、`set_whitelist` | `engine.go`、`tun_config.go`、`normalizeExitBypass` | 两边都有局域网直连、国内分流和应用白名单。原版保留整份节点列表和选择组。WorkNook 用内部别名加载可用中转列表并指定当前中转，支持仅静态 IP，系统模式才按进程分流，macOS 已移除检测进程专用的强制出口规则，系统检测与普通应用使用同一套分流规则。 |
| 1318–1768、2425–2480、2510–2529 · `verify`、`deferred_checks` | `verification.go`、`tun_manager.go`、`deferred.go` | 两边都有多站检测、预期 IP 比对及 TUN DNS 校验。独立版在连接后补测本地代理和 Google，并保存限量诊断。WorkNook 的 macOS 系统模式在后台并行复核混合端口出口和 Google HTTPS，切换或断开时取消旧任务。diagnostics.go 在本机最多保留 64 条分类结果和计数，排除节点名称、地址和凭据。 |
| 1769–1878、1935–1955、2530–2564 · `start`、`switch`、`select_subscription`、`stop`、`restore` | `engine.go`、`tun_manager.go`、`applyExitSelection`、`restoreExitConfiguration` | 原版以 pending.json、配置备份和服务热加载处理事务。WorkNook 在加密资料库中先记下切换前的选择和连接状态，复核出口后再提交新选择和订阅快照。macOS 服务只接受一个选中节点，按已校验的订阅生成固定选择组。仅更换该组内的中转时在私有套接字上直接选择，其他配置变化仍走热加载。验证失败尝试回退。异常中断后保留恢复入口，可恢复或停止并清除记录。 |
| 2301–2392 · `migrate`、`import_current` | `migration.go`、`importVerge`、`importCurrent` | 独立版读取约定的 Clash Verge 路径，也能载入自己的 active.json。WorkNook 由用户选择目录，只迁移订阅与清单中保存的中转节点。静态 IP 库可单独选择 active.json 导入静态 IP。 |
| 2565–2663 · `check_update`、`download_update` | `Sources/UpdateReminder.swift`、`Sources/UpdateInstall.swift` | 静态出口页调用 WorkNook 整体更新。发布仓库、安装包、版本号和签名身份均由宿主管理。 |

## 界面、系统服务和打包

| 上游文件 | 对应实现与用户可见差异 |
| --- | --- |
| `App.swift` 1–258 | 命令行钥匙串、服务调用、模型与 Python 桥由 WorkNook 的 `KeyService/`、`Sources/Vault.swift`、`Sources/StaticExit.swift` 和 `StaticExit/main.go` 分担。 |
| `App.swift` 259–773 | SwiftUI Model 的选择、测速、用量、验证和更新调度移到 `UI/static-exit.js` 与 Go 管理器。页面草稿与已保存的默认选择独立。 |
| `App.swift` 774–2008 | SwiftUI 面板、原生节点菜单、订阅及白名单表单对应 `UI/static-exit.js`、`UI/static-exit.css`、`UI/static-exit-globe.png` 和 `UI/icons.js`。WebKit 使用下拉框、文件选择回调、筛选和批量清理。 |
| `App.swift` 2009–2047 | WorkNook 通过 `Sources/main.swift`、`UI/index.html`、`UI/app.js` 接入侧栏、窗口、菜单和退出流程。连接状态改变后通知内置浏览器重新检查网络。 |
| `ServiceClient.swift`、`ServiceProtocol.swift`、`service-scripts/install.sh` | 上游部署 LaunchDaemon、校验客户端和服务签名、经 XPC 发送请求。WorkNook 的 NetworkService 和 Sources/NetworkService.swift 以独立名称安装 LaunchDaemon，校验安装用户及双方签名。服务只接受启动固定工作进程、设置时区与查询状态。Go 会话仍使用临时证书和令牌通信。macOS 平时连接、断开及恢复时区无需再次授权。Windows 保持 UAC 流程。 |
| 平台适配（上游仅 macOS） | WorkNook 的 `process_windows.go` 隐藏内核控制台，`process_other.go` 使用默认子进程行为。`platform_other.go` 和 `tun_other.go` 在 macOS、Windows 以外的平台返回系统设置或 TUN 不支持的提示。 |
| `Helper.swift`、`NetworkPolicy.swift` | 上游服务热加载、关闭旧连接，使用 utun78 和 198.18.0.1/16。WorkNook 的 `tun_config.go`、`tun_manager.go`、`tun_worker.go` 重建受限配置，使用动态 utun 和 198.19.0.1/16，断开后复核路由与 DNS。macOS 同模式切换通过 controller.go 热加载并保留端口，分流规则变化时尝试清理旧连接。Windows 沿用重新启动内核流程。 |
| `build.sh`、`make_dmg.sh`、`make_icon.swift`、`service-scripts/update.sh` | 上游打包 Swift、Python、PyYAML、服务和 DMG。WorkNook 使用 `build.sh`、`Icon.swift`、`Info.plist` 和原生更新安装逻辑，签名并打包 Go 与 WebKit 界面。 |
| `vendor/manifest.json`、`vendor/mihomo.gz`、`vendor/LICENSE-mihomo`、`vendor/geodata/` 两个文件 | 上游 Mihomo v1.19.33，WorkNook v1.19.35。两份安装包的 Country.mmdb 和 geosite.dat 分别具有相同 SHA-256。WorkNook 构建脚本固定版本和摘要并打包许可证。 |
| `vendor/pylib/LICENSE-pyyaml` 及 `vendor/pylib/yaml/` 全部 17 个 Python 文件 | 解析器从 PyYAML 换为 `go.yaml.in/yaml/v3` v3.0.4，见 `go.mod`、`go.sum`。导入后只保存节点，标量类型与异常文档的接受范围可能不同。 |
| `.gitignore`、`README.md`、`README.en.md`、`安装说明.txt`、`Assets/` 两个图标文件、`docs/screenshot.png` | 对应宿主的忽略规则、图标生成、README、使用指南及 Windows 接入说明。独立版的截图和安装说明描述独立服务。 |

## 测试覆盖

| 原版测试和工具 | WorkNook 对应检查与缺口 |
| --- | --- |
| `test_backend.py` 108 项 | `engine_test.go`、`subscription_test.go`、`local_settings_test.go`、`Tests/static-exit-subscription.mjs`、`Tests/Smoke.swift` 涵盖导入、回滚、设置和界面。事务中断通过加密资料库的 pending 字段模拟并验证恢复。分别测试安装取消、服务复用和浏览器模式。未执行需要管理员授权的服务注册。 |
| `test_connection_parallel.py` 37 项、`measure_connection.py` | `verification_test.go`、`engine_test.go`、`tun_test.go` 覆盖并发验证、取消、断开和回滚。未运行上游会实际接管网络的连接计时脚本。 |
| `test_exit_location.py` 16 项、`test_validation_cache.py` 16 项 | `verification_test.go`、`subscription_test.go` 覆盖地点一致性、过期、摘要与失效。校验对象和文件锁机制存在上述差异。 |
| `test_policy.swift` | `tun_test.go`、`engine_test.go` 检查配置、模拟进程及真实内核解析。未执行读取本机订阅的可选测试。 |

自动测试使用模拟资料和真实 Mihomo。通过本机代理测试入口验证代理链、热切换和验证失败回退。系统模式用真实内核校验配置，并通过模拟控制器验证工作进程复用、热加载拒绝后的回退及已连接测速。独立模拟应用验证了 macOS Chrome 正常退出、开关双向重启、原本关闭和设置失败后重开。本轮只构建并隔离测试，未安装 LaunchDaemon，未操作真实 Chrome 标签页，未接管系统 TUN，Windows 仅交叉编译验证。实际订阅的检查结果留在本机。
