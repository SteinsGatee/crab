import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { decide, matchRule } from '../server/agent/permissions.ts';
import { parseFrontmatter } from '../server/agent/markdown-defs.ts';
import { RunManager } from '../server/agent/run-manager.ts';
import { stagesOf } from '../server/agent/team.ts';
import type { ToolDefinition } from '../server/agent/types.ts';
import { weekRange } from '../server/core/cli-utils.ts';
import { deepMerge } from '../server/core/config.ts';
import { Kernel } from '../server/core/kernel.ts';
import { ruleChecks, scoreCase } from '../server/eval/index.ts';
import { OpenAiCompatibleModel, sseData, toOpenAiMessages } from '../server/llm/openai-compatible.ts';
import { toAnthropicMessages, withCacheBreakpoint } from '../server/llm/anthropic.ts';
import { parseZshHistory } from '../server/memory/collectors.ts';
import { PrivacyFilter, redact } from '../server/memory/privacy.ts';
import { MemoryStore } from '../server/memory/store.ts';
import { cronMatches } from '../server/work/sources.ts';

test('kernel: 插件卸载时按逆序撤销全部注册', async () => {
  const k = new Kernel();
  const order: string[] = [];
  await k.use({
    name: 'a',
    setup(kernel) {
      kernel.provide('svc', 1);
      kernel.tool({ name: 't', description: '', parameters: {}, execute: async () => ({ text: '' }) });
      kernel.command({ name: 'x', summary: '', run: async () => undefined });
      return () => {
        order.push('dispose');
      };
    },
  });
  assert.equal(k.get('svc'), 1);
  assert.ok(k.tools.has('t'));
  await k.unload('a');
  assert.equal(k.has('svc'), false);
  assert.equal(k.tools.has('t'), false);
  assert.equal(k.commands.has('x'), false);
  assert.deepEqual(order, ['dispose']);
});

test('kernel: setup 失败时回滚已注册的副作用', async () => {
  const k = new Kernel();
  await assert.rejects(
    k.use({
      name: 'bad',
      setup(kernel) {
        kernel.provide('half', true);
        throw new Error('boom');
      },
    }),
  );
  assert.equal(k.has('half'), false);
});

test('permissions: deny 优先、规则 glob、审批策略', () => {
  const bash: ToolDefinition = { name: 'bash', description: '', parameters: {}, describe: (i) => String(i.command), execute: async () => ({ text: '' }) };
  const read: ToolDefinition = { name: 'read_file', description: '', parameters: {}, readOnly: true, execute: async () => ({ text: '' }) };
  assert.ok(matchRule('bash(git status*)', 'bash', 'git status -s'));
  assert.ok(!matchRule('bash(git status*)', 'bash', 'git push'));
  assert.ok(matchRule('mcp__*', 'mcp__fs__read', ''));
  const base = { sandbox: 'workspace-write' as const, approval: 'on-request' as const, allow: [], deny: ['bash(rm -rf*)'] };
  assert.equal(decide(base, bash, { command: 'rm -rf /' }).decision, 'deny');
  assert.equal(decide(base, bash, { command: 'ls' }).decision, 'allow');
  assert.equal(decide({ ...base, approval: 'untrusted' }, bash, { command: 'ls' }).decision, 'ask');
  assert.equal(decide({ ...base, approval: 'untrusted' }, read, {}).decision, 'allow');
  assert.equal(decide({ ...base, sandbox: 'read-only' }, bash, { command: 'ls' }).decision, 'ask');
  assert.equal(decide({ ...base, approval: 'untrusted', allow: ['bash(git *)'] }, bash, { command: 'git log' }).decision, 'allow');
});

test('privacy: 脱敏常见密钥且不误伤普通文本', () => {
  const out = redact('export OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuv mysql -pS3cretPass -h db password: hunter2 Bearer abcdefghijklmnopqrstuvwxyz');
  assert.ok(!out.includes('abcdefghijklmnopqrstuv'));
  assert.ok(!out.includes('S3cretPass'));
  assert.ok(!out.includes('hunter2'));
  assert.equal(redact('acme-order-platform-center'), 'acme-order-platform-center');
  const f = new PrivacyFilter(['1password']);
  assert.equal(f.apply({ title: '1Password 打开', content: 'x', project: undefined }), null);
  assert.equal(f.dropped, 1);
});

