# WorkNook 1.16.0 登录表单复测

2026 年 12 月 16 日，macOS 系统 WebKit，独立临时会话。

## 结论

- 尝试了 130 个不同的公开网址。选择其中曾显示登录表单的 69 个入口复测。68 个再次显示登录框，1 个会话过期。其余 61 个入口列在文末，未计入通过数。
- 68 个页面的 99 个可见登录字段中，95 个被识别为普通账号或密码框，4 个被识别为需要单独核对的密码标记冲突。同批页面上另有 15 个验证码、搜索或其他控件被排除。
- 6 个入口的登录域名与起始域名不同。如果保存的是起始网址，账号管理会先要求核对接收网站。密码标记冲突和域名核对都不能当做直接填充成功。
- 这是有针对性的兼容性样本。网页会随地区、语言、会话、加载时机和版式变化，不能据此推算全网 99% 覆盖率。

## 如何检查

在 750 × 700 的临时浏览区打开公开网页，部分页面另行打开登录弹窗或选择登录方式。等待加载后，对可见输入框执行聚焦，在同一页面调用旧版和新版的只读识别逻辑，记录字段分类。探测使用登录页实际来源，表中单列跨域跳转。表格按调试期间最后一次取得表单的复测结果整理，加载失败或布局变化时曾重试。Tumblr 复测时未再出现首轮的搜索框。OpenAI 的直达入口复测时返回“你的会话已结束”，没有计为通过。

公开页面没有填写或提交真实凭据。这里检查的是字段识别，无法据此判断每个网站的原生菜单、密码填入和登录是否成功。原生菜单、Esc 取消、禁用设置、跨域确认、账号选择、密码冲突和表单填入另用本地测试数据检查。参见 [应用测试](Smoke.swift) 和 [表单测试](account-fill.mjs)。

## 逐页结果

“自动聚焦”仅记录页面自行聚焦且收到焦点事件的情形。其余情况由测试程序聚焦。旧版和新版两列只列出识别到的目标类型，普通密码和账号按页面次序排列。“核对”表示这一字段会进入核对流程。

| 入口 | 旧版 | 新版 | 自动聚焦 | 跳转后的其他域名 |
| --- | --- | --- | --- | --- |
| `passport.bilibili.com/login` | 账号、密码 | 账号、密码 | — | — |
| `passport.jd.com/new/login.aspx` | 账号、密码 | 账号、密码 | — | — |
| `www.zhihu.com/signin` | 账号 | 账号 | — | — |
| `passport.weibo.com/sso/signin` | 账号 | 账号 | — | — |
| `www.douban.com/accounts/login` | 账号 | 账号 | — | accounts.douban.com |
| `www.yuque.com/login` | 账号 | 账号 | — | — |
| `www.jianshu.com/sign_in` | 账号、密码 | 账号、密码 | — | — |
| `www.notion.so/login` | 账号 | 账号 | 是 | app.notion.com |
| `claude.ai/login` | 账号 | 账号 | — | — |
| `id.atlassian.com/login` | 账号 | 账号 | 是 | — |
| `huggingface.co/login` | 账号、密码 | 账号、密码 | — | — |
| `github.com/login` | 账号、密码 | 账号、密码 | 是 | — |
| `pypi.org/account/login/` | 账号、密码 | 账号、密码 | — | — |
| `dash.cloudflare.com/login` | 账号、密码 | 账号、密码 | — | — |
| `www.figma.com/login` | 账号、密码 | 账号、密码 | — | — |
| `supabase.com/dashboard/sign-in` | 账号、密码 | 账号、密码 | — | — |
| `vercel.com/login` | 账号 | 账号 | — | — |
| `zoom.us/signin` | — | 账号 | — | — |
| `www.dropbox.com/login` | 账号 | 账号 | — | — |
| `www.linkedin.com/login` | 账号、密码 | 账号、密码 | — | — |
| `x.com/i/flow/login` | 账号 | 账号 | — | — |
| `www.reddit.com/login/` | 账号、密码 | 账号、密码 | — | — |
| `www.twitch.tv/login` | 账号 | 账号 | 是 | — |
| `www.facebook.com/login/` | 账号、密码 | 账号、密码 | — | — |
| `www.instagram.com/accounts/login/` | 账号、密码 | 账号、密码 | — | — |
| `www.pinterest.com/login/` | 账号、密码 | 账号、密码 | — | — |
| `accounts.spotify.com/login` | 账号 | 账号 | — | — |
| `www.netflix.com/login` | 账号、密码 | 账号、密码 | — | — |
| `login.live.com/` | 账号 | 账号 | — | — |
| `accounts.google.com/` | 账号 | 账号 | 是 | — |
| `login.yahoo.com/` | 账号 | 账号 | — | — |
| `account.proton.me/login` | 账号 | 账号 | — | — |
| `www.paypal.com/signin` | 账号 | 账号 | — | — |
| `www.tumblr.com/login` | 账号、密码 | 账号、密码 | 是 | — |
| `wordpress.com/log-in` | 账号 | 账号 | 是 | — |
| `accounts.firefox.com/` | 账号 | 账号 | — | — |
| `gitee.com/login` | 账号、密码 | 账号、密码 | — | — |
| `login.taobao.com/member/login.jhtml` | 账号、密码 | 账号、密码 | — | — |
| `account.xiaomi.com/pass/serviceLogin` | 账号、密码 | 账号、密码 | — | — |
| `chat.deepseek.com/sign_in` | 账号 | 账号 | 是 | — |
| `www.52pojie.cn/member.php?mod=logging&action=login` | 账号、密码 | 账号、密码 | — | — |
| `www.processon.com/login` | — | 核对、核对 | — | — |
| `www.nowcoder.com/login` | 账号、账号 | 账号 | — | — |
| `login.salesforce.com/` | 账号 | 账号 | 是 | — |
| `hub.docker.com/login` | 账号 | 账号 | 是 | login.docker.com |
| `account.mongodb.com/account/login` | 账号 | 账号 | — | — |
| `dashboard.stripe.com/login` | 账号、密码 | 账号、密码 | 是 | — |
| `auth.openai.com/log-in` | — | 会话过期 | — | — |
| `app.asana.com/-/login` | 账号 | 账号 | 是 | — |
| `www.coursera.org/?authMode=login` | — | 账号 | 是 | — |
| `www.overleaf.com/login` | 账号、密码 | 账号、密码 | 是 | — |
| `www.patreon.com/login` | 账号 | 账号 | — | — |
| `leetcode.com/accounts/login/` | 账号、密码 | 账号、密码 | — | — |
| `www.freecodecamp.org/signin` | 账号 | 账号 | 是 | auth.freecodecamp.org |
| `www.deviantart.com/users/login` | 账号 | 账号 | — | — |
| `www.roblox.com/login` | 账号、密码 | 账号、密码 | — | — |
| `www.tiktok.com/login/phone-or-email/email` | — | 核对、核对 | — | — |
| `www.duolingo.com/log-in` | 账号、密码 | 账号、密码 | — | — |
| `accounts.pixiv.net/login` | 账号、密码 | 账号、密码 | — | — |
| `passport.yandex.com/auth/` | 账号 | 账号 | — | — |
| `www.flickr.com/signin` | 账号 | 账号 | 是 | identity.flickr.com |
| `www.behance.net/login` | 账号 | 账号 | — | — |
| `discord.com/login` | 账号、密码 | 账号、密码 | — | — |
| `store.steampowered.com/login/` | 账号、密码 | 账号、密码 | — | — |
| `www.xiaohongshu.com/explore` | — | 账号 | 是 | — |
| `www.kimi.com/` | 账号 | 账号 | 是 | — |
| `chatglm.cn/` | 账号 | 账号 | 是 | — |
| `www.canva.com/login/` | 账号 | 账号 | — | — |
| `www.qidian.com/` | 账号、密码 | 账号、密码 | — | passport.yuewen.com |

