# 记忆面包（memorybread）调研摘要

本地化的工作记忆助手：在授权范围内采集工作现场 → 沉淀为时间线 / 知识 / 文档 → 用于咨询、创作（周报）、日记、定时任务。

| 维度 | 记忆面包 | Crab 的取舍 |
| --- | --- | --- |
| 形态 | Tauri + React + Rust core + Python sidecar | Node 单进程（零依赖可运行），后续 Electron 外壳 |
| 采集 | 事件驱动；AX 树优先、截图 OCR 兜底 | 工作痕迹优先：git / shell / AI 会话 / 浏览器 / 前台应用采样（应用名 + 窗口标题，不截屏） |
| 存储 | SQLite WAL + FTS5 + Qdrant 向量 | SQLite WAL + FTS5 trigram（中文可检索）；向量检索留作插件 |
| 隐私 | 入口过滤，命中即丢弃只计数；应用黑名单；密钥 0600 | 同：PrivacyFilter 入口脱敏 / 丢弃；secrets.json 0600 原子写 |
| 周报 | 创作智能体 | 技能 `weekly-report`，基于 `memory_digest` 等原子工具组合 |
| 闲时计算 | CPU / 内存 / 充电阈值调度 | 定时任务（cron）；闲时调度待做 |
| 接入外部 Agent | 一键给 Codex / Claude Code 安装只读召回 Skill | 待做：导出 `memory_search` 为 MCP 服务 |
