/**
 * Agent 插件：把对话、headless 执行、会话、专家团、技能、模型、配置、沙箱全部暴露为 CLI 与 HTTP。
 */
import { createInterface } from 'node:readline/promises';
import type { AgentRuntime } from '../agent/runtime.ts';
import { runTeam, stagesOf, teamFromDef } from '../agent/team.ts';
import type { AgentEvent } from '../agent/types.ts';
import { color, flagStr, fmtTime, parseArgs, printJson } from '../core/cli-utils.ts';
import type { ConfigStore, SecretStore } from '../core/config.ts';
import type { HttpContext, Kernel, Plugin } from '../core/kernel.ts';
import { RunManager, type Run } from '../agent/run-manager.ts';
import type { ModelRegistry } from '../llm/registry.ts';
import type { LocalSandbox } from '../sandbox/sandbox.ts';

/** 终端渲染 Agent 事件流 */
export function terminalRenderer(opts: { showThinking?: boolean } = {}): (e: AgentEvent) => void {
  let lastAgent = '';
  let inThinking = false;
  return (e) => {
    const agent = 'agent' in e ? e.agent : undefined;
    if (agent && agent !== lastAgent && (e.type === 'text' || e.type === 'tool_start')) {
      if (lastAgent) process.stdout.write('\n');
      process.stdout.write(color.bold(color.cyan(`\n◆ ${agent}\n`)));
      lastAgent = agent;
    }
    switch (e.type) {
      case 'thinking':
        if (opts.showThinking) {
          if (!inThinking) process.stdout.write(color.dim('\n[思考] '));
          inThinking = true;
          process.stdout.write(color.dim(e.delta));
        }
        break;
      case 'text':
        if (inThinking) process.stdout.write('\n');
        inThinking = false;
        process.stdout.write(e.delta);
        break;
      case 'tool_start':
        process.stdout.write(color.yellow(`\n⏺ ${e.name}`) + color.dim(` ${JSON.stringify(e.input).slice(0, 160)}\n`));
        break;
      case 'tool_end':
        process.stdout.write(color.dim(`  ⎿ ${e.isError ? color.red('失败 ') : ''}${e.output.split('\n').slice(0, 4).join('\n    ').slice(0, 400)}\n`));
        break;
      case 'stage':
        process.stdout.write(color.bold(`\n── 阶段 ${e.stage}：${e.members.join('、')} ──\n`));
        break;
      case 'compacted':
        process.stdout.write(color.dim(`\n[上下文已压缩 ${e.before} → ${e.after} 字符]\n`));
        break;
      case 'error':
        process.stdout.write(color.red(`\n错误：${e.message}\n`));
        break;
      default:
        break;
    }
  };
}

export function terminalApprover(): (req: { tool: string; summary: string; reason: string }) => Promise<boolean> {
  return async (req) => {
    if (!process.stdin.isTTY) return false;
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    const ans = await rl.question(color.yellow(`\n需要确认：${req.tool} ${req.summary}\n原因：${req.reason}\n允许执行？[y/N] `));
    rl.close();
    return /^y(es)?$/i.test(ans.trim());
  };
}

function teams(runtime: AgentRuntime, cwd: string) {
  return runtime.defs('teams', cwd).map(teamFromDef);
}

