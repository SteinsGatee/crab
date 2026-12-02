/**
 * 在线演示模式（VITE_DEMO=1 构建，用于 GitHub Pages）：浏览器内模拟后端，数据全部虚构、只存在内存里。
 * 模拟的是真实流程：你说话 → Crab 回复并派工 → 成员执行（工具调用、写文档 / 文件）→ 交接审查 → 待你验收。
 */
import type { AgentEvent, MainInfo, Member, Notice, SessionRecord, SourceView, WorkDetail, WorkReport, WorkSettings, WorkStage, WorkView } from '@/types';

export const DEMO = import.meta.env.VITE_DEMO === '1';

type Any = Record<string, unknown>;
const now = () => Date.now();
const MIN = 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seq = 100;
const uid = (p: string) => `${p}${(++seq).toString(36).toUpperCase()}`;

// —— 状态 ——

const MEMBERS: Omit<Member, 'working' | 'queued' | 'needsYou' | 'done' | 'total' | 'recent'>[] = [
  { name: 'engineer', title: '工程师', avatar: '🛠️', description: '写代码、脚本与自动化，改配置，运行并验证。代码类、需要执行命令的工作交给它。', tools: null, model: null, scope: 'builtin' },
  { name: 'researcher', title: '研究员', avatar: '🔎', description: '调研、读代码、查资料、对比方案，产出带出处的结论。不改代码。', tools: ['read_file', 'glob', 'grep', 'web_fetch', 'bash', 'memory_search', 'memory_digest', 'doc_save', 'write_file'], model: null, scope: 'builtin' },
  { name: 'reviewer', title: '审查员', avatar: '🧐', description: '独立核查别人的交付：实际运行验证、对照证据逐条检查。只读，不修改。', tools: ['verify_exec', 'read_file', 'glob', 'grep', 'memory_search', 'memory_timeline', 'doc_read'], model: null, scope: 'builtin' },
  { name: 'writer', title: '写手', avatar: '✍️', description: '周报、日报、总结、方案与文档。基于工作记忆取证，每条结论带 [#编号] 证据。', tools: ['memory_search', 'memory_digest', 'memory_timeline', 'doc_save', 'doc_read', 'write_file', 'skill'], model: null, scope: 'builtin' },
];
const title = (n: string) => MEMBERS.find((m) => m.name === n)?.title ?? n;

interface DemoWork {
  id: string;
  title: string;
  assignee: string;
  source: string;
  actor: { id: string; name: string; kind: 'person' | 'system' };
  stage: WorkStage;
  reports: WorkReport[];
  events: { ts: number; kind: string; text?: string }[];
  runs: { agent: string; sessionId: string; at: number }[];
  sessionId?: string;
  createdAt: number;
  updatedAt: number;
  ended?: WorkView['ended'];
  deliverable: { producer: string; text: string; docs: { id: string; title: string }[]; files: { path: string }[]; verdict?: { by: string; summary: string } };
  brief: string;
  trigger?: { text: string; actor: { id: string; name: string; kind: 'person' }; ts: number };
}

const sessions = new Map<string, SessionRecord[]>();
const works = new Map<string, DemoWork>();
const docs = new Map<string, { id: string; title: string; content: string }>();
const files = new Map<string, string>();
const notices: Notice[] = [];
const suggestions: { id: string; reason: string; wouldDo: string; ts: number }[] = [];
const runs = new Map<string, { events: AgentEvent[]; subs: Set<(e: AgentEvent | null) => void>; done: boolean }>();
const bus = new Set<(e: Any) => void>();
const main = { sessionId: 'demo-main', running: false };

const OWNER = { id: 'owner', name: '你', kind: 'person' as const };

const WEEKLY = `# 周报 本周

## 本周概览
重心在「订单中心 2.0」上线前的联调与稳定性，同时把个人 Agent 的周报流程跑通。

## 主要工作
### 订单中心 2.0
- 完成退款接口的幂等改造，重复请求不再产生重复退款记录 [#12][#15]
- 定位并修复导出超时问题，大客户导出从 40s 降到 6s [#18]
- 与支付团队对齐回调重试策略，补充了失败告警 [#21]

### 效率工具
- 用 Crab 自动生成周报，证据由工作记忆自动采集 [#24]

## 问题与风险
- 支付回调在高峰期仍有 0.2% 超时，需要下周压测确认 [#21]

## 下周计划
- 订单中心 2.0 灰度 10% 流量
- 回调超时压测与扩容方案`;

