# WorkNook for Windows

Windows x64 版基于 WorkNook 1.24.0。驾驶舱、待办看板、邮箱与网站账号关联、多级项目和资料树共用 [UI](../UI) 的界面、图标和交互脚本。操作流程参见[使用指南](../docs/guide.md)。

## 运行

完整解压 `WorkNook-win-x64.zip`，在解压目录里双击 `WorkNook.exe`。保留同目录下的 DLL、资源和语言包。程序自带 Chromium，无需安装 Node.js。当前本地构建没有 Windows 代码签名。

- 标题栏右上角依次是最小化、最大化或还原、关闭。双击标题栏可切换最大化和还原，拖动标题栏可移动窗口。关闭窗口后，应用保留在系统托盘。单击托盘图标或再次启动即可继续。右键托盘图标可检查更新或退出。
- 按 Ctrl+0 回到驾驶舱，Ctrl+1 至 Ctrl+4 依次切到邮箱、账号、项目和待办。Ctrl+N 新建，Ctrl+E 编辑，Ctrl+K 搜索，Ctrl+[ 和 Ctrl+] 切换条目，Ctrl+逗号打开设置。
- 在邮箱或项目网页中按 Ctrl+T 新建标签，Ctrl+L 编辑地址，Ctrl+W 关闭标签，F5 刷新。Ctrl+Q 完全退出。
- 拖入项目或待办资料区会移动原件。跨盘请从磁盘选择或用 Ctrl+V 复制。按住 Ctrl 可多选，按 Delete 会要求确认后再移到回收站。删除资料前请检查其中是否有唯一原件。

## 本机数据

程序将资料保存在 `%LOCALAPPDATA%\WorkNook`。移动程序文件夹不会移动数据。两端没有云同步，Windows 版不能直接解密 Mac 的钥匙串资料库。

| 路径 | 内容 |
| --- | --- |
| `Library\Library.nook` | 使用 AES-256-GCM 加密的账号、密码、项目、待办、浏览位置和排序。随机密钥由 Electron safeStorage 通过 Windows DPAPI 保护。 |
| `Library\Projects` | 按项目标识和项目名称隔离的普通文件。 |
| `Library\TodoMaterials` | 按待办标识保存的普通文件。 |
| `Partitions` | Chromium 为各邮箱、项目保存的独立网页环境。 |

同一 Windows 用户会话中的人可以打开应用查看密码。复制密码约 30 秒后会尝试清空未更改的当前剪贴板，Windows 剪贴板历史和其他工具可能保留副本。请保留系统备份和重要账号的其他恢复方式，单独复制加密文件无法在另一台计算机上还原。

## 平台差异

内置浏览器使用 Chromium。每个条目的标签共享一个持久环境，网站账号的网址在默认浏览器打开。仅在允许的 HTTPS 来源提供邮箱登录建议，选中建议后才会填入。网站可能限制内嵌登录，验证码和二次确认需要本人完成。Windows 预连接只使用站点来源，代理和网站可能在点击前看到连接。缓存、内存回收、输入框识别和网络恢复行为受 Chromium 影响，与 WebKit 有差异。

启动后及运行期间每天会查询 GitHub 最新正式版，设置中也可手动检查。检测到新版 Windows 资源后可打开发行页下载。退出应用后将新包解压到独立的程序目录。Windows 版尚未提供签名自动安装和重启。

## 构建和验证

在 Windows x64 使用 Node.js 22.12 或更高版本。仓库根目录运行以下 PowerShell 命令。

```powershell
node --test Tests/*.mjs
Set-Location Windows
npm.cmd ci
npm.cmd start
```

开发版与本地打包版共用正式数据目录。只验证代码时请使用独立的测试命令。

```powershell
npm.cmd test
npm.cmd run build
.\node_modules\.bin\electron.cmd tests/smoke.cjs --packaged --login
```

构建输出为 `.build/WorkNook-win-x64/WorkNook.exe` 和同级 ZIP。构建时从共享界面、登录脚本和 Swift 中的保持登录及 Outlook 规则生成 Windows 资源，再打包进 `resources/app.asar`。输出目录只应放构建产物。

测试使用临时目录、模拟数据和本机网页。附加的 `--login` 用测试分区内的模拟 HTTPS 表单验证建议和填充，测试窗口会短暂获得焦点。测试会故意访问受限端口验证失败页，控制台可见 `ERR_UNSAFE_PORT`。检查截图位于 `.build/windows-*.png`。真实邮箱的验证码、多因素认证、不同代理环境、Windows 文件拖出和签名发布需另行验证。
