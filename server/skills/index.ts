/**
 * 技能层：技能 = SKILL.md（说明 + 工作流） + 原子工具的组合。
 * 内置技能位于仓库 skills/，用户技能位于 ~/.crab/skills/，项目技能位于 .crab/skills/ 或 .claude/skills/。
 *
 * frontmatter 约定（UI 与 CLI 共用）：
 *   name / description          技能标识与说明（模型据此判断何时使用）
 *   title / icon / category     技能卡片展示
 *   args                        参数表单：- name / label / type(select|text|date) / options / default
 *   prompt                      启动模板，{参数名} 会被替换
 */
import type { AgentRuntime } from '../agent/runtime.ts';
import type { MdDef } from '../agent/markdown-defs.ts';
import type { AgentEvent } from '../agent/types.ts';
import { color, fmtDate, parseArgs, weekRange } from '../core/cli-utils.ts';
import type { Plugin } from '../core/kernel.ts';
import { terminalApprover, terminalRenderer } from '../plugins/agent.ts';

export interface SkillArg {
  readonly name: string;
  readonly label: string;
  readonly type: 'select' | 'text' | 'date';
  readonly options?: readonly string[];
  readonly default?: string;
}

export interface SkillInfo {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly icon: string;
  readonly category: string;
  readonly scope: string;
  readonly args: readonly SkillArg[];
}

export function skillInfo(d: MdDef): SkillInfo {
  const args = Array.isArray(d.meta.args)
    ? (d.meta.args as any[]).filter((a) => a && typeof a === 'object').map((a) => ({
        name: String(a.name),
        label: String(a.label ?? a.name),
        type: (['select', 'text', 'date'].includes(a.type) ? a.type : 'text') as SkillArg['type'],
        ...(Array.isArray(a.options) ? { options: a.options.map(String) } : {}),
        ...(a.default !== undefined ? { default: String(a.default) } : {}),
      }))
    : [];
  return {
    name: d.name,
    title: String(d.meta.title ?? d.name),
    description: d.description,
    icon: String(d.meta.icon ?? 'sparkle'),
    category: String(d.meta.category ?? '通用'),
    scope: d.scope,
    args,
  };
}

/** 动态默认值：this-week / last-week / today / yesterday */
function resolveDefault(v: string | undefined): string {
  if (!v) return '';
  const today = new Date();
  if (v === 'today') return fmtDate(today);
  if (v === 'yesterday') return fmtDate(Date.now() - 86_400_000);
  return v;
}

/** 把周期类参数展开成明确日期，避免模型自己算错 */
export function expandPeriod(value: string): string {
  if (value === '本周') {
    const r = weekRange(0);
    return `本周（${r.label}）`;
  }
  if (value === '上周') {
    const r = weekRange(-1);
    return `上周（${r.label}）`;
  }
  return value;
}

export function buildSkillPrompt(d: MdDef, args: Record<string, string>): string {
  const info = skillInfo(d);
  const values: Record<string, string> = {};
  for (const a of info.args) values[a.name] = expandPeriod(args[a.name] ?? resolveDefault(a.default));
  for (const [k, v] of Object.entries(args)) if (!(k in values)) values[k] = v;
  const template = typeof d.meta.prompt === 'string' ? d.meta.prompt : `执行技能「${info.title}」。`;
  const task = template.replace(/\{(\w+)\}/g, (_m, k: string) => values[k] ?? '').trim();
  const argLines = Object.entries(values)
    .filter(([, v]) => v)
    .map(([k, v]) => `- ${k}: ${v}`)
    .join('\n');
  return `${task}\n\n<skill name="${d.name}">\n${d.body}\n</skill>${argLines ? `\n\n参数：\n${argLines}` : ''}\n\n今天是 ${fmtDate(new Date())}。`;
}

export const skillsPlugin: Plugin = {
  name: 'skills',
  description: '技能：基于原子能力组合的可复用工作流（周报、日报、复盘…）',
  needs: ['runtime'],
  setup(k) {
    const runtime = k.get<AgentRuntime>('runtime');
    const find = (name: string) => {
      const d = runtime.defs('skills').find((s) => s.name === name);
      if (!d) throw new Error(`未找到技能 ${name}（crab skill list 查看）`);
      return d;
    };
    const run = (name: string, args: Record<string, string>, opts: { onEvent: (e: AgentEvent) => void; signal?: AbortSignal; model?: string; sessionId?: string; cwd?: string }) =>
      runtime.run({
        input: buildSkillPrompt(find(name), args),
        workspace: 'session',
        onEvent: opts.onEvent,
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
      });
    k.provide('skills', { run, find, list: () => runtime.defs('skills').map(skillInfo) });

    k.command({
      name: 'skill list',
      summary: '技能列表',
      async run() {
        for (const s of runtime.defs('skills').map(skillInfo)) {
          console.log(`${color.bold(s.name.padEnd(18))} ${s.title} ${color.dim(`[${s.scope}] ${s.description.slice(0, 60)}`)}`);
          if (s.args.length) console.log(color.dim(`${' '.repeat(19)}参数：${s.args.map((a) => `--${a.name}${a.options ? `(${a.options.join('|')})` : ''}`).join(' ')}`));
        }
      },
    });
    k.command({
      name: 'skill run',
      summary: '运行技能',
      usage: 'crab skill run weekly-report --period 上周 --focus "订单中心 2.0"',
      async run(args) {
        const p = parseArgs(args);
        const [name] = p._;
        if (!name) throw new Error(this.usage);
        runtime.interactiveApprover = terminalApprover();
        const values = Object.fromEntries(Object.entries(p.flags).filter(([key]) => key !== 'model').map(([key, v]) => [key, String(v)]));
        await run(name, values, { onEvent: terminalRenderer(), cwd: process.cwd(), ...(typeof p.flags.model === 'string' ? { model: p.flags.model } : {}) });
        process.stdout.write('\n');
      },
    });
    // 常用技能的快捷命令
    k.command({
      name: 'report weekly',
      summary: '生成周报（= crab skill run weekly-report）',
      usage: 'crab report weekly [--period 本周|上周] [--focus 重点]',
      async run(args, kernel) {
        return kernel.commands.get('skill run')?.run(['weekly-report', ...args], kernel);
      },
    });
    k.command({
      name: 'report daily',
      summary: '生成日报（= crab skill run daily-report）',
      async run(args, kernel) {
        return kernel.commands.get('skill run')?.run(['daily-report', ...args], kernel);
      },
    });

    k.route({ method: 'GET', path: '/api/skills', handler: (ctx) => ctx.json(200, runtime.defs('skills').map(skillInfo)) });
    k.route({
      method: 'GET',
      path: '/api/skills/:name',
      handler(ctx) {
        const d = find(ctx.params.name ?? '');
        ctx.json(200, { ...skillInfo(d), body: d.body, file: d.file });
      },
    });
    k.route({
      method: 'POST',
      path: '/api/skills/:name/prompt',
      async handler(ctx) {
        const b = ((await ctx.body()) ?? {}) as { args?: Record<string, string> };
        ctx.json(200, { prompt: buildSkillPrompt(find(ctx.params.name ?? ''), b.args ?? {}) });
      },
    });
  },
};