function view(w: DemoWork): WorkView {
  return { id: w.id, title: w.title, assignee: w.assignee, stage: w.stage, source: w.source, actor: w.actor, createdAt: w.createdAt, updatedAt: w.updatedAt, ...(w.sessionId ? { sessionId: w.sessionId } : {}), ...(w.reports.at(-1) ? { report: w.reports.at(-1) as WorkReport } : {}), ...(w.ended ? { ended: w.ended } : {}) };
}

function emit(e: Any) {
  for (const fn of bus) fn(e);
}
function touch(w: DemoWork) {
  w.updatedAt = now();
  emit({ type: 'work', work: view(w) });
}
function notice(n: Omit<Notice, 'id' | 'ts'> & { ts?: number }) {
  const full = { id: uid('n'), ts: n.ts ?? now(), ...n } as Notice;
  notices.push(full);
  emit({ type: 'notice', notice: full });
}

function msg(ts: number, message: Any): SessionRecord {
  return { t: 'msg', ts, message } as unknown as SessionRecord;
}

// —— 种子数据 ——

function seed() {
  const t0 = now() - 3 * 60 * MIN;
  docs.set('1', { id: '1', title: '周报 本周', content: WEEKLY });
  files.set('/workspace/commits.py', 'import subprocess\nfrom collections import Counter\n\n# 统计最近 7 天每天的提交数\nout = subprocess.run(\n    ["git", "log", "--since=7.days", "--format=%ad", "--date=short"],\n    capture_output=True, text=True, check=True,\n).stdout.split()\nfor day, n in sorted(Counter(out).items()):\n    print(f"{day}  {n}")\n');

  sessions.set('demo-main', [
    msg(t0, { role: 'user', content: '这周我主要在忙什么？' }),
    msg(t0 + 20_000, { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'memory_digest', input: { from: '本周一', to: '今天' } }] }),
    msg(t0 + 21_000, { role: 'tool', toolCallId: 'c1', content: '共 86 条（git 23，claude-code 31，shell 32）\n### 订单中心 2.0（54 条）…' }),
    msg(t0 + 40_000, { role: 'assistant', content: '这周主要在 **订单中心 2.0** 上：退款接口幂等改造 [#12]、导出超时修复 [#18]、和支付团队对齐回调重试 [#21]。另外跑通了用 Crab 写周报 [#24]。' }),
    msg(t0 + 60 * MIN, { role: 'user', content: '帮我把本周周报写了，写完让审查员核对证据' }),
    msg(t0 + 60 * MIN + 10_000, { role: 'assistant', content: '', toolCalls: [{ id: 'c2', name: 'work_start', input: { title: '撰写本周周报', assignee: 'writer' } }] }),
    msg(t0 + 60 * MIN + 11_000, { role: 'tool', toolCallId: 'c2', content: '已开始工作' }),
    msg(t0 + 60 * MIN + 15_000, { role: 'assistant', content: '已交给写手起草，写完会让审查员核对证据，再交给你验收。' }),
  ]);

  const w1: DemoWork = {
    id: 'W1WEEKLY', title: '撰写本周周报', assignee: 'reviewer', source: 'chat', actor: OWNER, stage: 'review', brief: '基于本周工作记忆写周报，每条带证据编号；写完交给 reviewer 核对。',
    reports: [{ id: 'r1', status: 'ready', summary: '核查通过：抽查 [#12][#15][#18][#21][#24] 五条证据均真实存在，内容与描述一致。', ts: t0 + 75 * MIN }],
    events: [{ ts: t0 + 60 * MIN, kind: 'created' }, { ts: t0 + 70 * MIN, kind: 'handoff', text: 'writer→reviewer：请核对证据编号' }],
    runs: [{ agent: 'writer', sessionId: 'ws-w1-writer', at: t0 + 60 * MIN }, { agent: 'reviewer', sessionId: 'ws-w1-reviewer', at: t0 + 70 * MIN }],
    sessionId: 'ws-w1-reviewer', createdAt: t0 + 60 * MIN, updatedAt: t0 + 75 * MIN,
    deliverable: { producer: 'writer', text: '', docs: [{ id: '1', title: '周报 本周' }], files: [], verdict: { by: 'reviewer', summary: '核查通过：抽查 [#12][#15][#18][#21][#24] 五条证据均真实存在，内容与描述一致。' } },
  };
  sessions.set('ws-w1-writer', [
    msg(t0 + 60 * MIN, { role: 'user', content: w1.brief }),
    msg(t0 + 62 * MIN, { role: 'assistant', content: '', toolCalls: [{ id: 'w1', name: 'memory_digest', input: { from: '本周一' } }, { id: 'w2', name: 'doc_save', input: { title: '周报 本周', kind: 'weekly' } }] }),
    msg(t0 + 62 * MIN, { role: 'tool', toolCallId: 'w1', content: '共 86 条证据…' }),
    msg(t0 + 68 * MIN, { role: 'tool', toolCallId: 'w2', content: '已保存文档 #1' }),
    msg(t0 + 69 * MIN, { role: 'assistant', content: '', toolCalls: [{ id: 'w3', name: 'handoff', input: { to: 'reviewer', note: '请核对证据编号' } }] }),
    msg(t0 + 69 * MIN, { role: 'tool', toolCallId: 'w3', content: '已交给审查员' }),
  ]);
  sessions.set('ws-w1-reviewer', [
    msg(t0 + 70 * MIN, { role: 'user', content: '写手把这项工作交给你：请核对证据编号' }),
    msg(t0 + 72 * MIN, { role: 'assistant', content: '', toolCalls: [{ id: 'v1', name: 'doc_read', input: { id: 1 } }, { id: 'v2', name: 'memory_search', input: { query: '#12 #15 #18' } }] }),
    msg(t0 + 72 * MIN, { role: 'tool', toolCallId: 'v1', content: WEEKLY.slice(0, 200) }),
    msg(t0 + 73 * MIN, { role: 'tool', toolCallId: 'v2', content: '[#12] 退款接口幂等… [#15] … [#18] 导出超时…' }),
    msg(t0 + 75 * MIN, { role: 'assistant', content: '核查通过：抽查五条证据均真实存在，内容与描述一致。' }),
  ]);

  const w2: DemoWork = {
    id: 'W2RESEAR', title: '对比 SQLite FTS5 与向量检索', assignee: 'researcher', source: 'feishu', actor: { id: 'ou_zhang', name: '张三', kind: 'person' }, stage: 'answer', brief: '对比两种检索在个人知识库场景的优劣，给出选型建议。',
    reports: [{ id: 'r2', status: 'question', summary: '需要确认范围', question: { text: '知识库里的内容以中文为主，还是中英混合？这会影响分词和向量模型的选择。', options: ['只有中文', '中英混合'] }, ts: now() - 25 * MIN }],
    events: [{ ts: now() - 40 * MIN, kind: 'created' }], runs: [{ agent: 'researcher', sessionId: 'ws-w2', at: now() - 40 * MIN }], sessionId: 'ws-w2', createdAt: now() - 40 * MIN, updatedAt: now() - 25 * MIN,
    deliverable: { producer: 'researcher', text: '', docs: [], files: [] },
    trigger: { text: '@Crab 帮我对比一下 SQLite FTS5 和向量检索，个人知识库用哪个好', actor: { id: 'ou_zhang', name: '张三', kind: 'person' }, ts: now() - 41 * MIN },
  };
  sessions.set('ws-w2', [msg(now() - 40 * MIN, { role: 'user', content: w2.brief }), msg(now() - 25 * MIN, { role: 'assistant', content: '我先确认一个范围问题再开始对比。' })]);

  const w3: DemoWork = {
    id: 'W3SCRIPT', title: '统计最近一周每天的提交数', assignee: 'engineer', source: 'chat', actor: OWNER, stage: 'ended', brief: '写脚本统计 git 最近 7 天每天的提交数并运行验证。',
    reports: [{ id: 'r3', status: 'ready', summary: '已写好 /workspace/commits.py，运行通过。', ts: now() - 5 * 60 * MIN }],
    events: [{ ts: now() - 6 * 60 * MIN, kind: 'created' }, { ts: now() - 4 * 60 * MIN, kind: 'accepted' }], runs: [{ agent: 'engineer', sessionId: 'ws-w3', at: now() - 6 * 60 * MIN }], sessionId: 'ws-w3', createdAt: now() - 6 * 60 * MIN, updatedAt: now() - 4 * 60 * MIN,
    ended: { at: now() - 4 * 60 * MIN, by: 'person', outcome: 'done' },
    deliverable: { producer: 'engineer', text: '已写好 `/workspace/commits.py`，运行输出每天的提交数。', docs: [], files: [{ path: '/workspace/commits.py' }] },
  };
  sessions.set('ws-w3', [msg(now() - 6 * 60 * MIN, { role: 'user', content: w3.brief }), msg(now() - 5 * 60 * MIN, { role: 'assistant', content: '已写好 `/workspace/commits.py`，运行输出每天的提交数。' })]);
  for (const w of [w1, w2, w3]) works.set(w.id, w);

  notices.push(
    { id: 'n1', ts: t0 + 60 * MIN + 12_000, kind: 'work_started', text: '撰写本周周报（写手）', workId: 'W1WEEKLY' },
    { id: 'n2', ts: now() - 41 * MIN, kind: 'request', text: '@Crab 帮我对比一下 SQLite FTS5 和向量检索，个人知识库用哪个好', source: 'feishu', actor: { id: 'ou_zhang', name: '张三', kind: 'person' } },
    { id: 'n3', ts: now() - 40 * MIN, kind: 'work_started', text: '对比 SQLite FTS5 与向量检索（研究员）', workId: 'W2RESEAR', source: 'feishu', actor: { id: 'ou_zhang', name: '张三', kind: 'person' } },
    { id: 'n4', ts: now() - 10 * MIN, kind: 'suggestion', text: '建议：起草今天的日报（主动工作处于“只记录”模式，等你确认）' },
  );
  suggestions.push({ id: 'sg1', reason: '规则「日报」', wouldDo: '起草今天的日报\n根据今天的工作记忆写三句话的日报，交给你验收。', ts: now() - 10 * MIN });
}
seed();

