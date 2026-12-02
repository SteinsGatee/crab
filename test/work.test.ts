import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkConfig } from '../server/core/config.ts';
import { WorkEngine, type Executor, type Source, type TurnTarget } from '../server/work/engine.ts';
import { deliverableOf, stageOf, type ChannelAddress, type Trigger } from '../server/work/model.ts';
import { ChatSource, cronMatches, feishuTrigger, nextRun, OWNER, ScheduleSource } from '../server/work/sources.ts';
import { WorkStore } from '../server/work/store.ts';

function cfg(over: Partial<WorkConfig> = {}): WorkConfig {
  return {
    proactive: 'act',
    rules: [{ id: 'weekly', name: '周报', instruction: '起草周报', cron: '0 17 * * 5', enabled: true }],
    concurrency: 2,
    feishu: { enabled: true, appId: 'x', allowed: ['ou_alice'], openChats: ['oc_open'] },
    ...over,
  };
}

/** 假执行器：主 Agent 收到“派：标题”就派工作，带 trigger 的事件派工作并带上 trigger；后台工作按脚本汇报 */
class FakeExecutor implements Executor {
  engine!: WorkEngine;
  mainInputs: string[] = [];
  workInputs = new Map<string, string[]>();
  agents: string[] = [];
  workScript: (id: string, input: string) => Promise<void> | void = (id) => void this.engine.report(id, { status: 'ready', summary: '完成' });
  gate: Promise<void> | undefined;
  artifactHook: ((agent: string, cb: (a: { kind: 'doc' | 'file'; ref: string; title: string }) => void) => void) | undefined;
  workspaceOf: (string | undefined)[] = [];
  outputs: Record<string, string> = {};
  async runTurn(target: TurnTarget, input: string, _signal: AbortSignal, onSession?: (id: string) => void, onArtifact?: (a: { kind: 'doc' | 'file'; ref: string; title: string }) => void): Promise<{ text: string; sessionId: string }> {
    if (target.kind === 'work') this.workspaceOf.push(target.workspaceOf);
    if (target.kind === 'work' && onArtifact) this.artifactHook?.(target.agent ?? '', onArtifact);
    onSession?.(target.kind === 'main' ? 'main-session' : `s-${target.id}-${target.agent}`);
    if (target.kind === 'main') {
      // 工具在本轮内就能凭会话 id 识别主 Agent
      assert.ok(this.engine.isMainSession('main-session'));
      this.mainInputs.push(input);
      const trig = /trigger=([\w-]+)/.exec(input)?.[1];
      const ask = /派：(\S+)/.exec(input)?.[1];
      if (trig) this.engine.startWork({ title: '处理请求', brief: '按请求完成', triggerId: trig });
      else if (ask) this.engine.startWork({ title: ask, brief: `完成 ${ask}` });
      return { text: '好的', sessionId: 'main-session' };
    }
    this.agents.push(target.agent ?? '');
    const list = this.workInputs.get(target.id) ?? [];
    list.push(input);
    this.workInputs.set(target.id, list);
    if (this.gate) await this.gate;
    await this.workScript(target.id, input);
    return { text: this.outputs[target.agent ?? ''] ?? '结果正文', sessionId: `s-${target.id}-${target.agent}` };
  }
}

class FakeFeishu implements Source {
  readonly id = 'feishu';
  readonly label = '飞书';
  readonly evaluates = true;
  sent: { channel: ChannelAddress; text: string }[] = [];
  private readonly c: () => WorkConfig;
  constructor(c: () => WorkConfig) {
    this.c = c;
  }
  allows(t: Trigger): boolean {
    const f = this.c().feishu;
    return f.allowed.includes(t.actor.id) || (t.meta?.chatType !== 'p2p' && f.openChats.includes(String(t.meta?.chatId)));
  }
  async send(channel: ChannelAddress, text: string): Promise<void> {
    this.sent.push({ channel, text });
  }
  status() {
    return { state: 'ok' as const };
  }
}

