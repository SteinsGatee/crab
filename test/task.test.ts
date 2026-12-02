/**
 * 工作台闭环：长期记忆（去重 / 取代 / 版本链 / 回退 / 过期 / 召回）、技能版本门禁、产物检查、
 * 以及用脚本化模型跑一遍完整流水线（真实沙箱执行、检查失败 → 修复、计划修订、复盘沉淀、回放复现）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { ChatModel, ChatRequest, LlmEvent, ToolCall } from '../server/agent/types.ts';
import { FactStore } from '../server/memory/facts.ts';
import { SkillRegistry } from '../server/skills/registry.ts';
import { extractJson, grams, similarity } from '../server/task/llm.ts';
import { globToRegExp } from '../server/task/checks.ts';

test('extractJson 容忍代码块与前后文字', () => {
  assert.deepEqual(extractJson('好的\n```json\n{"a": [1, {"b": "}"}]}\n```'), { a: [1, { b: '}' }] });
  assert.equal(extractJson('没有 json'), undefined);
  assert.ok(similarity(grams('Q4销售复盘的金额单位'), grams('金额单位用万元')).score > 0.3);
});

test('toRegExp 兼容 /字面量/ 写法；项目名归一', async () => {
  const { toRegExp } = await import('../server/task/checks.ts');
  assert.ok(toRegExp('/万元/').test('597.3万元'));
  assert.ok(toRegExp('/^\\d{8}-.+\\.html$/').test('20261202-渠道分析.html'));
  assert.ok(toRegExp('^abc', 'i').test('ABC'));
  const facts = new FactStore(new DatabaseSync(':memory:'));
  await facts.write({ kind: 'convention', scope: 'project:Q4销售复盘', subject: '金额单位', content: '金额用万元', source: 'user' });
  assert.equal(facts.canonicalProject('Q4 销售复盘报告'), 'Q4销售复盘');
  const out = await facts.write({ kind: 'convention', scope: 'project:Q4销售复盘报告', subject: '销售排名', content: '只放前 5 名', source: 'correction' });
  assert.equal(out.fact.scope, 'project:Q4销售复盘', '新约定并入已有项目范围');
  const hits = await facts.recall('给渠道经理出一份渠道分析', { project: 'Q4销售复盘' });
  assert.ok(hits.some((h) => h.fact.subject === '销售排名'), '按任务所属项目召回，即使请求里没提项目名');
});

test('召回：本项目约定不受模型相关性过滤影响', async () => {
  const facts = new FactStore(new DatabaseSync(':memory:'));
  const rank = await facts.write({ kind: 'convention', scope: 'project:Q4销售复盘', subject: '销售排名', content: '销售人员排名只放前 5 名', source: 'correction' });
  // 模型把它判为“无关”
  facts.judge = () => ({ id: 'j', provider: 't', async *stream() { yield { type: 'done' as const, message: { role: 'assistant' as const, content: '{"use": []}' }, stopReason: 'end_turn' as const, usage: { inputTokens: 1, outputTokens: 1 } }; } });
  const hits = await facts.recall('给渠道经理出一份渠道分析', { project: 'Q4 销售复盘' });
  assert.ok(hits.some((h) => h.fact.id === rank.fact.id && h.why.includes('始终适用')));
});

test('globToRegExp', () => {
  assert.ok(globToRegExp('*.{md,html}').test('a.html'));
  assert.ok(!globToRegExp('*.md').test('dir/a.md'));
  assert.ok(globToRegExp('**/*.csv').test('x/y/a.csv'));
});