// —— 模拟运行 ——

function startRun(sid: string) {
  const r = { events: [] as AgentEvent[], subs: new Set<(e: AgentEvent | null) => void>(), done: false };
  runs.set(sid, r);
  return {
    push(e: AgentEvent) {
      r.events.push(e);
      for (const s of r.subs) s(e);
    },
    end() {
      r.done = true;
      for (const s of r.subs) s(null);
      setTimeout(() => runs.delete(sid), 30_000);
    },
  };
}

async function typeText(run: ReturnType<typeof startRun>, text: string) {
  for (const ch of text.match(/[\s\S]{1,4}/g) ?? []) {
    run.push({ type: 'text', delta: ch });
    await sleep(25);
  }
}

function pickAssignee(text: string): string {
  if (/周报|日报|总结|文档|方案|写一/.test(text)) return 'writer';
  if (/调研|对比|查一|为什么|研究/.test(text)) return 'researcher';
  return 'engineer';
}

async function simulateMain(text: string) {
  const sid = main.sessionId;
  const recs = sessions.get(sid) ?? [];
  recs.push(msg(now(), { role: 'user', content: text }));
  main.running = true;
  emit({ type: 'main', state: { sessionId: sid, running: true } });
  const run = startRun(sid);
  await sleep(500);
  if (/你好|hi|hello|你是谁/i.test(text) || text.length < 6) {
    const reply = '你好，我是 Crab。把事情交给我：简单的我直接回答，耗时的我会派给团队成员在后台并行去做，只在需要你决定或验收时找你。（这是在线演示，数据为虚构）';
    await typeText(run, reply);
    recs.push(msg(now(), { role: 'assistant', content: reply }));
  } else {
    const assignee = pickAssignee(text);
    const wtitle = text.replace(/^(帮我|请|麻烦)/, '').slice(0, 24);
    run.push({ type: 'tool_start', id: 'ws', name: 'work_start', input: { title: wtitle, assignee } });
    const w = createWork(wtitle, text, assignee);
    run.push({ type: 'tool_end', id: 'ws', name: 'work_start', isError: false, output: `已开始工作 ${w.id}` });
    const reply = `已交给${title(assignee)}：${wtitle}。${assignee === 'writer' ? '写完会让审查员核对，' : ''}完成后给你验收。`;
    await typeText(run, reply);
    recs.push(msg(now(), { role: 'assistant', content: '', toolCalls: [{ id: 'ws', name: 'work_start', input: { title: wtitle, assignee } }] }), msg(now(), { role: 'tool', toolCallId: 'ws', content: '已开始工作' }), msg(now(), { role: 'assistant', content: reply }));
    void simulateWork(w, assignee);
  }
  run.push({ type: 'done', text: '' });
  run.end();
  main.running = false;
  emit({ type: 'main', state: { sessionId: sid, running: false } });
}

