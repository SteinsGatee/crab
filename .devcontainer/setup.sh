#!/usr/bin/env bash
# 创建 codespace 时执行一次：沙箱依赖 + 安装 + 构建前端
set -euo pipefail
sudo apt-get update -qq && sudo apt-get install -y -qq bubblewrap git >/dev/null
corepack enable
pnpm install --frozen-lockfile
pnpm build