function setup(over: Partial<WorkConfig> = {}) {
  let c = cfg(over);
  const store = new WorkStore(':memory:');
  const exec = new FakeExecutor();
  const members = [
    { name: 'engineer', title: '工程师' },
    { name: 'writer', title: '写手' },
    { name: 'reviewer', title: '审查员' },
  ];
  const engine = new WorkEngine({ store, config: () => c, executor: exec, members: () => members, assessor: { assess: async () => ({ accept: false, title: '', reason: '无关' }) } });
  exec.engine = engine;
  const feishu = new FakeFeishu(() => c);
  const chat = new ChatSource();
  const schedule = new ScheduleSource(() => c);
  for (const s of [chat, feishu, schedule]) engine.registerSource(s);
  return { engine, exec, feishu, chat, schedule, store, set: (o: Partial<WorkConfig>) => (c = { ...c, ...o }) };
}

function fsTrigger(o: { from: string; text: string; chat?: string; p2p?: boolean; mid: string; root?: string; mention?: boolean }): Trigger {
  const t = feishuTrigger(
    {
      sender: { sender_id: { open_id: o.from }, sender_type: 'user' },
      message: {
        message_id: o.mid,
        ...(o.root ? { root_id: o.root } : {}),
        chat_id: o.chat ?? 'oc_team',
        chat_type: o.p2p ? 'p2p' : 'group',
        message_type: 'text',
        content: JSON.stringify({ text: o.mention ? `@_user_1 ${o.text}` : o.text }),
        create_time: String(Date.now()),
        ...(o.mention ? { mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'Crab' }] } : {}),
      },
    },
    'ou_bot',
  );
  assert.ok(t);
  return t;
}

test('飞书消息翻译：去掉 @机器人、私聊即点名、丢弃机器人消息、群按话题成线程', () => {
  const t = fsTrigger({ from: 'ou_alice', text: '帮我看下报警', mid: 'm1', mention: true });
  assert.equal(t.text, '帮我看下报警');
  assert.equal(t.addressed, true);
  assert.equal(t.thread, 'feishu:oc_team:m1');
  const reply = fsTrigger({ from: 'ou_alice', text: '补充一下', mid: 'm2', root: 'm1' });
  assert.equal(reply.thread, 'feishu:oc_team:m1');
  assert.equal(reply.addressed, false);
  assert.equal(fsTrigger({ from: 'ou_bob', text: 'hi', mid: 'm3', p2p: true }).addressed, true);
  assert.equal(feishuTrigger({ sender: { sender_type: 'app' }, message: { message_id: 'x', chat_id: 'c', chat_type: 'group', message_type: 'text', content: '{"text":"hi"}', create_time: '1' } }, 'ou_bot'), null);
});

test('主对话：你说话 → 主 Agent 派出后台工作 → 汇报待验收 → 验收结束', async () => {
  const { engine, exec, chat } = setup();
  engine.receive(chat.trigger('派：整理周会纪要', 'chat:main'));
  await engine.idle();
  assert.equal(exec.mainInputs.length, 1);
  const [w] = engine.works({ open: true });
  assert.ok(w);
  assert.equal(w.title, '整理周会纪要');
  assert.equal(w.stage, 'review');
  assert.equal(engine.attention().works[0]?.id, w.id);
  assert.deepEqual(
    engine.notices().map((n) => n.kind),
    ['work_started', 'work_report'],
  );
  engine.accept(w.id, OWNER);
  assert.equal(engine.attention().works.length, 0);
  assert.equal(engine.works({ open: false })[0]?.ended?.outcome, 'done');
  // 下一轮主 Agent 能读到未读通知
  engine.say('还有别的吗');
  await engine.idle();
  assert.match(exec.mainInputs[1] ?? '', /<notices>[\s\S]*已验收完成/);
});