function createWork(wtitle: string, brief: string, assignee: string, source = 'chat'): DemoWork {
  const w: DemoWork = { id: uid('W'), title: wtitle, assignee, source, actor: OWNER, stage: 'queued', brief, reports: [], events: [{ ts: now(), kind: 'created' }], runs: [], createdAt: now(), updatedAt: now(), deliverable: { producer: assignee, text: '', docs: [], files: [] } };
  works.set(w.id, w);
  notice({ kind: 'work_started', text: `${wtitle}（${title(assignee)}）`, workId: w.id });
  touch(w);
  return w;
}

async function runTurn(w: DemoWork, agent: string, input: string, steps: { tool: string; input: Any; output: string }[], final: string) {
  let s = w.runs.find((r) => r.agent === agent)?.sessionId;
  if (!s) {
    s = `ws-${w.id}-${agent}`;
    w.runs.push({ agent, sessionId: s, at: now() });
    sessions.set(s, []);
  }
  w.sessionId = s;
  w.assignee = agent;
  w.stage = 'working';
  touch(w);
  const recs = sessions.get(s) ?? [];
  recs.push(msg(now(), { role: 'user', content: input }));
  const run = startRun(s);
  await sleep(700);
  run.push({ type: 'thinking', delta: '先理清要交付什么，再取证和动手。' });
  for (const [i, st] of steps.entries()) {
    const id = `${s}-${i}-${now()}`;
    run.push({ type: 'tool_start', id, name: st.tool, input: st.input });
    await sleep(900);
    run.push({ type: 'tool_end', id, name: st.tool, isError: false, output: st.output });
    recs.push(msg(now(), { role: 'assistant', content: '', toolCalls: [{ id, name: st.tool, input: st.input }] }), msg(now(), { role: 'tool', toolCallId: id, content: st.output }));
  }
  if (final) {
    await typeText(run, final);
    recs.push(msg(now(), { role: 'assistant', content: final }));
  }
  run.push({ type: 'done', text: final });
  run.end();
}

