/**
 * 专家团（Agent Team）：主理人三路路由 + DAG 阶段屏障并行。
 *   direct    ：主理人直接答复
 *   selective ：只派发给需要的成员（自动补齐其依赖）
 *   full      ：全量拓扑执行
 * 成员在各自子会话中运行，但共享主会话的 /workspace，可以通过文件交接产物。
 */
import type { AgentProfile } from './loop.ts';
import type { MdDef } from './markdown-defs.ts';
import type { AgentRuntime } from './runtime.ts';
import type { AgentEvent, ChatMessage } from './types.ts';

export interface TeamMember {
  readonly name: string;
  /** 引用 .crab/agents/<agent>.md；不填则使用 prompt */
  readonly agent?: string;
  readonly description?: string;
  readonly prompt?: string;
  readonly dependsOn: readonly string[];
  readonly model?: string;
}

export interface TeamDef {
  readonly name: string;
  readonly description: string;
  readonly lead: string;
  readonly members: readonly TeamMember[];
  readonly model?: string;
}

export function teamFromDef(d: MdDef): TeamDef {
  const raw = Array.isArray(d.meta.members) ? d.meta.members : [];
  const members: TeamMember[] = raw.map((m: any) => {
    if (typeof m === 'string') return { name: m, agent: m, dependsOn: [] };
    const deps = m.dependsOn ?? m.depends_on ?? [];
    return {
      name: String(m.name),
      ...(m.agent ? { agent: String(m.agent) } : {}),
      ...(m.description ? { description: String(m.description) } : {}),
      ...(m.prompt ? { prompt: String(m.prompt) } : {}),
      ...(m.model ? { model: String(m.model) } : {}),
      dependsOn: Array.isArray(deps) ? deps.map(String) : String(deps).split(',').map((s) => s.trim()).filter(Boolean),
    };
  });
  return {
    name: d.name,
    description: d.description,
    lead: d.body || `你是「${d.name}」专家团的主理人。`,
    members,
    ...(typeof d.meta.model === 'string' ? { model: d.meta.model } : {}),
  };
}

/** Kahn 拓扑分层；未知依赖、重名或成环时抛错。 */
export function stagesOf(members: readonly TeamMember[]): string[][] {
  const names = new Set<string>();
  for (const m of members) {
    if (names.has(m.name)) throw new Error(`成员重名：${m.name}`);
    names.add(m.name);
  }
  const indeg = new Map<string, number>();
  const next = new Map<string, string[]>();
  for (const m of members) {
    indeg.set(m.name, m.dependsOn.length);
    for (const d of m.dependsOn) {
      if (!names.has(d)) throw new Error(`成员 ${m.name} 依赖了不存在的成员 ${d}`);
      next.set(d, [...(next.get(d) ?? []), m.name]);
    }
  }
  const stages: string[][] = [];
  let frontier = members.filter((m) => m.dependsOn.length === 0).map((m) => m.name);
  let seen = 0;
  while (frontier.length) {
    stages.push(frontier);
    seen += frontier.length;
    const nf: string[] = [];
    for (const n of frontier) {
      for (const c of next.get(n) ?? []) {
        const v = (indeg.get(c) ?? 0) - 1;
        indeg.set(c, v);
        if (v === 0) nf.push(c);
      }
    }
    frontier = nf;
  }
  if (seen !== members.length) throw new Error('成员依赖存在环');
  return stages;
}

function withDeps(members: readonly TeamMember[], chosen: readonly string[]): TeamMember[] {
  const byName = new Map(members.map((m) => [m.name, m]));
  const keep = new Set<string>();
  const visit = (n: string) => {
    if (keep.has(n)) return;
    const m = byName.get(n);
    if (!m) return;
    keep.add(n);
    m.dependsOn.forEach(visit);
  };
  chosen.forEach(visit);
  return members.filter((m) => keep.has(m.name));
}