test('飞书：允许名单准入、确认一次、结果回到原话题；话题里的追问直接送达工作；重复事件幂等', async () => {
  const { engine, exec, feishu } = setup();
  // 不在名单
  engine.receive(fsTrigger({ from: 'ou_eve', text: '帮我删库', mid: 'e1', mention: true }));
  await engine.idle();
  assert.equal(exec.mainInputs.length, 0);
  assert.equal(engine.notices().at(-1)?.kind, 'ignored');
  // 名单里的人 @ 它
  const t = fsTrigger({ from: 'ou_alice', text: '帮我查一下昨天的报警', mid: 'a1', mention: true });
  assert.equal(engine.receive(t), 'stored');
  assert.equal(engine.receive({ ...t, id: 'dup' }), 'duplicate');
  await engine.idle();
  assert.equal(exec.mainInputs.length, 1);
  const [w] = engine.works({ open: true });
  assert.ok(w);
  assert.equal(w.actor.id, 'ou_alice');
  assert.equal(feishu.sent[0]?.text, '收到，我来处理：处理请求');
  assert.match(feishu.sent[1]?.text ?? '', /完成/);
  // 开放群里任何人 @ 也可以
  engine.receive(fsTrigger({ from: 'ou_bob', text: '帮忙', mid: 'b1', chat: 'oc_open', mention: true }));
  await engine.idle();
  assert.equal(exec.mainInputs.length, 2);
  // 话题追问：直接送达工作，不经过主 Agent
  exec.workScript = (id) => void engine.report(id, { status: 'question', summary: '需要确认', question: { text: '查哪个服务？', options: ['A', 'B'] } });
  engine.receive(fsTrigger({ from: 'ou_alice', text: '只看 A 服务', mid: 'a2', root: 'a1' }));
  await engine.idle();
  assert.equal(exec.mainInputs.length, 2);
  assert.match(exec.workInputs.get(w.id)?.at(-1) ?? '', /只看 A 服务/);
  assert.equal(engine.works({ limit: 10 }).find((x) => x.id === w.id)?.stage, 'answer');
  assert.match(feishu.sent.at(-1)?.text ?? '', /查哪个服务？\n选项：A \/ B/);
});

test('规则：只记录模式下成为建议，一键开始；直接执行模式下立即开工', async () => {
  const { engine, schedule, set } = setup({ proactive: 'record' });
  engine.receive(schedule.trigger('weekly', new Date(2026, 11, 4, 17, 0)));
  await engine.idle();
  assert.equal(engine.works().length, 0);
  const [s] = engine.attention().suggestions;
  assert.ok(s);
  const w = engine.resolveSuggestion(s.id, 'start', OWNER);
  await engine.idle();
  assert.equal(w?.title, '处理请求');
  assert.equal(engine.attention().suggestions.length, 0);
  set({ proactive: 'act' });
  engine.receive(schedule.trigger('weekly', new Date(2026, 11, 11, 17, 0)));
  await engine.idle();
  assert.equal(engine.works().length, 2);
  // 同一分钟重复到点：幂等
  assert.equal(engine.receive(schedule.trigger('weekly', new Date(2026, 11, 11, 17, 0))), 'duplicate');
});

test('并发槽位：超出上限排队；你的消息有保留槽位；叫停撤回授权', async () => {
  const { engine, exec } = setup({ concurrency: 1 });
  let release!: () => void;
  exec.gate = new Promise((r) => (release = r));
  engine.startWork({ title: 'A', brief: 'a' });
  engine.startWork({ title: 'B', brief: 'b' });
  const [b, a] = engine.works({ open: true });
  assert.equal(a?.stage, 'working');
  assert.equal(b?.stage, 'queued');
  // 你给排队中的 B 发消息：占用保留槽位立即开始
  engine.message(b?.id as string, '先做这个', OWNER);
  assert.equal(engine.works({ open: true }).find((x) => x.id === b?.id)?.stage, 'working');
  release();
  exec.gate = undefined;
  await engine.idle();
  assert.ok(engine.works({ open: true }).every((x) => x.stage === 'review'));
  engine.stop(a?.id as string, OWNER, '不需要了');
  assert.throws(() => engine.message(a?.id as string, '继续', OWNER), /叫停/);
});

