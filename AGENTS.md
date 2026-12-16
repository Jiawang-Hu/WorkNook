# WorkNook 协作约定

## 开发与验证

- 沿用现有 Swift、WebKit 和界面代码的结构。改动围绕当前任务，保留已有的用户改动。
- 按改动范围选择 `docs/guide.md` 中的验证步骤。界面脚本可运行 `node --test Tests/*.mjs`，原生代码可用 `./build.sh test` 构建测试版。记录未运行的相关检查。
- 凭据、签名私钥、用户资料、运行日志及 `.build/`、`.app` 等本地产物留在本机。测试使用模拟数据，改动凭据填充或本地存储时检查来源、条目隔离和旧数据兼容性。

## Git 提交

- 提交标题采用 `type(scope): 中文简述`，例如 `fix(mail): 修复切换邮箱后焦点丢失`。按变更选用 `feat`、`fix`、`docs`、`refactor`、`test`、`build`、`ci`、`perf`、`chore` 或 `revert`。范围使用相关模块名，跨模块可用 `repo`。
- 每个提交聚焦一项完整变更。复杂变更在正文说明原因和影响。不兼容变更用 `type(scope)!:`，并在 `BREAKING CHANGE:` 中说明迁移方式。
- 推送前检查暂存内容和远端分支状态。有并行改动时先同步并验证，保留本地工作。版本号、标签和 GitHub Release 随明确的发布任务处理。