test('长期记忆：新增 → 重复强化 → 更新取代（版本链）→ 用户修改 → 回退 → 删除恢复 → 过期', async () => {
  const facts = new FactStore(new DatabaseSync(':memory:'));
  const a = await facts.write({ kind: 'convention', scope: 'project:Q4销售复盘', subject: '金额单位', content: '报告金额以万元为单位，保留 1 位小数', source: 'user' });
  assert.equal(a.action, 'created');
  const dup = await facts.write({ kind: 'convention', scope: 'Q4销售复盘', subject: '金额单位', content: '报告金额以万元为单位，保留 1 位小数', source: 'correction' });
  assert.equal(dup.action, 'reinforced');
  assert.equal(dup.fact.repeatCount, 1, '用户重复纠正同一件事要计数');
  const upd = await facts.write({ kind: 'convention', scope: 'project:Q4销售复盘', subject: '金额单位', content: '报告金额改用元，保留整数', source: 'user' });
  assert.equal(upd.action, 'superseded');
  assert.equal(facts.get(a.fact.id)?.status, 'superseded');
  // 复盘经验不能覆盖用户亲口说的
  const refl = await facts.write({ kind: 'lesson', scope: 'project:Q4销售复盘', subject: '金额单位', content: '金额单位用千元更清楚', source: 'reflection', status: 'active' });
  assert.equal(refl.action, 'pending');
  assert.equal(facts.get(upd.fact.id)?.status, 'active');

  const edited = facts.edit(upd.fact.id, { content: '报告金额用元，千分位分隔' });
  const chain = facts.history(edited.id).chain.map((f) => f.id);
  assert.deepEqual(chain, [a.fact.id, upd.fact.id, edited.id]);
  facts.revert(a.fact.id);
  assert.equal(facts.get(a.fact.id)?.status, 'active');
  assert.equal(facts.get(edited.id)?.status, 'superseded');

  facts.setStatus(a.fact.id, 'deleted');
  assert.ok(!facts.list().some((f) => f.id === a.fact.id));
  facts.setStatus(a.fact.id, 'active');
  assert.ok(facts.list().some((f) => f.id === a.fact.id));
  assert.ok(facts.history(a.fact.id).log.some((l) => l.action === 'restored'));

  const tmp = await facts.write({ kind: 'fact', scope: 'global', subject: '本周值班', content: '本周值班人是小李', source: 'user', validUntil: Date.now() - 1 });
  facts.sweep();
  assert.equal(facts.get(tmp.fact.id)?.status, 'expired');
});

test('召回：项目名命中范围、无关条目不召回、用到后记账，复盘经验连续失败会降级', async () => {
  const facts = new FactStore(new DatabaseSync(':memory:'));
  const conv = await facts.write({ kind: 'convention', scope: 'project:Q4销售复盘', subject: '报告命名', content: '报告文件命名为 YYYYMMDD-主题.html', source: 'user' });
  await facts.write({ kind: 'preference', scope: 'global', subject: '咖啡口味', content: '喜欢美式咖啡不加糖', source: 'user' });
  const lesson = await facts.write({ kind: 'lesson', scope: 'env', subject: '缺少 pandas', content: '沙箱里没有 pandas，用 csv 标准库', source: 'reflection', status: 'active' });
  const hits = await facts.recall('帮我把 sales.csv 做成 Q4销售复盘 报告', { skill: 'data-report' });
  const ids = hits.map((h) => h.fact.id);
  assert.ok(ids.includes(conv.fact.id), '项目约定要召回');
  assert.ok(hits.find((h) => h.fact.id === conv.fact.id)?.why.includes('Q4销售复盘'));
  assert.ok(!hits.some((h) => h.fact.subject === '咖啡口味'), '无关偏好不召回');
  assert.equal(facts.get(conv.fact.id)?.useCount, 1);
  facts.settle([lesson.fact.id], false, 't1');
  facts.settle([lesson.fact.id], false, 't2');
  assert.equal(facts.get(lesson.fact.id)?.status, 'pending', '用到它的任务连续失败 → 降级待确认');
});