export const agentPlugin: Plugin = {
  name: 'agent',
  description: '对话、headless 执行、会话、专家团、技能、模型、配置、沙箱',
  needs: ['runtime', 'config', 'secrets', 'models', 'sandbox'],
  setup(k: Kernel) {
    const runtime = k.get<AgentRuntime>('runtime');
    const config = k.get<ConfigStore>('config');
    const secrets = k.get<SecretStore>('secrets');
    const models = k.get<ModelRegistry>('models');
    const sandbox = k.get<LocalSandbox>('sandbox');
    const runs = new RunManager();
    k.provide('runs', runs);

    /** 把运行事件转发到 SSE；客户端断开只取消订阅，不影响运行 */
    const pipeRun = (run: Run, ctx: HttpContext, replay: boolean) =>
      new Promise<void>((resolve) => {
        const stream = ctx.sse();
        const unsub = run.subscribe((e) => {
          if (e) stream.send('event', e);
          else {
            stream.send('end', { sessionId: run.sessionId });
            stream.end();
            resolve();
          }
        }, replay);
        stream.signal.addEventListener('abort', () => {
          unsub();
          resolve();
        });
      });

    // —— CLI：对话 ——
    k.command({
      name: 'chat',
      summary: '交互式对话（在当前目录工作，/workspace = 当前目录）',
      usage: 'crab chat [首条消息] [--agent 名称] [--model id] [--resume 会话id] [--thinking]',
      async run(args) {
        const p = parseArgs(args, ['thinking']);
        runtime.interactiveApprover = terminalApprover();
        let sessionId = flagStr(p, 'resume');
        const render = terminalRenderer({ showThinking: Boolean(p.flags.thinking) });
        const commands = runtime.defs('commands');
        const send = async (input: string) => {
          const ac = new AbortController();
          const onSig = () => ac.abort();
          process.once('SIGINT', onSig);
          try {
            const res = await runtime.run({
              input,
              cwd: process.cwd(),
              workspace: 'project',
              ...(sessionId ? { sessionId } : {}),
              ...(flagStr(p, 'agent') ? { agent: flagStr(p, 'agent') as string } : {}),
              ...(flagStr(p, 'model') ? { model: flagStr(p, 'model') as string } : {}),
              signal: ac.signal,
              onEvent: render,
            });
            sessionId = res.sessionId;
            process.stdout.write(color.dim(`\n\n[${res.usage.inputTokens}↑ ${res.usage.outputTokens}↓ · 会话 ${res.sessionId}]\n`));
          } catch (error) {
            if (ac.signal.aborted) process.stdout.write(color.dim('\n[已中断]\n'));
            else process.stdout.write(color.red(`\n${error instanceof Error ? error.message : String(error)}\n`));
          } finally {
            process.off('SIGINT', onSig);
          }
        };
        if (p._.length) await send(p._.join(' '));
        if (!process.stdin.isTTY) return;
        console.log(color.dim('输入消息回车发送；/exit 退出，/new 新会话，/help 查看斜杠命令'));
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        for (;;) {
          const line = (await rl.question(color.bold('\n› '))).trim();
          if (!line) continue;
          if (line === '/exit' || line === '/quit') break;
          if (line === '/new') {
            sessionId = undefined;
            console.log(color.dim('已开始新会话'));
            continue;
          }
          if (line === '/help') {
            console.log(['/new', '/exit', ...commands.map((c) => `/${c.name}  ${c.description}`)].join('\n'));
            continue;
          }
          const slash = /^\/(\S+)\s*([\s\S]*)$/.exec(line);
          const cmd = slash ? commands.find((c) => c.name === slash[1]) : undefined;
          rl.pause();
          await send(cmd ? cmd.body.replaceAll('$ARGUMENTS', slash?.[2] ?? '') : line);
          rl.resume();
        }
        rl.close();
      },
    });

    k.command({
      name: 'exec',
      summary: '非交互执行一个任务（适合脚本/CI），--json 输出 JSONL 事件流',
      usage: 'crab exec "任务" [--json] [--agent 名称] [--model id] [--yes 自动批准] [--resume id]',
      async run(args) {
        const p = parseArgs(args, ['json', 'yes']);
        const input = p._.join(' ') || (process.stdin.isTTY ? '' : await new Response(process.stdin as any).text());
        if (!input.trim()) throw new Error('缺少任务内容');
        runtime.interactiveApprover = async () => Boolean(p.flags.yes);
        const json = Boolean(p.flags.json);
        const render = json ? (e: AgentEvent) => process.stdout.write(`${JSON.stringify(e)}\n`) : terminalRenderer();
        const res = await runtime.run({
          input,
          cwd: process.cwd(),
          workspace: 'project',
          ...(flagStr(p, 'resume') ? { sessionId: flagStr(p, 'resume') as string } : {}),
          ...(flagStr(p, 'agent') ? { agent: flagStr(p, 'agent') as string } : {}),
          ...(flagStr(p, 'model') ? { model: flagStr(p, 'model') as string } : {}),
          onEvent: render,
        });
        if (!json) process.stdout.write('\n');
        return res.text ? 0 : 1;
      },
    });

    // —— CLI：会话 / Agent / 专家团 / 技能 ——
    k.command({
      name: 'sessions',
      summary: '最近会话',
      async run() {
        for (const s of runtime.sessions.list(30)) console.log(`${s.id}  ${color.dim(fmtTime(s.updatedAt))}  ${color.cyan(s.agent.padEnd(12))} ${s.title}`);
      },
    });
    k.command({
      name: 'agents',
      summary: '可用 Agent（内置 + .crab/agents）',
      async run() {
        for (const a of runtime.defs('agents')) console.log(`${color.bold(a.name.padEnd(20))} ${a.description} ${color.dim(a.scope)}`);
        console.log(`${color.bold('crab'.padEnd(20))} 内置主 Agent`);
      },
    });
    k.command({
      name: 'skills',
      summary: '可用技能（.crab/skills、.claude/skills、~/.crab/skills）',
      async run() {
        for (const s of runtime.defs('skills')) console.log(`${color.bold(s.name.padEnd(24))} ${s.description}`);
      },
    });
    k.command({
      name: 'team list',
      summary: '专家团列表',
      async run() {
        for (const t of teams(runtime, process.cwd())) {
          console.log(`${color.bold(t.name)}  ${t.description}`);
          stagesOf(t.members).forEach((s, i) => console.log(color.dim(`  阶段${i + 1}: ${s.join(' ∥ ')}`)));
        }
      },
    });
    k.command({
      name: 'team run',
      summary: '运行专家团',
      usage: 'crab team run <团队名> "任务" [--route direct|selective|full]',
      async run(args) {
        const p = parseArgs(args);
        const [name, ...rest] = p._;
        const team = teams(runtime, process.cwd()).find((t) => t.name === name);
        if (!team) throw new Error(`未找到专家团 ${name}（在 .crab/teams/ 或 ~/.crab/teams/ 下定义）`);
        runtime.interactiveApprover = terminalApprover();
        const route = flagStr(p, 'route') as 'direct' | 'selective' | 'full' | undefined;
        await runTeam(runtime, team, { input: rest.join(' '), cwd: process.cwd(), onEvent: terminalRenderer(), ...(route ? { forceRoute: route } : {}) });
        process.stdout.write('\n');
      },
    });

    // —— CLI：模型 / 密钥 / 配置 / 沙箱 ——
    k.command({
      name: 'models',
      summary: '模型列表与可用状态',
      async run() {
        const def = config.load().defaultModel;
        for (const m of models.list()) console.log(`${m.ready ? color.green('●') : color.dim('○')} ${m.id.padEnd(22)} ${m.label}${m.id === def ? color.cyan(' (默认)') : ''}${m.missingKey ? color.dim(` 缺少 ${m.missingKey}`) : ''}`);
      },
    });
    k.command({
      name: 'secrets set',
      summary: '保存密钥到 ~/.crab/secrets.json（0600）',
      usage: 'crab secrets set ANTHROPIC_API_KEY [值，省略则从 stdin 读取]',
      async run(args) {
        const [name, value] = args;
        if (!name) throw new Error(this.usage);
        let v = value;
        if (!v && !process.stdin.isTTY) {
          // 管道输入：读完整个 stdin（不依赖结尾换行）
          const chunks: Buffer[] = [];
          for await (const c of process.stdin) chunks.push(c as Buffer);
          v = Buffer.concat(chunks).toString('utf8');
        } else if (!v) {
          const rl = createInterface({ input: process.stdin, output: process.stderr });
          v = await rl.question(`${name}: `);
          rl.close();
        }
        secrets.set(name, v.trim());
        console.log('已保存');
      },
    });
    k.command({ name: 'secrets status', summary: '密钥配置状态（不显示明文）', run: async () => printJson(secrets.status()) });
    k.command({
      name: 'config get',
      summary: '查看配置',
      usage: 'crab config get [路径，如 permissions.sandbox]',
      async run(args) {
        let v: any = config.load();
        for (const part of (args[0] ?? '').split('.').filter(Boolean)) v = v?.[part];
        printJson(v);
      },
    });
    k.command({
      name: 'config set',
      summary: '修改用户配置（值按 JSON 解析，失败则作为字符串）',
      usage: 'crab config set permissions.sandbox read-only',
      async run(args) {
        const [path, raw] = args;
        if (!path || raw === undefined) throw new Error(this.usage);
        let value: unknown = raw;
        try {
          value = JSON.parse(raw);
        } catch {
          // 字符串
        }
        const patch: any = {};
        let cur = patch;
        const parts = path.split('.');
        parts.forEach((p, i) => {
          if (i === parts.length - 1) cur[p] = value;
          else cur = cur[p] = {};
        });
        config.update(patch);
        console.log(`已设置 ${path}`);
      },
    });
    k.command({
      name: 'sandbox exec',
      summary: '在沙箱中执行命令（调试用）',
      usage: 'crab sandbox exec "命令" [--network]',
      async run(args) {
        const p = parseArgs(args, ['network']);
        const ws = sandbox.bindProject(`cli-${process.pid}`, process.cwd());
        const res = await ws.exec(p._.join(' '), { onOutput: (c) => process.stdout.write(c), ...(p.flags.network ? { network: true } : {}) });
        return res.exitCode;
      },
    });
    k.command({ name: 'sandbox status', summary: '沙箱状态', run: async () => printJson(sandbox.describe()) });

    // —— HTTP ——
    k.route({ method: 'GET', path: '/api/models', handler: (ctx) => ctx.json(200, { models: models.list(), defaultModel: config.load().defaultModel }) });
    k.route({
      method: 'GET',
      path: '/api/config',
      handler: (ctx) => ctx.json(200, { config: config.load(), secrets: secrets.status(), sandbox: sandbox.describe() }),
    });
    k.route({
      method: 'POST',
      path: '/api/config',
      async handler(ctx) {
        ctx.json(200, config.update(await ctx.body()));
      },
    });
    k.route({
      method: 'POST',
      path: '/api/secrets',
      async handler(ctx) {
        const b = (await ctx.body()) as { name?: string; value?: string };
        if (!b?.name) return ctx.json(400, { error: 'name 必填' });
        secrets.set(b.name, b.value ?? '');
        ctx.json(200, secrets.status());
      },
    });
    k.route({ method: 'GET', path: '/api/sessions', handler: (ctx) => ctx.json(200, runtime.sessions.list(100)) });
    k.route({
      method: 'GET',
      path: '/api/sessions/:id',
      handler(ctx) {
        try {
          ctx.json(200, runtime.sessions.read(ctx.params.id ?? ''));
        } catch (error) {
          ctx.json(404, { error: error instanceof Error ? error.message : String(error) });
        }
      },
    });
    k.route({
      method: 'GET',
      path: '/api/sessions/:id/files',
      handler(ctx) {
        try {
          ctx.json(200, runtime.workspace(ctx.params.id ?? '').list(ctx.query.get('path') ?? '/workspace'));
        } catch (error) {
          ctx.json(400, { error: error instanceof Error ? error.message : String(error) });
        }
      },
    });
    k.route({
      method: 'GET',
      path: '/api/sessions/:id/file',
      handler(ctx) {
        try {
          const buf = runtime.workspace(ctx.params.id ?? '').read(ctx.query.get('path') ?? '');
          ctx.raw.res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff' });
          ctx.raw.res.end(buf);
        } catch (error) {
          ctx.json(400, { error: error instanceof Error ? error.message : String(error) });
        }
      },
    });
    k.route({
      method: 'POST',
      path: '/api/chat',
      async handler(ctx) {
        const b = (await ctx.body()) as { input?: string; sessionId?: string; agent?: string; model?: string; team?: string; skill?: string; args?: Record<string, string>; title?: string };
        if (b?.skill) {
          const skills = k.get<{ find: (n: string) => import('../agent/markdown-defs.ts').MdDef }>('skills');
          const { buildSkillPrompt } = await import('../skills/index.ts');
          b.input = buildSkillPrompt(skills.find(b.skill), b.args ?? {});
        } else if (b?.input?.startsWith('/')) {
          const slash = /^\/(\S+)\s*([\s\S]*)$/.exec(b.input.trim());
          const cmd = slash ? runtime.defs('commands').find((c) => c.name === slash[1]) : undefined;
          if (cmd) {
            b.title ??= b.input.trim().slice(0, 40);
            b.input = cmd.body.replaceAll('$ARGUMENTS', slash?.[2] ?? '');
          }
        }
        if (!b?.input) return ctx.json(400, { error: 'input 必填' });
        const input = b.input;
        const title = b.title;
        if (b.sessionId && runs.get(b.sessionId) && !runs.get(b.sessionId)?.done) return ctx.json(409, { error: '该会话正在运行中' });
        const run = runs.start(async (r) => {
          r.title = title;
          if (b.team) {
            const team = teams(runtime, process.cwd()).find((t) => t.name === b.team);
            if (!team) throw new Error(`未找到专家团 ${b.team}`);
            await runTeam(runtime, team, { input, signal: r.controller.signal, onEvent: r.emit, ...(b.sessionId ? { sessionId: b.sessionId } : {}) });
          } else {
            await runtime.run({
              input,
              workspace: 'session',
              signal: r.controller.signal,
              onEvent: (e) => {
                if (e.type === 'session' && title && !b.sessionId) runtime.sessions.append(e.sessionId, { t: 'title', ts: Date.now(), title });
                r.emit(e);
              },
              ...(b.sessionId ? { sessionId: b.sessionId } : {}),
              ...(b.agent ? { agent: b.agent } : {}),
              ...(b.model ? { model: b.model } : {}),
            });
          }
        });
        await pipeRun(run, ctx, true);
      },
    });
    k.route({ method: 'GET', path: '/api/runs', handler: (ctx) => ctx.json(200, runs.active()) });
    k.route({
      method: 'GET',
      path: '/api/sessions/:id/live',
      async handler(ctx) {
        const run = runs.get(ctx.params.id ?? '');
        if (!run) return ctx.json(404, { error: '没有正在进行的运行' });
        await pipeRun(run, ctx, true);
      },
    });
    k.route({
      method: 'POST',
      path: '/api/sessions/:id/stop',
      handler: (ctx) => ctx.json(200, { stopped: runs.stop(ctx.params.id ?? '') }),
    });
    k.route({
      method: 'POST',
      path: '/api/approvals/:id',
      async handler(ctx) {
        const b = (await ctx.body()) as { ok?: boolean };
        ctx.json(200, { resolved: runtime.resolveApproval(ctx.params.id ?? '', Boolean(b?.ok)) });
      },
    });
    k.route({
      method: 'GET',
      path: '/api/catalog',
      async handler(ctx) {
        const { skillInfo } = await import('../skills/index.ts');
        ctx.json(200, {
          agents: runtime.profiles().map((p) => ({ name: p.name, tools: p.tools ?? null, model: p.model ?? null })),
          teams: teams(runtime, process.cwd()).map((t) => ({ ...t, stages: stagesOf(t.members) })),
          skills: runtime.defs('skills').map((s) => skillInfo(s)),
          commands: runtime.defs('commands').map((c) => ({ name: c.name, description: c.description })),
          tools: [...k.tools.values()].map((t) => ({ name: t.name, description: t.description, readOnly: Boolean(t.readOnly) })),
          plugins: k.plugins.map((pl) => ({ name: pl.name, description: pl.description ?? '' })),
        });
      },
    });
  },
};
