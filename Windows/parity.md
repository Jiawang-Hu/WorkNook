# macOS 原生源码逐文件对照

对照基准为 2026 年 12 月 20 日拉取的 `origin/main`，提交 `ed6114836a0cd57a18d4c8bf37a0d6d00e55fd08`（1.24.0）。Windows 的驾驶舱、待办、项目层级、账号与邮箱关系、标签、筛选、表单、TOTP 计算及界面样式使用同一份 `UI/` 源码。Windows 构建仅转换平台按键、原生桥接和窗口控件；资料通知兼容两端原生返回值。

## 邮箱、网页和网络

| macOS 文件 | Windows 对应实现 | 对照结论 |
| --- | --- | --- |
| `Sources/MailIdentity.swift` | `policy.cjs`, `browser.cjs`, `UI/app.js` | 同一标签页登录后确认完整地址，换号时清除旧密码。Windows 增加 QQ 和 Gmail 账号栏、Microsoft 365 官方收件箱跳转域名、Apple 的 iCloud Mail 会话及同源自定义 HTTPS 邮箱账号识别。微软生成的内部标识跳过账号识别。 |
| `Sources/MailLocation.swift` | `policy.cjs`, `browser.cjs` | 恢复受认可的收件箱位置，失败后使用入口；额外标签和主标签的保存位置按实际选中页回退。 |
| `Sources/LoginDestination.swift` | `policy.cjs` | 校验 HTTPS 来源、服务商、端口及嵌入框来源，填充时重新检查。网站账号按共享界面当前流程在外部浏览器打开。 |
| `Sources/LoginSuggestions.swift` | `browser.cjs`, `mail-preload.js`, `suggestion.html`, `suggestion.cjs` | 紧贴输入框的无激活建议窗口、键盘和鼠标选择、旧邮箱添加并保存填充、管理账号密码。 |
| `Sources/RememberLogin.swift` | `prepare.mjs`, `mail-preload.js`, `browser.cjs` | 复用原脚本，在许可的主文档上执行保持登录选择，尊重手动更改。 |
| `Sources/OutlookAdRules.swift` | `prepare.mjs`, `browser.cjs`, `mail-preload.js` | 复用页面隐藏规则，Chromium 请求过滤限定在 Outlook 邮箱。 |
| `Sources/BrowserPage.swift` | `browser.cjs` | 主标签与额外标签、启动恢复、Outlook 登录入口与慢速重试入口、进程退出后的原条目恢复。 |
| `Sources/BrowserView.swift` | `browser.cjs`, `page-preload.cjs`, `mail-preload.js` | 入口请求超时与重试、主文档提交、表单请求边界、新窗口导航、页面编辑和媒体状态保护；Chromium 历史恢复。 |
| `Sources/BrowserFailureView.swift` | `renderer.js`, `windows.css`, `browser.cjs` | 等待重连、失败提示、手动刷新、外部打开和从页面上方返回触发恢复。 |
| `Sources/NetworkChanges.swift` | `browser.cjs`, `NetworkWatcher.cs` | 联网状态、Windows 网络地址和系统代理配置变化通知、Chromium 代理重新解析及系统唤醒。内部代理节点地址不变时仍可通过前台返回或定时重试恢复。 |
| `Sources/BrowserPreconnect.swift` | `connections.cjs`, `browser.cjs` | 访问耗时与优先级、批次、有限期预连接、慢站维护、同源历史参考，使用 Chromium `Session.preconnect`。 |
| `Sources/BrowserPool.swift` | `browser.cjs`, `NetworkWatcher.cs` | 按内存分配空白备用视图，Windows 内存资源通知和可用内存检测触发暂停或回收，严重不足时回收符合条件的空闲页面。 |
| `Sources/BrowserEnvironments.swift` | `browser.cjs`, `vault.cjs` | 同一条目的标签复用独立持久会话，删除条目清理其会话。Windows 保留既有逐条目分区；Mac 的跨不同站点会话池分配属于 WebKit 的优化。 |
| `Sources/BrowserData.swift` | `browser.cjs` | 退休条目的标签、浏览数据及缓存清理；Mac 旧 Chromium/WebKit 资料目录迁移没有 Windows 前身。 |

## 资料管理与本地存储