function ready(w: DemoWork, summary: string, by: string) {
  const r: WorkReport = { id: uid('r'), status: 'ready', summary, ts: now() };
  w.reports.push(r);
  w.stage = 'review';
  w.events.push({ ts: now(), kind: 'report', text: summary });
  if (by !== w.deliverable.producer) w.deliverable.verdict = { by, summary };
  touch(w);
  notice({ kind: 'work_report', status: 'ready', text: `「${w.title}」待你验收：${summary}`, workId: w.id });
}

async function simulateWork(w: DemoWork, assignee: string, extra = '') {
  await sleep(800);
  if (assignee === 'writer') {
    const id = String(docs.size + 1);
    const content = `# ${w.title}\n\n${extra ? `> 已按意见修改：${extra}\n\n` : ''}1. **先说结论**：开头一句话写清楚做成了什么、影响是什么 [#12]\n2. **用证据说话**：每条进展后面附上可点开的证据编号 [#18]\n3. **风险前置**：问题与风险单列，写明需要谁在什么时候决定 [#21]\n\n（在线演示：内容为虚构）`;
    docs.set(id, { id, title: w.title, content });
    await runTurn(w, 'writer', extra ? `验收未通过，请修改：${extra}` : w.brief, [{ tool: 'memory_digest', input: { from: '本周一', to: '今天' }, output: '共 86 条证据（git 23，claude-code 31，shell 32）…' }, { tool: 'doc_save', input: { title: w.title, kind: 'doc' }, output: `已保存文档 #${id}` }], '');
    w.deliverable = { producer: 'writer', text: '', docs: [{ id, title: w.title }], files: [] };
    w.events.push({ ts: now(), kind: 'handoff', text: 'writer→reviewer：请核对证据编号是否真实、内容是否具体' });
    touch(w);
    await runTurn(w, 'reviewer', '写手把这项工作交给你：请核对证据编号是否真实、内容是否具体', [{ tool: 'doc_read', input: { id } }, { tool: 'memory_search', input: { query: '#12 #18 #21' } }].map((x, i) => ({ ...x, output: i === 0 ? content.slice(0, 120) : '[#12] … [#18] … [#21] …' })), '核查通过：三条建议都有对应证据，表述具体可执行。');
    ready(w, '核查通过：三条建议都有对应证据，表述具体可执行。', 'reviewer');
  } else if (assignee === 'researcher') {
    const answer = '结论：个人知识库以关键词回溯为主时，**SQLite FTS5（三元组分词）**足够且零依赖；需要“意思相近”的召回再叠加向量检索，做混合排序。\n\n| 维度 | FTS5 | 向量检索 |\n| --- | --- | --- |\n| 中文 | 三元组分词可用 | 依赖嵌入模型质量 |\n| 依赖 | 无 | 需要模型或服务 |\n| 召回 | 精确词 | 语义相近 |\n\n（在线演示：内容为虚构）';
    await runTurn(w, 'researcher', extra || w.brief, [{ tool: 'web_fetch', input: { url: 'https://www.sqlite.org/fts5.html' }, output: 'FTS5 is an SQLite virtual table module…' }, { tool: 'memory_search', input: { query: '检索 选型' }, output: '[#30] 之前讨论过记忆检索方案…' }], answer);
    w.deliverable = { producer: 'researcher', text: answer, docs: [], files: [] };
    ready(w, '对比完成，建议 FTS5 为主、向量检索为辅。', 'researcher');
  } else {
    const path = '/workspace/main.py';
    files.set(path, `# ${w.title}\n# 在线演示：内容为虚构\n\ndef main():\n    print("done")\n\n\nif __name__ == "__main__":\n    main()\n`);
    const final = `已完成，交付文件 \`${path}\`。\n\n验证：\`python3 main.py\` 退出码 0，输出 \`done\`。`;
    await runTurn(w, 'engineer', extra ? `验收未通过，请修改：${extra}` : w.brief, [{ tool: 'write_file', input: { path, content: '…' }, output: `已写入 ${path}` }, { tool: 'bash', input: { command: 'python3 main.py' }, output: 'done\n[exit 0]' }], final);
    w.deliverable = { producer: 'engineer', text: final, docs: [], files: [{ path }] };
    ready(w, `已完成，交付 ${path}，运行验证通过。`, 'engineer');
  }
}