test('失败如实汇报并可重试；重启后中断的执行带恢复说明重新排队', async () => {
  const { engine, exec, store } = setup();
  exec.workScript = () => {
    throw new Error('网络不可用');
  };
  engine.startWork({ title: 'X', brief: 'x' });
  await engine.idle();
  const [w] = engine.works({ open: true });
  assert.equal(w?.stage, 'failed');
  assert.match(w?.report?.summary ?? '', /网络不可用/);
  exec.workScript = (id) => void engine.report(id, { status: 'ready', summary: '好了' });
  engine.retry(w?.id as string, OWNER);
  await engine.idle();
  assert.equal(engine.works({ open: true })[0]?.stage, 'review');
  // 模拟进程在执行中退出
  const t = store.ticket(w?.id as string);
  assert.ok(t);
  t.run = 'running';
  store.saveTicket(t);
  // 新引擎实例（模拟重启）共享同一存储
  const engine2 = new WorkEngine({ store, config: () => cfg(), executor: exec, assessor: { assess: async () => ({ accept: false, title: '', reason: '' }) } });
  exec.engine = engine2;
  assert.equal(engine2.recover(), 1);
  await engine2.idle();
  assert.match(exec.workInputs.get(w?.id as string)?.at(-1) ?? '', /服务重启/);
});

test('一轮结束没有汇报：视为交付完成、待你验收，最终回复作为摘要', async () => {
  const { engine, exec } = setup();
  exec.workScript = () => undefined;
  engine.startWork({ title: 'Y', brief: 'y' });
  await engine.idle();
  const [w] = engine.works({ open: true });
  assert.equal(w?.stage, 'review');
  assert.equal(w?.report?.summary, '结果正文');
});

test('阶段：等你回答之后你回复了，就不再算等你', () => {
  const base = { id: 'w', title: 't', assignee: 'engineer', runs: [], origin: { source: 'chat', thread: 'x', triggerId: '', decisionId: '' }, threads: [], mandate: { strength: 'explicit' as const, actor: OWNER, source: 'chat', scope: '' }, pending: [], events: [], createdAt: 0, updatedAt: 0 };
  const q = { ...base, run: 'idle' as const, reports: [{ id: 'r', status: 'question' as const, summary: '', ts: 10 }] };
  assert.equal(stageOf(q), 'answer');
  assert.equal(stageOf({ ...q, events: [{ ts: 11, kind: 'message' as const, actor: OWNER }] }), 'idle');
  assert.equal(stageOf({ ...q, run: 'running' as const }), 'working');
});

test('定时：cron 匹配与下一次时间', () => {
  assert.ok(cronMatches('0 17 * * 5', new Date(2026, 11, 4, 17, 0)));
  assert.ok(!cronMatches('0 17 * * 5', new Date(2026, 11, 4, 17, 1)));
  const n = nextRun('0 17 * * 5', new Date(2026, 11, 2, 10, 0));
  assert.equal(new Date(n as number).getDate(), 4);
});

test('团队：按负责人执行；交接给审查员，审查通过待验收；交接回来接着原会话；来回超限转为受阻', async () => {
  const { engine, exec } = setup();
  assert.throws(() => engine.startWork({ title: 'x', brief: 'x', assignee: '不存在' }), /没有成员/);
  exec.workScript = (id) => {
    const t = engine.ticket(id);
    if (t.assignee === 'writer') engine.handoff(id, 'writer', 'reviewer', '请核对证据编号');
    else engine.report(id, { status: 'ready', summary: '核查通过' });
  };
  engine.startWork({ title: '周报', brief: '写周报', assignee: '写手' });
  await engine.idle();
  const [w] = engine.works({ open: true });
  assert.equal(w?.assignee, 'reviewer');
  assert.equal(w?.stage, 'review');
  assert.deepEqual(exec.agents, ['writer', 'reviewer']);
  assert.match(exec.workInputs.get(w?.id as string)?.at(-1) ?? '', /写手把这项工作交给你：请核对证据编号/);
  const t = engine.ticket(w?.id as string);
  assert.deepEqual(t.runs.map((r) => r.agent), ['writer', 'reviewer']);

  // 来回踢皮球：工程师 ↔ 审查员，超过 3 轮转为受阻
  exec.agents = [];
  exec.workScript = (id) => {
    const cur = engine.ticket(id);
    const to = cur.assignee === 'engineer' ? 'reviewer' : 'engineer';
    engine.handoff(id, cur.assignee, to, '还有问题');
  };
  engine.startWork({ title: '改代码', brief: '改', assignee: 'engineer' });
  await engine.idle();
  const pingpong = engine.works({ open: true }).find((x) => x.title === '改代码');
  assert.equal(pingpong?.stage, 'blocked');
  assert.match(pingpong?.report?.summary ?? '', /来回 3 轮/);
  assert.equal(exec.agents.length, 7);
  // 交接回工程师时复用它之前的会话
  const pt = engine.ticket(pingpong?.id as string);
  assert.equal(new Set(pt.runs.map((r) => r.sessionId)).size, 2);
});