| macOS 文件 | Windows 对应实现 | 对照结论 |
| --- | --- | --- |
| `Sources/ProjectDirectory.swift` | `materials.cjs` | 稳定项目 ID 对应资料目录，重名隔离、改名、保存失败回退。沿用现有 Windows UUID 外层目录布局。 |
| `Sources/ProjectFiles.swift` | `materials.cjs` | 复制、同盘及跨盘移动、原件身份检查、混合批次、冲突命名、递归保护、排序、部分失败时回退，旧文件兼容。macOS 专有的 Finder bookmark 不属于 Windows 资料格式。 |
| `Sources/ProjectFileActions.swift` | `materials.cjs`, `main.cjs`, `preload.cjs`, `renderer.js`, `MaterialPicker.cs` | 原生文件选择、多文件和文件夹混合选择、拖入、粘贴、批量暂存确认、资料树动作及回收站。 |
| `Sources/MaterialDragSource.swift` | `renderer.js`, `main.cjs`, `materials.cjs` | 资料列表多选拖出、资料树内部拖动和离开窗口时交给原生文件拖放。 |
| `Sources/MaterialMenu.swift` | `materials.cjs`, `MaterialPicker.cs`, `ShellAssociations.cs` | 打开、打开方式子菜单、所选文件注册应用交集、默认应用优先、其他应用、资源管理器多选定位及 Microsoft Store 搜索。使用 Windows 文件关联处理器，支持所选应用打开文件。 |
| `Sources/AuthenticatorQR.swift` | `authenticator.cjs`, `main.cjs` | 本地二维码生成、选择图片、粘贴截图、拖入识别、多个二维码和图片大小限制。 |
| `Sources/Vault.swift` | `vault.cjs`, `materials.cjs` | AES-256-GCM 认证加密、读取失败保护、原子保存、目录变更及历史数据兼容；Windows 采用 DPAPI 封装密钥。 |
| `KeyService/Protocol.swift` | `vault.cjs`, Electron safeStorage | Windows 使用用户会话级 DPAPI；macOS 独立 XPC 服务、固定签名和旧钥匙串迁移属于 macOS 安全架构。 |
| `KeyService/main.swift` | `vault.cjs`, Electron safeStorage | 同上。现有 Windows 资料库格式延续。 |

## 窗口和软件发布

| macOS 文件 | Windows 对应实现 | 对照结论 |
| --- | --- | --- |
| `Sources/WorkspaceWindow.swift` | `main.cjs`, `browser.cjs`, `renderer.js` | 原生窗口、关闭后托盘保留、重开、快捷键、网页和本地视图焦点、建议菜单不抢占输入焦点。 |
| `Sources/main.swift` | `main.cjs`, `browser.cjs`, `materials.cjs`, `authenticator.cjs`, `connections.cjs` | 逐项核对共享界面所有原生请求及事件，补齐二维码、资料、登录填充、网页调度、切换、清理和退出保存；Windows 使用 Electron IPC。 |
| `Sources/UpdateReminder.swift` | `main.cjs` | 自动与手动版本检查、前台提醒、稍后忽略、失败后重试；识别 Windows 更新包状态。 |
| `Sources/UpdateInstall.swift` | `main.cjs`, `update.cjs`, `UpdateInstaller.cs`, `update-progress.html`, `build.mjs` | 发行资源摘要校验、签名发布目录验证、安全解压、进度与取消、等待资料操作完成、替换安装及重启、失败恢复。实际发行需要已有 Windows 签名证书和带 SHA256 摘要的 Windows ZIP，当前本地构建未签名。 |
| `Icon.swift`, `Info.plist`, `KeyService/Info.plist`, `build.sh` | `prepare.mjs`, `build.mjs`, `package.json` | 复用品牌图标生成 ICO、打包 Chromium、原生辅助程序及本地资源。Windows 支持配置已有签名证书的 EXE 和 SHA256 文件目录，采用 EXE/ZIP 格式。 |

## 验证边界

此前共享界面与 Windows 回归测试使用模拟资料、测试分区和本机网页。本轮实际启动独立的 `WorkNook 资料验收` EXE，电脑控制工具仍将测试窗口归入 Codex 进程，无法自动操作跨应用鼠标拖放。按照用户最新要求停止进一步测试，由用户验收原生混选、跨盘拖入及拖出落点。签名更新全流程需要实际 Windows 签名证书及正式 Windows 发行包。macOS AppKit、WebKit 及签名构建检查需要 Mac 环境。
