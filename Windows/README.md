# WorkNook for Windows

Windows x64 版当前版本为 WorkNook 1.24.2，基于 WorkNook 1.24.0。驾驶舱、待办看板、邮箱与网站账号关联、多级项目和资料树共用 [UI](../UI) 的界面、图标和交互脚本。操作流程参见[使用指南](../docs/guide.md)。

## 运行

完整解压 `WorkNook-win-x64.zip`，在解压目录里双击 `WorkNook.exe`。保留同目录下的 DLL、资源和语言包。程序自带 Chromium，无需安装 Node.js。当前本地构建没有 Windows 代码签名。

- 标题栏右上角依次是最小化、最大化或还原、关闭。双击标题栏可切换最大化和还原，拖动标题栏可移动窗口。关闭窗口后，应用保留在系统托盘。单击托盘图标或再次启动即可继续。右键托盘图标可检查更新或退出。
- 按 Ctrl+0 回到驾驶舱，Ctrl+1 至 Ctrl+4 依次切到邮箱、账号、项目和待办。Ctrl+N 新建，Ctrl+E 编辑，Ctrl+K 搜索，Ctrl+[ 和 Ctrl+] 切换条目，Ctrl+逗号打开设置。
- 按 Ctrl+6 打开[备忘录](../docs/memo-windows-handoff.md)。今日速记自动存草稿，Ctrl+Enter 提交。已有记录自动保存，Ctrl+S 可立即写入，Ctrl+Z 撤销，Ctrl+Shift+Z 重做。在类别下新建日志后，离开时会询问是否创建。空白日志可直接返回。双击普通附件可打开副本，也可以把副本拖到桌面或文件资源管理器。
- 在邮箱或项目网页中按 Ctrl+T 新建标签，Ctrl+L 编辑地址，Ctrl+W 关闭标签，F5 刷新。Ctrl+Q 完全退出。
- 从文件资源管理器拖入项目、子项目或待办资料区时移动原件，支持跨磁盘。按住 Ctrl 拖入可复制。在资料树中可拖动排序或跨项目、待办移动，拖出到资源管理器会创建副本。按 Ctrl+V 粘贴或从磁盘导入也会创建副本。
- 点「添加资料」→「从磁盘选择导入」直接打开系统文件选择器。可多选文件、文件夹或混合选择，使用窗口内的「选择所选文件或文件夹」按钮确认所选资料。返回待添加列表后统一确认，取消时原件不发生移动。资料列表按住 Ctrl 可多选，按 Delete 会要求确认后再移到回收站。

## 备忘录和智能识别

Ctrl+F 可搜索记录、图片和文件。文件库支持文件名和正文检索，结果会显示匹配片段和位置。已提交的新旧图片和支持的文件自动处理，复用已有结果。可本地解析的文件只存索引和位置，命中片段从原件读取。本机解析 PDF 文字层、Office 文档和文本文件。