// —— 路由 ——

function attention() {
  const list = [...works.values()].filter((w) => ['answer', 'review', 'blocked', 'failed'].includes(w.stage)).map(view);
  return { works: list.sort((a, b) => b.updatedAt - a.updatedAt), suggestions: suggestions.slice() };
}

function mainInfo(): MainInfo {
  return { sessionId: main.sessionId, running: main.running, pending: 0, attention: attention(), activity: { requests: 3, started: works.size, ignored: 0, ended: 1, working: [...works.values()].filter((w) => w.stage === 'working').length } };
}

function detail(w: DemoWork): WorkDetail {
  return {
    ...view(w),
    mandate: { strength: 'explicit', actor: w.actor, source: w.source, scope: '完成请求本身；超出范围、需要设计决定或有不可逆外部影响时停下来问' },
    reports: w.reports,
    events: w.events,
    run: w.stage === 'working' ? 'running' : 'idle',
    runs: w.runs,
    deliverable: { ...w.deliverable, ...(w.runs[0] ? { workspaceSession: w.runs[0].sessionId } : {}) },
    origin: { source: w.source, thread: '', triggerId: '', trigger: w.trigger ?? null },
    live: w.stage === 'working',
  } as unknown as WorkDetail;
}

function members(): Member[] {
  const all = [...works.values()];
  return MEMBERS.map((m) => {
    const mine = all.filter((w) => w.assignee === m.name || w.runs.some((r) => r.agent === m.name));
    return { ...m, working: mine.filter((w) => w.stage === 'working' && w.assignee === m.name).length, queued: 0, needsYou: mine.filter((w) => ['answer', 'review'].includes(w.stage) && w.assignee === m.name).length, done: mine.filter((w) => w.ended?.outcome === 'done').length, total: mine.length, recent: mine.map(view).slice(0, 5) };
  });
}