function extractJson(text: string): any {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = fenced?.[1] ?? text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

async function complete(runtime: AgentRuntime, modelId: string | undefined, system: string, messages: ChatMessage[], signal: AbortSignal, onDelta?: (d: string) => void): Promise<string> {
  const model = runtime.models.resolve(modelId);
  let text = '';
  for await (const ev of model.stream({ system, messages, signal })) {
    if (ev.type === 'text') onDelta?.(ev.delta);
    if (ev.type === 'done') text = ev.message.content;
  }
  return text;
}

export interface TeamRunOptions {
  readonly input: string;
  readonly cwd?: string;
  readonly sessionId?: string;
  readonly signal?: AbortSignal;
  readonly forceRoute?: 'direct' | 'selective' | 'full';
  onEvent(e: AgentEvent): void;
}

export async function runTeam(runtime: AgentRuntime, team: TeamDef, opts: TeamRunOptions): Promise<{ sessionId: string; text: string; route: string }> {
  const signal = opts.signal ?? new AbortController().signal;
  const cwd = opts.cwd ?? process.cwd();
  const lead = `${team.name}·主理人`;
  const sessionId = opts.sessionId && runtime.sessions.exists(opts.sessionId) ? opts.sessionId : runtime.sessions.create({ agent: `team:${team.name}`, cwd });
  opts.onEvent({ type: 'session', sessionId, agent: lead });
  const history = runtime.sessions.history(sessionId).messages.filter((m) => m.role !== 'tool');
  const userMsg: ChatMessage = { role: 'user', content: opts.input };
  runtime.sessions.append(sessionId, { t: 'msg', ts: Date.now(), message: userMsg });

  stagesOf(team.members); // 提前校验 DAG
  const roster = team.members.map((m) => `- ${m.name}${m.dependsOn.length ? `（依赖 ${m.dependsOn.join('、')}）` : ''}：${m.description ?? m.agent ?? ''}`).join('\n');

  // 1) 路由决策
  let route = opts.forceRoute ?? 'full';
  let chosen = team.members.map((m) => m.name);
  let brief = '';
  if (!opts.forceRoute) {
    const decision = await complete(
      runtime,
      team.model,
      `${team.lead}\n\n团队成员：\n${roster}\n\n请决定如何处理用户请求，只输出 JSON：{"route":"direct|selective|full","members":["成员名"],"brief":"给成员的任务说明","answer":"route=direct 时的完整答复"}。简单寒暄或你能直接回答的问题用 direct；只需部分成员时用 selective；复杂任务用 full。`,
      [...history, userMsg],
      signal,
    );
    const parsed = extractJson(decision);
    if (parsed && ['direct', 'selective', 'full'].includes(parsed.route)) {
      route = parsed.route;
      brief = String(parsed.brief ?? '');
      if (route === 'selective' && Array.isArray(parsed.members)) chosen = parsed.members.map(String);
      if (route === 'direct') {
        const answer = String(parsed.answer ?? '');
        opts.onEvent({ type: 'text', delta: answer, agent: lead });
        runtime.sessions.append(sessionId, { t: 'msg', ts: Date.now(), message: { role: 'assistant', content: answer } });
        opts.onEvent({ type: 'done', text: answer, agent: lead });
        return { sessionId, text: answer, route };
      }
    }
  }

  // 2) 阶段屏障并行执行
  const active = route === 'full' ? [...team.members] : withDeps(team.members, chosen);
  const stages = stagesOf(active);
  const outputs = new Map<string, string>();
  const byName = new Map(active.map((m) => [m.name, m]));
  for (let i = 0; i < stages.length; i += 1) {
    const stage = stages[i] ?? [];
    opts.onEvent({ type: 'stage', stage: i + 1, members: stage, agent: lead });
    await Promise.all(
      stage.map(async (name) => {
        const m = byName.get(name);
        if (!m) return;
        const base: AgentProfile = m.agent ? runtime.profile(m.agent, cwd) : { name: m.name, systemPrompt: m.prompt ?? `你是团队成员 ${m.name}。${m.description ?? ''}` };
        // 成员不允许再派发子 Agent，避免递归爆炸
        const allTools = [...runtime.toolNames()].filter((t) => t !== 'task');
        const profile: AgentProfile = {
          ...base,
          name: m.name,
          tools: (base.tools ?? allTools).filter((t) => t !== 'task'),
          ...(m.model ? { model: m.model } : {}),
        };
        const deps = m.dependsOn.map((d) => `## ${d} 的产出\n${outputs.get(d) ?? '（无）'}`).join('\n\n');
        const childId = runtime.sessions.create({ agent: m.name, cwd, parent: sessionId });
        runtime.shareWorkspace(childId, sessionId);
        const res = await runtime.runProfile(
          profile,
          {
            input: `# 用户任务\n${opts.input}\n\n# 主理人说明\n${brief || '按你的职责完成你负责的部分，产出可直接被其他成员使用的结果。'}${deps ? `\n\n# 上游产出\n${deps}` : ''}`,
            cwd,
            sessionId: childId,
            signal,
            depth: 1,
            onEvent: (e) => opts.onEvent('agent' in e ? { ...e, agent: m.name } as AgentEvent : e),
          },
        );
        outputs.set(name, res.text);
      }),
    );
  }

  // 3) 主理人汇总
  const summaryInput = `${opts.input}\n\n以下是团队成员的产出，请整合为给用户的最终答复（保留关键结论与依据，指出分歧和风险）：\n\n${[...outputs].map(([n, t]) => `## ${n}\n${t}`).join('\n\n')}`;
  const final = await complete(runtime, team.model, team.lead, [...history, { role: 'user', content: summaryInput }], signal, (d) => opts.onEvent({ type: 'text', delta: d, agent: lead }));
  runtime.sessions.append(sessionId, { t: 'msg', ts: Date.now(), message: { role: 'assistant', content: final } });
  opts.onEvent({ type: 'done', text: final, agent: lead });
  return { sessionId, text: final, route };
}
