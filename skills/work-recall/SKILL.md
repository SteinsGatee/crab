---
name: work-recall
title: 工作回溯
description: 回答“我之前做过 / 讨论过 / 处理过某件事吗”“某个问题上次怎么解决的”这类问题，基于工作记忆给出带证据的答复。
icon: memory
category: 工作复盘
triggers: [做过什么, 上次, 回忆, 之前怎么, 找回]
args:
  - name: question
    label: 想找什么
    type: text
  - name: range
    label: 时间范围
    type: select
    options: [最近一周, 最近一个月, 全部]
    default: 最近一个月
prompt: "{question}（时间范围：{range}）"
---
# 工作回溯技能

1. 从问题中提取 2-4 个关键词（项目名、类名、接口名、人名、报错关键字），分别调用 `memory_search`；结果太少就换同义词或缩短关键词再试。
2. 命中会话类记忆时，结合时间先后还原事情经过；命中 git 提交时给出提交说明与仓库。
3. 回答格式：
   - 一句话结论（找到了 / 没找到）。
   - 时间线：`日期 · 来源 · 发生了什么 [#编号]`。
   - 如果有明确的解决方案或结论，单独列出。
4. 找不到时说明检索过哪些关键词，并建议用户补充线索。不要编造。
