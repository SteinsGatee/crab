# Crab Desktop

你的 super agent：**你只面对一个 Crab**。它听到你、飞书同事和规则的所有请求，简单的直接回答，耗时的派给团队成员（工程师、写手、研究员、审查员）并行去做，只在需要你决定或验收时才出现。

三个主要参考：记忆模型 [memorybread](https://github.com/xiaoyao5137/memorybread)、Agent 团队 [multica](https://github.com/multica-ai/multica)、super agent [dsh-superagent](https://github.com/deepseek-ai/dsh-superagent-prototype)。设计迭代与技术方案见 [docs/](docs/README.md)。

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/SteinsGatee/crab?quickstart=1)

**直接运行**：点上面的按钮，在 GitHub Codespaces 里一键启动（自动安装、构建、后台运行），配置一个模型密钥后打开工作台即可真实执行任务；说明见 [.devcontainer/README.md](.devcontainer/README.md)。也可以在本机运行（见下方「快速开始」）。

> 开发中。网页端先行，桌面版随后。

## 快速开始

```bash
# Node.js >= 24（nvm use 24），服务端无需构建；前端 pnpm build 输出到 web/dist
./bin/crab doctor                              # 环境自检
./bin/crab secrets set ANTHROPIC_API_KEY       # 或 OPENAI_API_KEY / DEEPSEEK_API_KEY
./bin/crab memory collect                      # 采集工作记忆
./bin/crab web                                 # 启动网页端（浏览器自动打开）

./bin/crab task run "把这份明细做成季度复盘报告" --file sales.csv   # 工作台任务：大纲 → 沙箱执行 → 检查 → 交付 → 复盘
./bin/crab facts / skill versions / rsi           # 长期记忆、技能版本、改进指标
./bin/crab ask "根据这周的工作记忆写周报，写完请审查员核对证据"   # 和 Crab 说话
./bin/crab work                                # 后台工作（需要你的排在前面）
./bin/crab work accept <id>                    # 验收；reply / return / stop / retry
./bin/crab sources                             # 来源状态（对话 / 飞书 / 定时 / 本机工作痕迹）
./bin/crab chat                                # 开发调试：直接与单个 Agent 对话
./bin/crab eval run smoke                      # 开发调试：评测
CRAB_MOCK_MODEL=1 ./bin/crab web               # 无 API Key 时用离线 mock 模型体验界面

pnpm install   # 依赖：Claude SDK、飞书 SDK 等
pnpm test      # node:test 用例（含用脚本化模型跑完整任务闭环）
./node_modules/.bin/tsc --noEmit   # 类型检查
```

## 部署（本机后台服务）

```bash
nvm use 24 && pnpm install && pnpm build
./bin/crab service install      # macOS: launchd；Linux: systemd --user
./bin/crab service status       # 状态与访问地址
./bin/crab service uninstall    # 移除（数据保留在 ~/.crab）
```

登录后自动启动、崩溃后自动重启（launchd KeepAlive），只监听 127.0.0.1；访问令牌固定保存在 `~/.crab/service-token`（0600），地址不变；日志在 `~/.crab/logs/server.log`。更新代码后执行 `launchctl kickstart -k gui/$(id -u)/ai.crab.server` 重启。

数据都在 `~/.crab/`（可用 `CRAB_HOME` 覆盖）：`config.json`、`secrets.json`（0600）、`memory.db`、`sessions/`、`docs/`、`evals/`。

## 能力

| 层 | 能力 | 参考 |
| --- | --- | --- |
| Super agent | 主 Agent 常驻：来源（对话 / 飞书 / 定时 / 本机工作痕迹）→ 准入（代码判定）→ 判断 → 派工；只在需要你时出现；主动工作默认只记录 | dsh-superagent |
| Agent 团队 | 成员 = `agents/*.md`；看板；成员间交接（有上限）；审查员只读核查；直接派活 | multica |
| 工作记忆 | 本地 SQLite + FTS5，持续采集 git / 终端 / AI 会话 / 浏览器 / 应用使用，入口脱敏，产出带 `[#编号]` 证据 | memorybread |
| Harness | 自研循环、权限与审批、Hooks、自动压缩、滚动提示缓存、macOS Seatbelt / Linux bubblewrap 沙箱 | Claude Code、Codex |
| 插件 | 服务 / 工具 / 命令 / 路由可逆注册；来源、执行器、研判器都是扩展点 | deepseek-harness |
| 多模型 | Claude（Opus / Sonnet / Haiku 5.5）、GPT-5.5 / 5.4 mini、DeepSeek、任意 OpenAI 兼容网关 | — |

## 目录

```text
server/   后端（内核、Agent、沙箱、记忆、工作引擎 work/、技能、评测、HTTP、CLI）  server/CHANGELOG/ 更新日志
web/      前端（桌面端与浏览器共用的 UI）                      web/CHANGELOG/    更新日志
agents/   内置团队成员（工程师 / 写手 / 研究员 / 审查员）   skills/  内置技能（SKILL.md）
desktop/  Electron 外壳（规划中）
docs/     设计迭代 docs/design/、技术方案 docs/tech/、外部调研 docs/references/（均按日期），索引见 docs/README.md
```

## 运行要求

Node.js >= 24（内置 `node:sqlite`，原生运行 TS）。