test('交付物：审查员汇报待验收时，展示写手的产出（文档、文件、正文），审查结论单列；接手的成员共用工作目录', async () => {
  const { engine, exec } = setup();
  exec.outputs = { writer: '# 本周小结\n完成了 A [#1]', reviewer: '核查通过' };
  exec.artifactHook = (agent, cb) => {
    if (agent === 'writer') {
      cb({ kind: 'doc', ref: '7', title: '本周小结' });
      cb({ kind: 'file', ref: '/workspace/summary.md', title: 'summary.md' });
    }
  };
  exec.workScript = (id) => {
    const t = engine.ticket(id);
    if (t.assignee === 'writer') engine.handoff(id, 'writer', 'reviewer', '请核对');
    else engine.report(id, { status: 'ready', summary: '编号全部真实存在' });
  };
  engine.startWork({ title: '小结', brief: '写小结', assignee: 'writer' });
  await engine.idle();
  const t = engine.ticket(engine.works({ open: true })[0]?.id as string);
  const d = deliverableOf(t);
  assert.equal(d.producer, 'writer');
  assert.match(d.text, /本周小结/);
  assert.deepEqual(d.docs, [{ id: '7', title: '本周小结' }]);
  assert.deepEqual(d.files, [{ path: '/workspace/summary.md' }]);
  assert.deepEqual(d.verdict, { by: 'reviewer', summary: '编号全部真实存在' });
  assert.equal(d.workspaceSession, `s-${t.id}-writer`);
  // 审查员这一轮绑定到写手的工作目录
  assert.deepEqual(exec.workspaceOf, [undefined, `s-${t.id}-writer`]);

  // 写手交接那一轮回复为空、只留下文档：产出者仍是写手
  exec.outputs = { writer: '', reviewer: '核查通过' };
  exec.artifactHook = (agent, cb) => agent === 'writer' && cb({ kind: 'doc', ref: '9', title: '建议' });
  exec.workScript = (id) => {
    const cur = engine.ticket(id);
    if (cur.assignee === 'writer') engine.handoff(id, 'writer', 'reviewer', '请检查');
    else engine.report(id, { status: 'ready', summary: '具体可执行' });
  };
  engine.startWork({ title: '建议', brief: '写建议', assignee: 'writer' });
  await engine.idle();
  const t3 = engine.ticket(engine.works({ open: true }).find((w) => w.title === '建议')?.id as string);
  const d3 = deliverableOf(t3);
  assert.equal(d3.producer, 'writer');
  assert.equal(d3.text, '');
  assert.deepEqual(d3.docs, [{ id: '9', title: '建议' }]);
  assert.equal(d3.verdict?.by, 'reviewer');

  // 自己产出自己汇报：没有审查结论，正文就是自己的产出
  exec.outputs = {};
  exec.artifactHook = undefined;
  exec.workScript = (id) => void engine.report(id, { status: 'ready', summary: '脚本已完成' });
  engine.startWork({ title: '脚本', brief: '写脚本', assignee: 'engineer' });
  await engine.idle();
  const t2 = engine.ticket(engine.works({ open: true }).find((w) => w.title === '脚本')?.id as string);
  const d2 = deliverableOf(t2);
  assert.equal(d2.producer, 'engineer');
  assert.equal(d2.verdict, undefined);
  assert.equal(d2.text, '结果正文');
});
