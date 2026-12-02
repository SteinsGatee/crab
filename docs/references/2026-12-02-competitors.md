# 竞品与差异（2026-12-02）

> 为 [v0.3 设计](../design/2026-12-02-v0.3-superagent.md) 做的调研。产品信息来自公开报道与官方文档，以各家最新文档为准。

市面上的 Agent 大致三类，都很强，我们不和它们比“谁更会写代码”：

| 产品 | 本质 | 怎么被叫到 | 局限（对我们的场景） |
| --- | --- | --- | --- |
| Codex（OpenAI） | 编码执行引擎：本地 CLI / 桌面 App / 云端任务；有定时自动化，Slack 里 @Codex 派活 | 人主动发起，或固定时间的自动化 | 以代码仓库为中心；只用 OpenAI 模型；没有飞书和企业内部服务 |
| Claude Code / Cowork / Claude Tag（Anthropic） | 编码引擎 + 桌面办公 Agent；Cowork 有定时任务；Claude Tag 在 Slack 里有“主动模式”（企业版研究预览） | 人主动发起、定时、Slack | 绑定 Claude 生态与 Slack；数据在云端；不进内网 |
| OpenClaw 及同类（开源个人 Agent） | 通用聊天 Agent 接到 IM（有飞书官方插件），本地记忆 | IM 里聊天 | 以聊天为中心，什么都回，噪音大；权限面宽；记忆只来自它自己的对话 |

**Crab 的位置：不是又一个执行引擎，而是“工作的入口与守门人”。** Codex / Claude Code 是很好的执行器；Crab 负责它们不做的三件事：

1. **决定什么值得做、谁有权让它做。** 来源 → 评估 → 工单 → 授权范围（Mandate）是一套确定性的领域模型：准入在代码里判定，不靠提示词；主动工作默认只记录。竞品是“你问它答”或“定时就跑”，没有“这件事该不该接、接了能做到哪一步”的概念。
2. **证据来自你真实的工作，而不只是和它的聊天。** 持续采集 git、终端、Claude Code / Codex 会话、浏览器、应用使用，入库前脱敏，产出逐条引用 `[#编号]`。竞品的记忆只在各自的对话里，彼此不通；Crab 恰好能把你在 Codex 和 Claude Code 里做过的事一起作为证据。
3. **只占用最少的注意力。** 汇报只有“等你回答 / 待验收 / 受阻 / 失败”这几种会打扰你；健康的状态不占空间。竞品的默认形态是一个需要你盯着的对话框。

再加上国内团队的现实约束：**飞书、企业内部服务、模型可换（Claude / GPT / DeepSeek / 内部网关）、数据留在本机或团队自己的部署。**

## 技术深度在哪里

| 方向 | 我们做到的 | 为什么难 / 为什么值得 |
| --- | --- | --- |
| 工单引擎 | 触发幂等、同一线程评估串行、授权不可变、执行前先落库再执行、重启后按记录恢复、执行并发槽位（人的消息永远有一个保留槽位） | 主动 Agent 的核心难点是“不乱动、不漏单、不重复”，这是工程正确性问题，不是提示词问题 |
| 工作记忆 | 多源采集器、SQLite FTS5 中文三元组检索、入口隐私过滤、证据引用；审查时用工具回查编号 | 跨工具的个人工作证据，是周报、复盘、交接这类场景可信的前提 |
| 执行环境 | 自研 Agent 循环（权限规则、审批、Hooks、自动压缩、可恢复会话）+ macOS Seatbelt / Linux bubblewrap 系统级沙箱，每个工单独立目录，默认禁读密钥目录 | 一个能被别人在群里叫动的 Agent，必须有真实的隔离边界 |
| 质量闭环 | 你的验收 / 退回就是评测数据；评审时附带工具调用记录，能区分“查到的”和“编的” | 让 Agent 随使用变好，而不是靠感觉调提示词 |

**不做的事：** 不自研编码能力去和 Codex / Claude Code 比。代码类工单以后可以直接交给它们执行，Crab 负责接单、授权、取证和验收。

**诚实的短板：** 模型能力本身依赖供应商；连接器生态比 Claude / OpenAI 少；团队版的权限与审计还要在真实团队里打磨。

参考：[Codex 自动化](https://openai.com/index/codex-for-almost-everything/)、[Codex × Slack](https://api.slack.com/customer-stories/openai-partner-story)、[Cowork 定时任务](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork)、[Claude Tag](https://qz.com/anthropic-claude-tag-slack-ai-agent-062326)、[OpenClaw 飞书插件](https://www.larksuite.com/en_us/blog/openclaw)。
