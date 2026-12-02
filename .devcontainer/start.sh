#!/usr/bin/env bash
# 每次启动 codespace：后台启动 Crab，并把带访问令牌的工作台地址写到 ~/crab-url.txt
set -uo pipefail
cd "$(dirname "$0")/.."
export CRAB_PORT=3780
mkdir -p "$HOME/.crab/logs"
TOKEN_FILE="$HOME/.crab/codespace-token"
[ -s "$TOKEN_FILE" ] || (head -c 18 /dev/urandom | base64 | tr -d '/+=' > "$TOKEN_FILE"; chmod 600 "$TOKEN_FILE")
TOKEN="$(cat "$TOKEN_FILE")"
# 只停掉本脚本上次启动的那个进程（按 pid 文件），不碰其他 Crab 进程
PID_FILE="$HOME/.crab/codespace-server.pid"
if [ -s "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then kill "$(cat "$PID_FILE")" 2>/dev/null || true; sleep 1; fi
nohup node server/cli/main.ts serve --port "$CRAB_PORT" --token "$TOKEN" > "$HOME/.crab/logs/server.log" 2>&1 &
echo $! > "$PID_FILE"
URL="https://${CODESPACE_NAME}-${CRAB_PORT}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}/#token=${TOKEN}"
echo "$URL" > "$HOME/crab-url.txt"
echo
echo "● Crab 已在后台启动。打开工作台：$URL"
if [ -z "${OPENAI_API_KEY:-}${ANTHROPIC_API_KEY:-}${DEEPSEEK_API_KEY:-}" ]; then
  echo "  还没有模型密钥：在终端执行 ./bin/crab secrets set OPENAI_API_KEY（或 ANTHROPIC_API_KEY / DEEPSEEK_API_KEY），或在 GitHub → Settings → Codespaces 里添加同名 secret。"
fi