test('memory store: FTS5 中文检索、短词回退、去重、统计', () => {
  const s = new MemoryStore(':memory:');
  const now = Date.now();
  const added = s.add([
    { ts: now, source: 'git', kind: 'commit', title: '订单中心2.0 接口联调', content: '完成 GMV 接口 mock', project: 'platform' },
    { ts: now - 1000, source: 'note', kind: 'note', title: '周会结论', content: '下期不上导出功能' },
  ]);
  assert.equal(added, 2);
  assert.equal(s.add([{ ts: now, source: 'git', kind: 'commit', title: '订单中心2.0 接口联调', content: '完成 GMV 接口 mock', project: 'platform' }]), 0);
  assert.equal(s.search({ query: '接口联调' }).length, 1);
  assert.equal(s.search({ query: '周会' }).length, 1); // 2 字符走 LIKE
  assert.equal(s.search({ query: '订单中心 GMV' }).length, 1);
  assert.equal(s.search({ source: 'note' }).length, 1);
  assert.equal(s.stats().total, 2);
  s.close();
});

test('zsh 历史解析支持多行命令', () => {
  const rows = parseZshHistory(': 1700000000:0;echo a\n: 1700000001:0;docker run \\\n  -it x\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[1]?.cmd, 'docker run \n  -it x');
});

test('team: DAG 分层与环检测', () => {
  const st = stagesOf([
    { name: 'a', dependsOn: [] },
    { name: 'b', dependsOn: ['a'] },
    { name: 'c', dependsOn: ['a'] },
    { name: 'd', dependsOn: ['b', 'c'] },
  ]);
  assert.deepEqual(st, [['a'], ['b', 'c'], ['d']]);
  assert.throws(() => stagesOf([{ name: 'x', dependsOn: ['y'] }, { name: 'y', dependsOn: ['x'] }]), /环/);
  assert.throws(() => stagesOf([{ name: 'x', dependsOn: ['nope'] }]), /不存在/);
});

test('frontmatter: 标量、内联数组、对象列表', () => {
  const { meta, body } = parseFrontmatter(`---
name: t
tools: [bash, read_file]
members:
  - name: 撰写人
    dependsOn: [a, b]
  - name: 评审
---
正文`);
  assert.equal(meta.name, 't');
  assert.deepEqual(meta.tools, ['bash', 'read_file']);
  assert.deepEqual(meta.members, [{ name: '撰写人', dependsOn: ['a', 'b'] }, { name: '评审' }]);
  assert.equal(body, '正文');
});

test('cron 匹配', () => {
  const d = new Date(2026, 11, 4, 17, 0); // 周五 17:00
  assert.ok(cronMatches('0 17 * * 5', d));
  assert.ok(cronMatches('*/30 * * * *', d));
  assert.ok(cronMatches('0 9-18 * * 1-5', d));
  assert.ok(!cronMatches('0 9 * * 1-5', d));
});

test('weekRange 以周一为起点', () => {
  const r = weekRange(0, new Date(2026, 11, 3)); // 周四
  assert.equal(new Date(r.from).getDay(), 1);
  assert.equal(r.to - r.from, 7 * 86_400_000);
});

test('SSE 解析容忍跨包与 CRLF', async () => {
  const enc = new TextEncoder();
  const chunks = ['data: {"a":', '1}\r\n\r\ndata: [DO', 'NE]\n\n'];
  const body = new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
  const out: string[] = [];
  for await (const d of sseData(body)) out.push(d);
  assert.deepEqual(out, ['{"a":1}', '[DONE]']);
});

test('消息转换：OpenAI 回放 reasoning；Anthropic 合并 tool_result 并原样回放 raw', () => {
  const msgs = [
    { role: 'user' as const, content: 'hi' },
    { role: 'assistant' as const, content: '', thinking: 'th', toolCalls: [{ id: '1', name: 'a', input: {} }, { id: '2', name: 'b', input: {} }] },
    { role: 'tool' as const, toolCallId: '1', name: 'a', content: 'r1' },
    { role: 'tool' as const, toolCallId: '2', name: 'b', content: 'r2', isError: true },
  ];
  const oa = toOpenAiMessages('sys', msgs, true) as any[];
  assert.equal(oa[0].role, 'system');
  assert.equal(oa[2].reasoning_content, 'th');
  const an = toAnthropicMessages(msgs, 'x') as any[];
  assert.equal(an.length, 3);
  assert.equal(an[2].content.length, 2);
  assert.equal(an[2].content[1].is_error, true);
  const raw = toAnthropicMessages([{ role: 'assistant', content: 'x', raw: { provider: 'anthropic', model: 'm', content: [{ type: 'thinking', thinking: 't', signature: 's' }] } }], 'm') as any[];
  assert.equal(raw[0].content[0].type, 'thinking');
});

test('eval: 规则断言与打分', () => {
  const checks = ruleChecks({ contains: ['ok'], notContains: ['bad'], toolsUsed: ['bash'], maxToolCalls: 1 }, 'all ok', ['bash']);
  assert.ok(checks.every((c) => c.pass));
  const s = scoreCase([...checks, { name: 'judge', pass: false, score: 0.5, detail: '' }]);
  assert.equal(s.pass, false);
  assert.ok(s.score > 0.8 && s.score < 1);
});

test('run manager：断开订阅不影响运行，可回放', async () => {
  const rm = new RunManager();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const run = rm.start(async (r) => {
    r.emit({ type: 'session', sessionId: 's1', agent: 'a' });
    r.emit({ type: 'text', delta: 'he' });
    r.emit({ type: 'text', delta: 'llo' });
    await gate;
  });
  const unsub = run.subscribe(() => undefined);
  unsub();
  assert.equal(rm.active().length, 1);
  release();
  await new Promise((r) => setTimeout(r, 10));
  const seen: string[] = [];
  rm.get('s1')?.subscribe((e) => seen.push(e ? e.type : 'end'));
  assert.deepEqual(seen, ['session', 'text', 'end']);
  assert.equal((rm.get('s1')?.events[1] as any).delta, 'hello');
});

test('deepMerge：对象递归、数组整体覆盖', () => {
  assert.deepEqual(deepMerge({ a: { b: 1, c: [1] } }, { a: { c: [2] } }), { a: { b: 1, c: [2] } });
});

test('workspace 文件读写拒绝越界', async () => {
  const { LocalSandbox } = await import('../server/sandbox/sandbox.ts');
  const root = mkdtempSync(join(tmpdir(), 'crab-ws-'));
  const sb = new LocalSandbox({ root, skillsDir: join(root, 'skills'), mode: 'workspace-write', network: false });
  const ws = sb.workspace('t1');
  ws.write('/workspace/a.txt', 'x');
  assert.equal(ws.read('a.txt').toString(), 'x');
  assert.throws(() => ws.read('/etc/passwd'), /禁止访问/);
  assert.throws(() => ws.read('/workspace/../../etc/passwd'), /禁止访问/);
  assert.throws(() => ws.write('/opt/skills/x', 'y'), /只读/);
  writeFileSync(join(ws.hostDir, 'b.txt'), 'y');
  assert.equal(ws.list('/workspace').some((e) => e.path === '/workspace/b.txt'), true);
});

test('沙箱进程：可写工作区、禁止写宿主与读敏感目录（macOS Seatbelt / Linux bwrap）', async (t) => {
  const { LocalSandbox, detectBackend } = await import('../server/sandbox/sandbox.ts');
  if (detectBackend() === 'none') return t.skip('无可用隔离后端');
  const root = mkdtempSync(join(tmpdir(), 'crab-sb-'));
  const sb = new LocalSandbox({ root, skillsDir: join(root, 'skills'), mode: 'workspace-write', network: false });
  const ws = sb.workspace('t2');
  const ok = await ws.exec('echo hi > /workspace/x.txt && cat /workspace/x.txt && cd /workspace && mkdir -p sub && cd sub');
  assert.equal(ok.exitCode, 0, `沙箱执行失败（${ok.backend}）：${ok.stderr || ok.stdout}`);
  assert.match(ok.stdout, /hi/);
  assert.equal(ws.currentDir, '/workspace/sub');
  const outsidePath = join(tmpdir(), '..', 'crab-should-not-exist');
  const outside = await ws.exec(`touch ${outsidePath}`);
  assert.notEqual(outside.exitCode, 0, '工作区以外的写入应当失败');
  assert.ok(!existsSync(outsidePath), '宿主上不应出现该文件');
  const timeout = await ws.exec('sleep 5', { timeoutMs: 300 });
  assert.equal(timeout.timedOut, true);
});

test('OpenAI 适配器：网络错误与 5xx 重试、4xx 不重试、GPT 使用 max_completion_tokens', async () => {
  const sse = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n';
  let calls = 0;
  let sentBody: Record<string, unknown> = {};
  const flaky = (async (_url: string, init: RequestInit) => {
    calls++;
    sentBody = JSON.parse(String(init.body));
    if (calls === 1) throw new TypeError('fetch failed');
    if (calls === 2) return new Response('busy', { status: 503, headers: { 'retry-after': '0' } });
    return new Response(sse, { status: 200 });
  }) as unknown as typeof fetch;
  const m = new OpenAiCompatibleModel({ id: 'g', provider: 'openai', model: 'gpt-x', apiKey: 'k', baseUrl: 'http://x', fetchImpl: flaky });
  let text = '';
  for await (const e of m.stream({ system: '', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 })) if (e.type === 'done') text = e.message.content;
  assert.equal(text, 'ok');
  assert.equal(calls, 3);
  assert.equal(sentBody.max_completion_tokens, 10);
  assert.equal(sentBody.max_tokens, undefined);

  let badCalls = 0;
  const bad = (async () => (badCalls++, new Response('nope', { status: 401 }))) as unknown as typeof fetch;
  const m2 = new OpenAiCompatibleModel({ id: 'd', provider: 'deepseek', model: 'x', apiKey: 'k', baseUrl: 'http://x', fetchImpl: bad });
  await assert.rejects(async () => {
    for await (const _ of m2.stream({ system: '', messages: [{ role: 'user', content: 'hi' }] })) void _;
  }, /HTTP 401/);
  assert.equal(badCalls, 1);
});

test('Anthropic 滚动缓存断点：加在最后一条消息的最后一个可缓存块上，不改入参', () => {
  const msgs = [
    { role: 'user', content: '你好' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'x', signature: 's' }, { type: 'text', text: '在' }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] },
  ];
  const out = withCacheBreakpoint(msgs) as any[];
  assert.deepEqual(out[2].content[0].cache_control, { type: 'ephemeral' });
  assert.equal((msgs[2]?.content as any[])[0].cache_control, undefined);
  const thinkingLast = withCacheBreakpoint([{ role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'thinking', thinking: 'b' }] }]) as any[];
  assert.ok(thinkingLast[0].content[0].cache_control);
  assert.equal(thinkingLast[0].content[1].cache_control, undefined);
  const str = withCacheBreakpoint([{ role: 'user', content: 'hi' }]) as any[];
  assert.deepEqual(str[0].content, [{ type: 'text', text: 'hi', cache_control: { type: 'ephemeral' } }]);
});

test('Linux 沙箱根目录：逐项只读绑定，挂载点与其父目录不整体只读（否则 /workspace 建不出来）', async () => {
  const { linuxRootMounts } = await import('../server/sandbox/sandbox.ts');
  const args = linuxRootMounts(['/workspace', '/opt/skills']);
  const pairs = args.join(' ');
  assert.ok(!pairs.includes('--ro-bind / /'));
  assert.ok(!/--ro-bind \/(proc|dev|tmp) /.test(pairs));
  assert.ok(!pairs.includes('--ro-bind /workspace'));
  if (args.includes('--tmpfs')) assert.ok(!pairs.includes('--ro-bind /opt /opt'));
  assert.ok(args.includes('--tmpfs') && args[args.indexOf('--tmpfs') + 1] === '/opt');
});