const SOURCES: SourceView[] = [
  { id: 'chat', label: '对话', evaluates: true, status: { state: 'ok' }, last24h: 4 },
  { id: 'feishu', label: '飞书', evaluates: true, status: { state: 'ok', detail: '已连接：Crab 助手（演示）' }, last24h: 7, feishu: { enabled: true, appId: 'cli_demo', allowed: ['ou_zhang'], openChats: ['oc_team'], secretSet: true, botName: 'Crab 助手' } },
  { id: 'schedule', label: '定时', evaluates: true, status: { state: 'ok', detail: '下次：周五 17:00' }, last24h: 1, rules: [{ id: 'weekly', name: '周报', instruction: '根据本周工作记忆起草周报，完成后交给我验收。', cron: '0 17 * * 5', enabled: true, next: null }, { id: 'daily', name: '日报', instruction: '每个工作日 18:00 把当天的工作整理成三句话的日报。', cron: '0 18 * * 1-5', enabled: true, next: null }] },
  { id: 'local', label: '本机工作痕迹', evaluates: false, status: { state: 'ok' }, last24h: null, local: { lastCollect: { at: now() - 12 * MIN, added: 9, errors: {} }, stats: { total: 1286, bySource: { git: 214, shell: 503, 'claude-code': 388, codex: 97, crab: 41, note: 23, report: 20 } }, sources: {} } },
];

let settings: WorkSettings = { proactive: 'record', concurrency: 3, assessModel: null, rules: SOURCES[2]?.rules ?? [] };