## 未纳入对照的入口

以下网址包括导航页、重复服务、需要验证码或特定会话的页面、嵌入式登录、未呈现目标表单的页面以及用于排查误识别的页面。它们没有统一的完整复测结论。

- `account.apple.com/sign-in`
- `account.jetbrains.com/login`
- `account.samsung.com/`
- `account.wps.cn/`
- `account.xiaomi.com/`
- `accounts.douban.com/passport/login`
- `app.netlify.com/login`
- `auth.aliyun.com/`
- `auth0.com/login`
- `bitbucket.org/account/signin/`
- `chatgpt.com/`
- `chatgpt.com/auth/login`
- `cloud.tencent.com/login`
- `gitlab.com/users/sign_in`
- `linear.app/login`
- `login.docker.com/`
- `mail.163.com/`
- `mail.qq.com/`
- `medium.com/`
- `passport.baidu.com/v2/?login`
- `passport.csdn.net/login`
- `passport.feishu.cn/accounts/page/login`
- `slack.com/signin`
- `tongyi.aliyun.com/`
- `www.adobe.com/`
- `www.airbnb.com/login`
- `www.aliyun.com/`
- `www.baidu.com/`
- `www.behance.net/`
- `www.bilibili.com/`
- `www.booking.com/`
- `www.doubao.com/chat/`
- `www.douyin.com/`
- `www.ebay.com/`
- `www.ebay.com/signin`
- `www.geeksforgeeks.org/`
- `www.goodreads.com/user/sign_in`
- `www.heroku.com/login`
- `www.icloud.com/`
- `www.imdb.com/registration/signin/`
- `www.juejin.cn/`
- `www.kaggle.com/account/login`
- `www.kdocs.cn/`
- `www.kuaishou.com/`
- `www.mozilla.org/`
- `www.notion.com/login`
- `www.npmjs.com/login`
- `www.oschina.net/home/login`
- `www.perplexity.ai/`
- `www.pixiv.net/`
- `www.producthunt.com/login`
- `www.quora.com/`
- `www.researchgate.net/login`
- `www.shopify.com/login`
- `www.snapchat.com/`
- `www.taptap.cn/`
- `www.toutiao.com/`
- `www.udemy.com/join/login-popup/`
- `www.v2ex.com/signin`
- `www.w3schools.com/`
- `www.wolframalpha.com/signin/`
