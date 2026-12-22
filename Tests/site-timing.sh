#!/bin/zsh
# Optional network benchmark. Uses an isolated test mailbox in each run.
set -eu
cd "${0:A:h}/.."
app=.build/NookTest.app/Contents/MacOS/Nook
if [[ ! -x "$app" ]]; then ./build.sh test; fi
print '即将使用临时自定义邮箱条目访问 ChatGPT 公开首页。请在测试期间保持同一个代理节点。'
print '比较每轮 content and controls 后的秒数。-1 表示没有测到该阶段。'
result=0
for lead in 0 15 40; do
  print
  print "等待 ${lead} 秒后打开网页"
  NOOK_PHASE=site-timing NOOK_LEAD_SECONDS=$lead NOOK_PROFILE_RUN="$(uuidgen)" "$app" || result=1
done
exit $result