「设置 → 智能识别 → 配置服务」可分别保存 PaddleOCR、硅基流动和可选的智谱凭据。启用后，已提交的待识别图片按内容发送至相应服务。已提交的 PDF 只会将没有可用文字的非空扫描页转为图片发送给 PaddleOCR。图片语义检索向硅基流动发送画面描述等信息及确认的查询词。文件页检索在本机完成。图像识别可能自动回退到按量计费的 Qwen3.5-35B-A3B。详见[识别流程与数据范围](../docs/memo-windows-handoff.md#智能识别)。

## 本机数据

程序将资料保存在 `%LOCALAPPDATA%\WorkNook`。移动程序文件夹不会移动数据。两端没有云同步，Windows 版不能直接解密 Mac 的钥匙串资料库。

| 路径 | 内容 |
| --- | --- |
| `Library\Library.nook` | 使用 AES-256-GCM 加密的账号、密码、项目、待办、浏览位置和排序。随机密钥由 Electron safeStorage 通过 Windows DPAPI 保护。 |
| `Library\Library.nook.memos\content-v2` | 明文的备忘录、草稿、最近删除、图片、识别结果、附件和导出位置。 |
| `Library\Library.nook.memos` | 未加密的图片向量库、文件索引及扫描页识别正文。识别凭据 `recognition-keys` 仍加密保存。 |
| `Library\Projects` | 按项目标识和项目名称隔离的普通文件。 |
| `Library\TodoMaterials` | 按待办标识保存的普通文件。 |
| `Partitions` | Chromium 为各邮箱、项目保存的独立网页环境。 |

同一 Windows 用户会话中的人可以打开应用查看密码。复制密码约 30 秒后会尝试根据系统剪贴板序列号清空仍未更改的当前剪贴板，Windows 剪贴板历史和其他工具可能保留副本。请保留系统备份和重要账号的其他恢复方式，单独复制加密文件无法在另一台计算机上还原。

**升级前请完全退出应用，同时备份 `Library.nook` 和整个 `Library.nook.memos` 目录。** 新版启动后可能在后台自动迁移旧资料并清理旧文件。能读取此目录或备份的人可以读取备忘录内容。回退时请使用升级前的配套备份。

## 平台差异

内置浏览器使用 Chromium。每个条目的标签共享一个持久环境，网站账号的网址在默认浏览器打开。仅在允许的 HTTPS 来源提供邮箱登录建议，选中建议后才会填入。网站可能限制内嵌登录，验证码和二次确认需要本人完成。Windows 预连接只使用站点来源，代理和网站可能在点击前看到连接。缓存、内存回收、输入框识别和网络恢复行为受 Chromium 影响，与 WebKit 有差异。

Gmail、Outlook、Microsoft 365、QQ 邮箱、iCloud 和部分自定义 HTTPS 邮箱支持自动换号。WorkNook 在确认进到收件箱或登录会话生效后，用同一标签中提交的手填账号更新邮箱。自定义邮箱可通过同源页面的退出入口确认会话，也可仅在登录后的 HTML `<head>` 中提供 `<meta name="worknook-mailbox-account" content="user@example.com">`，WorkNook 只检查标记是否存在。换号会更新账号、保留别名并清空旧密码。同一账号再次登录会保留密码。两步验证的二维码可从图片、截图剪贴板或拖入识别，也可在当前 2FA 中重新生成，处理在本机完成。

首次连接调度参考访问历史、同源估计耗时和最近访问时间，按批提交 Chromium 预连接，有限期刷新常用慢站。Windows 使用各条目独立持久会话，并按内存准备空白备用视图。系统低内存通知或低可用内存时暂停预热，严重不足时最多回收两个无输入、无表单提交、无媒体使用且长时间未显示的后台页面；切回时通过 Chromium 历史恢复。通过 Windows 网络地址、系统代理配置通知及系统唤醒更新连接提示。

打开邮箱或项目入口时，如果在收到网页响应前出现临时连接错误，前台会显示「正在重新连接，请稍候…」，依次等待约 4、10、25 秒后尝试重连。Gmail 内置入口重定向至同一站点的标准收件箱路径后仍可重试。请求超时仅自动重试一次。重试未成功、网络离线或遇到无法自动恢复的错误时，显示「无法打开网页」。可以随时使用地址栏刷新按钮手动重试。

启动时会在后台检查带 Windows 更新包的最新正式版，运行期间每天再查，网络失败约一小时后重试。回到前台会显示待处理的更新提醒，设置中也可手动检查。打包版可以点击「立即更新」，在同一个窗口查看下载和校验进度。应用使用 GitHub Release 提供的 SHA256 摘要校验更新包，安全解压并复查文件完整性，然后等待资料导入完成，退出、替换程序并重新启动。安装失败时会尝试恢复原版。开发模式提供 ZIP 下载。

更新检查会同时请求 GitHub API 和公开发布页，采用先完成的有效结果。GitHub API 限流期间只查询公开发布页。同一版本的自动提醒在本次运行中只显示一次，点「稍后」后下次完全退出并重新启动时仍会检查和提醒。

## 静态出口

从侧栏打开「静态出口」，也可以按 `Ctrl+5`。Windows x64 包内置 Mihomo 和国内分流数据。可独立添加订阅、保存静态 IP、导入 CSV 和迁移 Clash Verge 配置。资料保存在现有的加密资料库里。操作细节见[静态出口使用指南](../docs/guide.md#静态出口)。

首次使用时在应用设置中安装「网络服务」，安装或更新服务时由 Windows UAC 请求一次授权。服务使用 Program Files 中受管理员保护的 WorkNook 组件和校验过的 Mihomo，授权的 Windows 用户可按需启动服务。此后「开始连接」使用系统级 TUN，无需重复 UAC 授权。关窗到托盘会保持当前连接，退出或安装更新时会清理连接并恢复时区。启动后需要手动连接。

本次升级包含网络服务变更。若设置页提示「更新网络服务」，完成更新后再测试连接和优先断开。预加载只在当前服务会话内有效。修改订阅、账号、静态 IP 或直连规则后会重新校验。后台准备失败时仍可按需启动服务。

[Mac 原生源码逐文件对照记录](parity.md)列出了对应实现和平台差异。

## 构建和验证

在 Windows x64 使用 Node.js 22.12 和 Go 1.24 或更新版本，并使用系统 .NET Framework 4.x 的 C# 编译器构建原生资料选择器。Go 可通过 PATH 查找，也可用 `WORKNOOK_GO` 指定 `go.exe`。仓库根目录运行以下 PowerShell 命令。

```powershell
node --test Tests/*.mjs
Set-Location Windows
npm.cmd ci --include=optional
npm.cmd start
```

开发版与本地打包版共用正式数据目录。只验证代码时请使用独立的测试命令。

```powershell
npm.cmd test
npm.cmd run build
.\node_modules\.bin\electron.cmd tests/memo-packaged.cjs
.\node_modules\.bin\electron.cmd tests/smoke.cjs --packaged --login
.\node_modules\.bin\electron.cmd tests/static-exit.cjs
```

默认构建输出为 `.build/WorkNook-win-x64/WorkNook.exe` 和同级 ZIP。日常更新先确认正在使用的程序路径，使用 `node build.mjs --output-name=现有目录名` 覆盖该目录和同名 ZIP。构建时从共享界面、登录脚本和 Swift 中的保持登录及 Outlook 规则生成 Windows 资源，编译原生文件选择器及静态出口组件，再将应用和本地二维码引擎打包进 `resources/app.asar`。保留 `resources/MaterialPicker.exe` 和 `resources/static-exit/`。静态出口目录包含 Go 组件、经校验的 Mihomo 本地构建、分流数据、许可证及源码链接。

Windows x64 的 Mihomo 使用 Go 1.27.5、Mihomo v1.19.35 和 sing-tun v0.4.30。构建脚本会选用固定工具链，首次构建需要下载缺少的 Go 模块。Windows 补丁见 `tun-core-build.mjs`、`tun-idle.go.in` 和 `tun-channel.go.in`。构建和服务安装均校验内核 SHA-256。切换路由时只复用本次会话创建的网卡，停用时结束数据包会话、移除路由并清空该网卡的地址和 DNS。

点击连接后，内核可在启用虚拟网卡的同时准备所选线路的 TCP 出口检测连接。预留的连接仅匹配同一代理及目标主机，最多保留 6 秒，使用一次后移除。切换系统路由后仍通过 TUN 实际验证 TLS、出口 IP 和随机域名的系统 DNS 结果。

真实网卡测试会临时切换系统路由，测试期间其他外网流量会中断。取得用户同意并关闭其他 VPN 和正在运行的 WorkNook 后，将 `WORKNOOK_TEST_NETWORK_SERVICE` 设为匹配已安装版本的 `WorkNookStaticExit.exe` 绝对路径，`WORKNOOK_TEST_LOCAL_TUN` 分别设为 `cold` 和 `warm`，在 StaticExit 中运行 `go test -run TestWindowsLocalTunnelTiming -v -count=1`。测试通过本机 SOCKS 和临时 HTTPS 服务验证实测路径，检查网卡复用以及断开后原路由和 DNS 的恢复。

静态出口测试使用临时资料库和模拟服务回包，覆盖安装与更新状态、CSV 加密入库、旧版资料兼容以及系统出口和 DNS 验证。真实系统接管可在已安装网络服务和具备测试出口的机器上检查首次安装 UAC、后续免 UAC 连接、DNS、第三方应用流量、`.exe` 直连、断开或退出后的时区和路由恢复。在 `StaticExit/` 中运行 `go test ./...` 可测试共享后端，设置 `WORKNOOK_TEST_MIHOMO` 为构建产物中 `mihomo.exe` 的绝对路径可运行真实内核用例。

已安装网络服务且未连接时，以普通用户身份设置 `WORKNOOK_TEST_NETWORK_SERVICE` 为当前安装版本对应的打包 `WorkNookStaticExit.exe` 的绝对路径，再运行 `go test -run TestWindowsInstalledServiceReconnect -count=1`，可验证重复建立和关闭网络服务会话无需管理员权限，也无需订阅或出口账号。

在 `StaticExit/` 中运行 `go test -run '^$' -bench BenchmarkWindows -benchtime=1x -count=5` 可分别测量系统网卡、DNS 和默认路由读取，以及 256 个节点的并发调度。设置 `WORKNOOK_TEST_MIHOMO` 后还会测量真实内核冷启动并通过同一本机模拟代理测试 256 个节点的总耗时。这些基准不修改系统路由，不读取订阅，无法代表真实公网线路的完整连接时间。

### 静态出口性能验收

在仓库根目录运行 `node --test Tests/*.mjs Windows/tests/static-exit-priority.test.cjs`。在 `StaticExit/` 中使用 Go 1.25 或更新版本运行 `go test -run '^TestAdaptiveProbeReplay$' -count=21 -v`。虚拟时钟回放覆盖同主机拥塞、主站中断、双站无响应和慢握手，记录整批耗时、峰值并发及漏测数。回放不加载网卡驱动。验证 HTTP 204 时使用打包的 Windows 内核，它包含随请求取消和拒绝非预期状态码的补丁。

Windows 测试窗口可通过 `performance.getEntriesByType('measure').filter(row=>row.name.startsWith('worknook.exit.'))` 查看本次窗口的操作耗时。每个名称最多保留 64 条，单位为毫秒。名称不含节点、地址或账号。后端的 `network-checks.json` 仅供本机排查，计时从后端收到请求开始。

| 项目 | 窗口计时名称（省略 `worknook.exit.`） | 核对方法 |
| --- | --- | --- |
| 连接 | `connect.verified`、`selectRelay.verified` | 分开比较冷启动、预热命中、自动选点和在线换线。另计失败、取消和重试。查看后端的 WarmHit、FastRelay、PrepareMS、RouteMS、DNSMS、TCPMS、TLSMS、FirstByteMS 和 VerifyMS。并发阶段不可直接相加。 |
| 断开 | `stop.ui`、`stop.acknowledged`、`stop.confirmed` | 分别表示界面更新、服务确认停转、管理端确认网络释放。用持续传输的模拟流量额外核对最后一个转发包。核对断开后默认路由、DNS、时区和外网访问。 |
| 测全部节点 | `batch.first`、`batch.90`、`batch.complete` | 记录首条进度、90% 节点有首轮结果、整批结束。分别统计成功、失败、超时、未确认。 |

在相同 Windows 设备、订阅、网络、缓存状态和选点模式下交替运行新旧版本。旧版没有窗口计时时，用同一套界面自动化记录两个版本的点击和完成时间。分场景报告中位数和 P95。连接目标要求同场景旧版中位数除以新版中位数达到 20。断开目标为 P95 界面响应 50 毫秒内、实际停转 300 毫秒内、正常网络恢复确认 1 秒内。全量测速目标为 256 个混合节点的中位数缩短至少 30%，P95 不回退，已知样本无误判。

#### 调度回放结果

以分支提交 `4b9526a` 为旧版，两版各回放 51 轮。以下时间来自 Go 虚拟时钟，排除了内核启动、界面、网卡和公网连接时间。混合场景包含 160 个正常节点、32 个仅备用站可用的节点、32 个首站需 4.2 秒的慢节点和 32 个双站无响应的节点。

| 256 个不同主机 | 旧版整批中位数 | 新版整批中位数 | 新版测通数 |
| --- | ---: | ---: | ---: |
| 混合场景 | 10.10 秒 | 6.25 秒 | 224 |
| 首站失联，备用站 80 毫秒 | 20.00 秒 | 1.51 秒 | 256 |
| 首站 100 毫秒 | 0.40 秒 | 0.30 秒 | 256 |
| 两站均无响应 | 20.00 秒 | 20.00 秒 | 0，均未确认 |

混合场景 P95 从 10.10 秒降到 9.75 秒。旧版漏测可用节点的中位数为 21，新版 51 轮都找全了 224 个可用节点，未把失联节点判为可用。此回放只用于评估调度和结果分类。

### 打包

可直接运行 `node build.mjs --output-name=WorkNook-win-x64-<名称>` 创建独立输出目录。`--verification` 构建独立验收 EXE，启动后生成三条示例项目、导入来源和拖出目标，数据均位于新建的系统临时目录。正式 EXE 也可通过 `--verify-materials` 使用相同的独立验收模式。

运行 `npm.cmd run build:release` 生成发布 ZIP。正式构建默认使用带版本号的输出目录，也可通过 `-- --output-name=WorkNook-win-x64-<名称>` 指定。

如需为 Windows 发布包签名，可通过 `WORKNOOK_SIGNING_CERT_THUMBPRINT` 配置已有的代码签名证书，并可设置 `WORKNOOK_SIGNTOOL`、`WORKNOOK_TIMESTAMP_URL`。签名构建会签署 EXE、辅助程序以及文件目录 `WorkNook.cat`，并校验结果。签名私钥留在本机的签名设备中。应用内安装更新使用 GitHub 提供的 ZIP 摘要。普通本地构建仍可使用 `npm.cmd run build`。

测试使用临时目录、模拟数据和本机网页。附加的 `--login` 用测试分区内的模拟 HTTPS 表单验证建议、填充和邮箱换号，测试窗口会短暂获得焦点。测试会故意访问受限端口及断连的本机端点验证失败页，控制台可见 `ERR_UNSAFE_PORT` 和 `ERR_EMPTY_RESPONSE`。检查截图位于 `.build/windows-*.png`。真实邮箱的验证码、多因素认证、资源管理器最终拖放及签名发布需另行验证。