function makeSkillRoot(): { root: string; home: string; project: string } {
  const root = mkdtempSync(join(tmpdir(), 'crab-skill-'));
  const project = join(root, 'proj');
  mkdirSync(join(project, '.crab', 'skills', 'demo'), { recursive: true });
  writeFileSync(join(project, '.crab', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: 演示技能，处理 csv 表格\ntriggers: [csv, 表格]\nchecks:\n  - type: artifact\n    pattern: "*.html"\n---\n# 演示\n\n步骤一。\n');
  return { root, home: join(root, 'home'), project };
}

test('技能版本：同步建 v1 → 复盘提议进入试用 → 失败自动回退 → 再提议 → 试用期满且不差于基线 → 转正；diff 与手动回退', () => {
  const { root, home, project } = makeSkillRoot();
  const reg = new SkillRegistry({ versionsRoot: join(root, 'versions'), liveRoot: join(home, 'skills'), projectDir: project, userHome: home });
  reg.sync(true);
  assert.equal(reg.state('demo')?.active, 1);
  assert.equal(reg.manifest('demo').checks.length, 1);
  assert.ok(readFileSync(join(home, 'skills', 'demo', 'SKILL.md'), 'utf8').includes('步骤一'), '生效版本物化到 /opt/skills');
  assert.ok(reg.rank('把 data.csv 做成报告', [], () => ({ runs: 0, ok: 0, firstPass: 0, avgRepairs: 0, avgDurationMs: 0 })).some((r) => r.name === 'demo' && r.why.includes('csv')));

  const base = { runs: 4, ok: 3, firstPass: 2, avgRepairs: 0.75, avgDurationMs: 1 };
  const v2 = reg.propose('demo', ['金额先去掉千分位逗号再转数字'], { reason: 't1 复盘', taskIds: ['t1'], baseline: base });
  assert.equal(v2?.v, 2);
  assert.equal(reg.state('demo')?.active, 2);
  assert.ok(reg.manifest('demo').body.includes('千分位'));
  assert.equal(reg.propose('demo', ['另一条'], { reason: 'x', taskIds: ['t2'], baseline: base }), undefined, '试用期内不叠加新版本');
  const bad = reg.settleTrial('demo', 2, { ok: false, firstPass: false, repairs: 2 }, () => base);
  assert.equal(bad?.decision, 'rolled-back');
  assert.equal(reg.state('demo')?.active, 1);

  const v3 = reg.propose('demo', ['金额先去掉千分位逗号再转数字', '图表标题写清单位'], { reason: 't3 复盘', taskIds: ['t3'], baseline: base });
  assert.equal(v3?.v, 3);
  assert.equal(reg.settleTrial('demo', 3, { ok: true, firstPass: true, repairs: 0 }, () => base)?.decision, 'continue');
  const good = reg.settleTrial('demo', 3, { ok: true, firstPass: true, repairs: 0 }, () => ({ runs: 2, ok: 2, firstPass: 2, avgRepairs: 0, avgDurationMs: 1 }));
  assert.equal(good?.decision, 'promoted');
  assert.equal(reg.state('demo')?.stable, 3);
  assert.ok(reg.diff('demo', 1, 3).some((l) => l.op === '+' && l.line.includes('图表标题')));
  reg.rollback('demo', '手动', 1);
  assert.equal(reg.state('demo')?.active, 1);
  assert.equal(reg.state('demo')?.versions.find((v) => v.v === 3)?.status, 'rolled-back');
});

/**
 * 脚本化模型：按系统提示区分分诊 / 规划 / 评审 / 复盘 / 记忆判定，执行者按轮次走脚本：
 * 第 1 轮故意写出不符合记忆约定的文件名 → 规则检查失败 → 修复轮改名 → 通过。
 */
class ScriptedModel implements ChatModel {
  readonly id = 'scripted';
  readonly provider = 'test';
  calls = 0;
  async *stream(req: ChatRequest): AsyncIterable<LlmEvent> {
    const sys = req.system;
    const last = req.messages.at(-1);
    const user = req.messages.find((m) => m.role === 'user')?.content ?? '';
    let text = '';
    let tools: ToolCall[] = [];
    const id = () => `c${++this.calls}`;
    if (sys.includes('任务分诊器')) {
      text = user.includes('记住')
        ? JSON.stringify({ kind: 'memory', complexity: 'simple', project: 'Q4销售复盘', title: '记住报告约定', remember: [{ kind: 'convention', scope: 'project:Q4销售复盘', subject: '报告命名', content: '报告文件命名为 YYYYMMDD-主题.html', quote: '报告命名用日期开头' }] })
        : JSON.stringify({ kind: 'task', complexity: 'complex', project: 'Q4销售复盘', title: '销售复盘报告', remember: [] });
    } else if (sys.includes('任务规划者')) {
      text = JSON.stringify({
        title: '销售复盘报告',
        skill: 'data-report',
        goal: '产出 HTML 报告',
        constraints: ['文件名以日期开头 [M#1]'],
        steps: [
          { id: 's1', title: '读数据', check: '知道行数' },
          { id: 's2', title: '写报告', check: '报告存在' },
        ],
        deliverables: [{ name: '报告', pattern: '*.html' }],
        checks: [
          { type: 'filename', pattern: '*.html', regex: '^\\d{8}-', label: '报告以日期开头', origin: 'memory:#1' },
          // 与记忆 #1 自相矛盾（约定要求文件名里有“主题”，检查却禁止出现）→ 规划时应被丢弃
          { type: 'not_contains', pattern: '*.html', regex: '主题', label: '不出现主题二字', origin: 'memory:#1' },
        ],
      });
    } else if (sys.includes('验收评审')) {
      // 无法在产物中找到证据的阻断意见 → 应被降级忽略
      text = '{"pass": false, "issues": [{"severity": "blocker", "text": "文件名不符合约定", "evidence": "这句话不在任何产物里"}], "summary": "x"}';
    } else if (sys.includes('复盘一次任务')) {
      text = JSON.stringify({ lessons: [{ target: 'skill', kind: 'lesson', scope: 'skill:data-report', subject: '先定文件名', content: '开始写报告前先按记忆约定确定文件名', evidence: [1], verified: true }], summary: '文件名约定第一次没落实，修复后通过' });
    } else if (sys.includes('长期记忆') || sys.includes('候选记忆')) {
      text = '{}';
    } else {
      // 执行者
      const toolMsgs = req.messages.filter((m) => m.role === 'tool').length;
      const repair = req.messages.some((m) => m.role === 'user' && m.content.includes('自动检查发现'));
      if (!repair) {
        const script: ToolCall[][] = [
          [{ id: id(), name: 'plan_step', input: { id: 's1', status: 'running' } }],
          [{ id: id(), name: 'bash', input: { command: 'wc -l inputs/sales.csv && mkdir -p artifacts' } }],
          [{ id: id(), name: 'plan_revise', input: { reason: '数据只有 3 行，不需要单独清洗步骤', steps: [{ id: 's2', title: '直接写报告' }] } }],
          [{ id: id(), name: 'write_file', input: { path: '/workspace/artifacts/report.html', content: '<!doctype html><html><body><h1>报告</h1><svg></svg><table><tr><td>3</td></tr></table></body></html>' } },
            { id: id(), name: 'write_file', input: { path: '/workspace/artifacts/summary.csv', content: 'region,amount\n华东,1200\n华南,980\n' } }],
          [{ id: id(), name: 'plan_step', input: { id: 's2', status: 'done', note: 'report.html' } }],
        ];
        tools = script[toolMsgs] ?? [];
        text = tools.length ? '' : '完成：report.html';
      } else {
        const after = req.messages.findIndex((m) => m.role === 'user' && m.content.includes('自动检查发现'));
        const n = req.messages.slice(after).filter((m) => m.role === 'tool').length;
        tools = n === 0 ? [{ id: id(), name: 'bash', input: { command: 'mv artifacts/report.html artifacts/20261202-销售复盘.html' } }] : [];
        text = tools.length ? '' : '已按约定改名 [M#1]';
      }
    }
    yield { type: 'done', message: { role: 'assistant', content: text, ...(tools.length ? { toolCalls: tools } : {}) }, stopReason: tools.length ? 'tool_use' : 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } };
  }
}

test('完整流水线：记住约定 → 新任务召回 → 大纲 → 沙箱执行 → 记忆派生检查失败 → 修复 → 交付 → 复盘生成技能试用版 → 回放复现', { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'crab-home-'));
  process.env.CRAB_HOME = home;
  writeFileSync(join(home, 'config.json'), JSON.stringify({ defaultModel: 'scripted', smallModel: 'scripted', models: [], permissions: { sandbox: 'workspace-write', approval: 'never', network: false, allow: [], deny: [] } }));
  const { Kernel } = await import('../server/core/kernel.ts');
  const { builtinPlugins } = await import('../server/plugins/index.ts');
  const k = new Kernel();
  for (const p of builtinPlugins(process.cwd(), { mcp: false }).filter((p) => p.name !== 'work')) await k.use(p);
  const models = k.get<import('../server/llm/registry.ts').ModelRegistry>('models');
  models.register(new ScriptedModel());
  const runner = k.get<import('../server/task/pipeline.ts').TaskRunner>('tasks');
  const wait = (id: string) =>
    new Promise<import('../server/task/model.ts').Task>((resolve) => {
      const off = runner.on((e) => {
        if (e.kind === 'event' && e.event.taskId === id && e.event.type === 'status' && ['done', 'failed', 'stopped'].includes(String(e.event.data.status))) {
          off();
          setTimeout(() => resolve(runner.get(id) as import('../server/task/model.ts').Task), 20);
        }
      });
    });

  // 会话 1：只是告诉约定
  const m = runner.create({ input: '记住：Q4销售复盘项目的报告命名用日期开头，YYYYMMDD-主题.html' });
  const mt = await wait(m.id);
  assert.equal(mt.kind, 'memory');
  assert.equal(mt.status, 'done');
  assert.match(mt.answer ?? '', /M#1/);

  // 会话 2：新任务
  const csv = join(home, 'sales.csv');
  writeFileSync(csv, 'region,amount\n华东,"1,200"\n华南,980\n');
  const t = runner.create({ input: '把 sales.csv 做成 Q4销售复盘报告', files: [{ name: 'sales.csv', hostPath: csv }] });
  const done = await wait(t.id);
  assert.equal(done.status, 'done', JSON.stringify(done.error));
  assert.equal(done.skill, 'data-report');
  assert.ok(done.memories.some((x) => x.id === 1), '跨会话召回项目约定');
  assert.equal(done.metrics.firstPass, false);
  assert.equal(done.metrics.repairRounds, 1);
  assert.equal(done.metrics.planRevisions, 1);
  assert.deepEqual(done.artifacts.map((a) => a.path), ['20261202-销售复盘.html', 'summary.csv']);
  assert.ok(done.checks.every((c) => c.ok));
  assert.ok(done.checks.some((c) => c.kind === 'memory' && c.label.includes('日期')));
  assert.equal(done.voidedChecks?.length, 1, '与记忆矛盾的检查在规划时被丢弃');
  assert.match(done.voidedChecks?.[0]?.reason ?? '', /M#1/);
  const judge = done.checks.find((c) => c.kind === 'judge');
  assert.equal(judge?.ok, true, '无证据的阻断意见不算失败');
  assert.match(judge?.detail ?? '', /已忽略 1 条/);
  assert.equal(done.learned?.skill?.decision, 'trial');
  const reg = k.get<SkillRegistry>('skillRegistry');
  assert.equal(reg.state('data-report')?.trial?.v, 2);
  assert.ok(reg.manifest('data-report').body.includes('先按记忆约定确定文件名'));

  const replay = await runner.replay(t.id);
  assert.deepEqual(replay.matched, ['20261202-销售复盘.html', 'summary.csv'], JSON.stringify(replay.log));
  await k.dispose?.();
});
