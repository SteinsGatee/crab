---
name: data-report
title: 数据分析报告
description: 把表格数据（CSV / TSV / JSON）清洗、统计并做成一份可直接发给别人的单文件 HTML 报告（内嵌 SVG 图表、结论先行），同时导出汇总表。用于销售 / 运营 / 账单 / 成绩 / 实验记录等“把数据整理成报告”的请求。
icon: chart
category: 数据
version: 1
triggers: [csv, tsv, xlsx, 表格, 数据, 报表, 统计, 分析, 图表, 复盘报告, 汇总, 销售, 账单, 成绩]
requires: [python3]
inputs:
  - name: data
    desc: 一个或多个数据文件（/workspace/inputs/）
    required: true
  - name: audience
    desc: 读者与用途（决定结论的写法）
outputs:
  - pattern: "*.html"
    desc: 单文件 HTML 报告（内嵌 SVG，无外部依赖，可离线打开）
  - pattern: "*.csv"
    desc: 汇总表（报告里所有数字的来源）
checks:
  - type: artifact
    pattern: "*.html"
    label: 有 HTML 报告
  - type: html
    pattern: "*.html"
  - type: contains
    pattern: "*.html"
    regex: "<svg"
    label: 报告内嵌 SVG 图表
  - type: not_contains
    pattern: "*.html"
    regex: "<script[^>]+src=|<link[^>]+href=\"http"
    label: 不依赖外部资源（可离线打开）
  - type: artifact
    pattern: "*.csv"
    label: 导出汇总表
  - type: csv
    pattern: "*.csv"
---
# 数据分析报告

目标：用户拿到的是**一份能直接转发的报告**：先给结论，再给支撑结论的图和表；每个数字都能在汇总表里找到来源。

## 工作流

1. **看数据**：`head` / `wc -l` 看清字段、行数、编码与分隔符；列出字段含义的假设。数据有问题（空值、千分位逗号、货币符号、重复行、日期格式不一）先记下来。
2. **清洗**：用 Python 标准库（`csv`、`statistics`、`collections`、`datetime`、`decimal`）写脚本放在 `/workspace/work/`。清洗规则写进报告的“数据说明”。
   - 金额先去掉 `,`、`¥`、空格再转数字；无法解析的行单独计数，不要静默丢弃。
3. **统计**：按用户关心的维度（时间、地区、品类、人员…）分组汇总；算同比 / 环比 / 占比时写清口径。把汇总结果写成 `/workspace/artifacts/` 下的 CSV（UTF-8，带表头）。
4. **作图**：用本技能自带的 `svgchart.py`（纯标准库，无需 matplotlib）生成 SVG，直接内嵌进 HTML：
   ```bash
   mkdir -p /workspace/work && cp /opt/skills/data-report/svgchart.py /workspace/work/
   ```
   脚本里 `import svgchart`（与脚本同目录），调用 `svgchart.bar(labels, values, title=..., unit=...)`、`svgchart.line(labels, {"系列": values}, title=...)`、`svgchart.hbar(...)`，返回 SVG 字符串。
5. **写报告**：单文件 HTML（内联 CSS，无外部脚本 / 字体 / CDN），结构：
   - 标题 + 一句话结论（结论先行，给出最重要的 2~3 个数字）
   - 关键指标卡片
   - 图表（每张图下面一句“看到了什么”）
   - 明细表（前 N 行 + 合计）
   - 数据说明：来源文件、行数、清洗规则、口径、被剔除的行
6. **自查**：重新读一遍汇总 CSV，核对报告中的关键数字与 CSV 一致；确认没有 `NaN`、`None`、模板占位符；在浏览器里能打开（结构完整）。

## 注意

- 遵守 `<memories>` 里的约定（单位、小数位、文件命名、读者偏好），它们比本说明优先。
- 脚本中的文件路径用**相对路径**（相对 `/workspace`），或读取环境变量 `CRAB_WORKSPACE`；不要在 Python 代码里硬编码 `/workspace/...`。
- 数据量大时只把汇总结果写进 HTML，不要把原始数据整表塞进去。
