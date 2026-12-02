---
name: daily-report
title: 日报
description: 基于当天的工作记忆生成日报（站会 / 日报群）。用户提到“日报 / 今天做了什么 / 站会”时使用。
icon: clock
category: 工作复盘
triggers: [日报, 今天做了什么, 今日总结]
args:
  - name: day
    label: 日期
    type: date
    default: today
  - name: style
    label: 风格
    type: select
    options: [站会三段式, 详细日报]
    default: 站会三段式
prompt: 为 {day} 生成日报，风格：{style}。
---
# 日报技能

1. 调用 `memory_collect` 同步最新记忆。
2. 调用 `memory_timeline`（day）查看当天时间线；需要细节时用 `memory_search`。
3. 撰写：
   - **站会三段式**：昨日/今日完成、进行中、阻塞与需要协助，每段不超过 5 条，每条一句话。
   - **详细日报**：按项目分组，附 `[#编号]` 证据与大致投入时长（可依据应用使用记录估算）。
4. 调用 `doc_save`（kind=daily，from/to 为当天，skill=daily-report）。
5. 输出正文。没有记录时直接告诉用户，并建议开启更多采集源。
