# Claude Code / Codex 等 Personal Agent 实现借鉴

| 机制 | 来源 | Crab 实现 |
| --- | --- | --- |
| 工具循环 + 流式事件 | 两者 | `server/agent/loop.ts` |
| 沙箱模式 read-only / workspace-write / danger-full-access | Codex | `server/sandbox/sandbox.ts` |
| 审批策略 untrusted / on-request / never | Codex | `server/agent/permissions.ts` |
| 规则 `Tool(pattern)`、deny 优先 | Claude Code | 同上 |
| Hooks（退出码 2 阻断、stdin JSON） | Claude Code | `server/agent/hooks.ts` |
| Skills（SKILL.md 渐进披露） | Claude Code | `server/agent/markdown-defs.ts` + `skill` 工具 + 技能层 |
| 子 Agent（Markdown 定义 + Task 工具） | Claude Code | `task` 工具 |
| AGENTS.md / CLAUDE.md 分层指令 | 两者 | `loadInstructions` |
| todo 清单 | Claude Code | `todo_write` |
| 自动压缩 | 两者 | 循环内按阈值压缩 |
| 会话 JSONL、resume | Codex rollout | `server/agent/session-store.ts` |
| 非交互 `exec --json` | Codex | `crab exec --json` |
| MCP 客户端 | 两者 | `server/tools/mcp.ts` |
| 越权重试（escalate） | Codex | `bash` 工具 `escalate=true` 需审批 |