export async function demoApi<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  await sleep(80);
  const url = new URL(path, 'http://demo');
  const p = url.pathname;
  const b = (body ?? {}) as Any;
  const r = (x: unknown) => x as T;
  let m: RegExpExecArray | null;
  if (method === 'GET') {
    if (p === '/api/models') return r({ models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'anthropic', ready: true }, { id: 'gpt-5.5', label: 'GPT-5.5', provider: 'openai', ready: true }], defaultModel: 'claude-opus-5-5' });
    if (p === '/api/main') return r(mainInfo());
    if (p === '/api/main/notices') return r(notices.slice().sort((a, c) => a.ts - c.ts));
    if (p === '/api/work') {
      const f = url.searchParams.get('filter') ?? 'open';
      return r([...works.values()].filter((w) => f === 'all' || (f === 'open' ? !w.ended : Boolean(w.ended))).map(view).sort((a, c) => c.updatedAt - a.updatedAt));
    }
    if ((m = /^\/api\/work\/([^/]+)$/.exec(p))) {
      const w = works.get(m[1] ?? '');
      if (!w) throw new Error('未找到工作');
      return r(detail(w));
    }
    if (p === '/api/agents') return r(members());
    if (p === '/api/sources') return r(SOURCES);
    if (p === '/api/sources/local/triggers') return r([{ id: 12, ts: now() - 2 * 86400000, source: 'git', title: '退款接口幂等改造' }, { id: 18, ts: now() - 86400000, source: 'claude-code', title: '定位导出超时：分页查询缺索引' }].filter((x) => x.title.includes(url.searchParams.get('q') ?? '')));
    if (p === '/api/config') return r({ config: { defaultModel: 'claude-opus-5-5', smallModel: 'gpt-5.5' }, secrets: { ANTHROPIC_API_KEY: true, OPENAI_API_KEY: true, DEEPSEEK_API_KEY: false } });
    if (p === '/api/work-settings') return r(settings);
    if ((m = /^\/api\/sessions\/([^/]+)$/.exec(p))) return r(sessions.get(m[1] ?? '') ?? []);
    if ((m = /^\/api\/sessions\/([^/]+)\/files$/.exec(p))) return r([...files.keys()].map((f) => ({ path: f, dir: false, size: files.get(f)?.length ?? 0 })));
    if ((m = /^\/api\/docs\/([^/]+)$/.exec(p))) {
      const d = docs.get(m[1] ?? '');
      if (!d) throw new Error('不存在');
      return r(d);
    }
    if ((m = /^\/api\/memory\/item\/(\d+)$/.exec(p))) return r({ id: Number(m[1]), ts: now() - 86400000, source: 'git', project: 'order-center', title: `演示证据 #${m[1]}`, content: '这是在线演示中的虚构工作痕迹。真实使用时，这里是 git 提交、终端命令、AI 会话等原始记录。' });
  }
  if (method === 'POST') {
    if (p === '/api/main/messages') {
      void simulateMain(String(b.text ?? ''));
      await sleep(30);
      return r({ sessionId: main.sessionId, running: true, pending: 0 });
    }
    if (p === '/api/main/stop') return r({ stopped: false });
    if ((m = /^\/api\/work\/([^/]+)\/(accept|stop|retry|messages)$/.exec(p))) {
      const w = works.get(m[1] ?? '');
      if (!w) throw new Error('未找到工作');
      const act = m[2];
      if (act === 'accept' || act === 'stop') {
        w.stage = 'ended';
        w.ended = { at: now(), by: 'person', outcome: act === 'accept' ? 'done' : 'stopped' };
        w.events.push({ ts: now(), kind: act === 'accept' ? 'accepted' : 'stopped' });
        touch(w);
        notice({ kind: 'work_ended', text: `「${w.title}」${act === 'accept' ? '已验收完成' : '已叫停'}`, workId: w.id });
      } else {
        const text = String(b.text ?? '请重试');
        w.events.push({ ts: now(), kind: b.kind === 'returned' ? 'returned' : 'message', text });
        const producer = w.deliverable.producer;
        delete w.deliverable.verdict;
        void simulateWork(w, producer === 'reviewer' ? 'writer' : producer, text);
      }
      return r({ stage: w.stage, id: w.id, sessionId: w.sessionId ?? null });
    }
    if (p === '/api/work') {
      const w = createWork(String(b.brief ?? '').slice(0, 24) || '新工作', String(b.brief ?? ''), String(b.assignee ?? 'engineer'));
      void simulateWork(w, w.assignee);
      return r(view(w));
    }
    if ((m = /^\/api\/suggestions\/([^/]+)$/.exec(p))) {
      const i = suggestions.findIndex((s) => s.id === m?.[1]);
      const sg = suggestions.splice(i, 1)[0];
      if (b.action === 'dismiss' || !sg) return r({ work: null });
      const w = createWork('起草今天的日报', sg.wouldDo, 'writer');
      void simulateWork(w, 'writer');
      return r({ work: view(w) });
    }
    if (p === '/api/work-settings') {
      settings = { ...settings, ...(b as Partial<WorkSettings>) };
      return r(settings);
    }
    if (p === '/api/config' || p === '/api/secrets' || p === '/api/sources/feishu' || p.startsWith('/api/rules/') || p === '/api/sources/local/collect' || p.startsWith('/api/approvals/')) {
      return r(p === '/api/secrets' ? { ANTHROPIC_API_KEY: true, OPENAI_API_KEY: true, DEEPSEEK_API_KEY: false } : p === '/api/sources/local/collect' ? { added: 0, errors: {} } : p === '/api/sources/feishu' ? SOURCES[1] : { ok: true });
    }
  }
  throw new Error(`演示模式不支持：${method} ${p}`);
}

export function demoStream(path: string, onEvent: (name: string, data: unknown) => void): { abort: () => void; done: Promise<void> } {
  let abort = () => undefined as void;
  const done = new Promise<void>((resolve, reject) => {
    if (path === '/api/events') {
      const fn = (e: Any) => onEvent('event', e);
      bus.add(fn);
      abort = () => {
        bus.delete(fn);
        resolve();
      };
      return;
    }
    const m = /^\/api\/sessions\/([^/]+)\/live$/.exec(path);
    const run = m ? runs.get(m[1] ?? '') : undefined;
    if (!run || run.done) return reject(new Error('没有正在进行的运行'));
    const fn = (e: AgentEvent | null) => {
      if (e) onEvent('event', e);
      else {
        onEvent('end', {});
        run.subs.delete(fn);
        resolve();
      }
    };
    for (const e of run.events) onEvent('event', e);
    run.subs.add(fn);
    abort = () => {
      run.subs.delete(fn);
      resolve();
    };
  });
  return { abort: () => abort(), done };
}

export async function demoBlob(path: string): Promise<Blob> {
  const url = new URL(path, 'http://demo');
  const f = files.get(url.searchParams.get('path') ?? '');
  if (f === undefined) throw new Error('文件不存在');
  return new Blob([f], { type: 'text/plain' });
}
