---
name: doc-writer
title: 文档撰写
description: 根据要点、草稿或素材写出可直接使用的工作文档：会议纪要、方案 / 提案、通知、邮件、总结、说明书。产出 Markdown，并按需给出可打印的 HTML。
icon: doc
category: 写作
version: 1
triggers: [纪要, 方案, 提案, 邮件, 通知, 总结, 文档, 说明, 写一份, 起草, 润色, 改写]
inputs:
  - name: material
    desc: 要点 / 草稿 / 录音转写 / 参考资料（请求正文或 /workspace/inputs/）
    required: true
  - name: audience
    desc: 读者与场景
outputs:
  - pattern: "*.md"
    desc: 文档正文
checks:
  - type: artifact
    pattern: "*.{md,html}"
    label: 有文档产物
  - type: nonempty
    pattern: "*.{md,html}"
    min: 200
  - type: not_contains
    pattern: "*.{md,html}"
    regex: "\[待补充\]|TODO|XXX|（此处"
    label: 没有残留占位符
---
# 文档撰写

目标：读者拿到就能用——知道发生了什么、要做什么、谁负责、什么时候。

## 工作流

1. **定读者与用途**：从请求与 `<memories>` 判断读者（上级 / 团队 / 客户 / 自己）、语气、篇幅。不清楚但不影响主体时按最常见场景写，并在结尾列出你的假设。
2. **列提纲**：先写 3~6 个小节标题，确认覆盖了素材里的所有要点。
3. **写正文**：
   - 纪要：结论 / 决定 → 待办（负责人、截止时间）→ 讨论要点 → 未决问题。
   - 方案：背景与问题 → 目标与不做什么 → 方案（备选与取舍）→ 计划与里程碑 → 风险 → 需要的支持。
   - 邮件 / 通知：第一句说清目的；行动项单独列出；结尾写明联系方式或下一步。
4. **自查**：事实、数字、人名、日期与素材一致；没有占位符；素材里没有的信息不要编造（写成“待确认：…”并在结尾汇总）。

## 输出

`/workspace/artifacts/<标题>.md`；需要打印或发给不用 Markdown 的人时，同时输出 `.html`（内联样式、单文件）。

## 注意

遵守 `<memories>` 里的约定（称呼、署名、格式、命名、语气），它们比本说明优先。
