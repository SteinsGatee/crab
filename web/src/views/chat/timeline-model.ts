import type { ApprovalRequest, SessionRecord, TodoItem } from '@/types';

export const CHAT_SUGGESTIONS: {
  title: string;
  desc: string;
  prompt?: string;
  skill?: string;
  args?: Record<string, string>;
}[] = [
  {
    title: '这周我都做了什么？',
    desc: '检索工作记忆，按项目汇总并标注证据',
    prompt: '帮我回顾一下这周的工作，按项目分组列出主要进展，并标注证据。',
  },
  {
    title: '生成本周周报',
    desc: '技能 · 基于工作记忆自动撰写结构化周报',
    skill: 'weekly-report',
    args: { period: '本周' },
  },
  {
    title: '分析一份数据',
    desc: '在沙箱里用 Python 处理数据并产出报告',
    prompt:
      '在 /workspace 下生成一份示例销售数据 CSV，用 Python 分析各品类趋势，把结论写成 markdown 报告放到 /workspace/artifacts/。',
  },
  {
    title: '调研一个技术问题',
    desc: '拆解任务、并行子 Agent 协同对比选型',
    prompt: '对比 SQLite FTS5 与向量检索在个人知识库场景的优劣，给出选型建议。',
  },
];

export interface SlashItem {
  name: string;
  description: string;
  fill?: string;
  run?: () => void;
}

export type TurnSegment =
  | { kind: 'thinking'; id: string; content: string; collapsed: boolean }
  | { kind: 'text'; id: string; content: string; streaming: boolean }
  | {
      kind: 'tool';
      id: string;
      toolId: string;
      name: string;
      input: Record<string, unknown>;
      output: string;
      done: boolean;
      isError: boolean;
    }
  | {
      kind: 'approval';
      id: string;
      approvalId: string;
      request: ApprovalRequest;
      decided?: 'allowed' | 'denied';
    }
  | { kind: 'error'; id: string; message: string };

export type TimelineNode =
  | { type: 'user'; id: string; content: string; skillName?: string }
  | { type: 'divider'; id: string; label: string; summary?: string }
  | {
      type: 'assistant';
      id: string;
      agentKey: string;
      segments: TurnSegment[];
      finished: boolean;
      rated?: 'up' | 'down';
    };

export function greeting(): string {
  const hr = new Date().getHours();
  if (hr < 6) return '夜深了，还在忙？';
  if (hr < 12) return '早上好，今天推进哪块工作？';
  if (hr < 14) return '中午好，需要帮你整理进展吗？';
  if (hr < 18) return '下午好，需要回顾本周进展或调度专家团吗？';
  return '晚上好，今天想复盘或推进什么任务？';
}

export function titleOfRecords(recs: SessionRecord[]): string {
  const titleRec = [...recs].reverse().find((r) => r.t === 'title');
  if (titleRec && titleRec.t === 'title') return titleRec.title;
  const userRec = recs.find((r) => r.t === 'msg' && r.message.role === 'user');
  if (userRec && userRec.t === 'msg' && userRec.message.role === 'user') {
    const sk = /<skill name="([^"]+)">/.exec(userRec.message.content);
    if (sk) {
      return (
        userRec.message.content.split('<skill ')[0]?.trim() || sk[1] || '对话'
      );
    }
    return userRec.message.content.slice(0, 40);
  }
  return '对话';
}

export function toolIconName(name: string): string {
  if (name === 'bash') return 'terminal';
  if (name.startsWith('memory')) return 'memory';
  if (name.startsWith('rpc')) return 'rpc';
  if (name === 'task') return 'team';
  if (name === 'generate_report') return 'report';
  if (
    name.includes('file') ||
    name === 'glob' ||
    name === 'grep' ||
    name === 'list_dir'
  ) {
    return 'file';
  }
  return 'wrench';
}

export function summarizeToolInput(
  input: Record<string, unknown> | undefined,
): string {
  if (!input) return '';
  const v =
    input.command ??
    input.path ??
    input.pattern ??
    input.query ??
    input.url ??
    input.prompt ??
    input.fullMethodName ??
    input.name ??
    '';
  return String(v).replace(/\s+/g, ' ').slice(0, 120);
}

export function displayAgentLabel(agentMeta: string): string {
  if (!agentMeta || agentMeta === 'crab') return 'Crab';
  if (agentMeta === 'subagent') return '子 Agent';
  if (agentMeta.startsWith('team:')) return `${agentMeta.slice(5)}·主理人`;
  return agentMeta;
}

export function buildHistoryTimeline(recs: SessionRecord[]): {
  nodes: TimelineNode[];
  todos: TodoItem[] | null;
  agentMeta: string;
} {
  const nodes: TimelineNode[] = [];
  const meta = recs.find((r) => r.t === 'meta');
  const agentMeta = meta && meta.t === 'meta' ? meta.agent : 'crab';
  const defaultAssistantLabel = displayAgentLabel(agentMeta);

  const toolResults = new Map<string, { content: string; isError: boolean }>();
  for (const r of recs) {
    if (r.t === 'msg' && r.message.role === 'tool') {
      toolResults.set(r.message.toolCallId, {
        content: r.message.content,
        isError: Boolean(r.message.isError),
      });
    }
  }

  let lastTodos: TodoItem[] | null = null;
  let seq = 0;

  for (const r of recs) {
    if (r.t === 'todo') {
      lastTodos = r.todos;
      continue;
    }
    if (r.t === 'compact') {
      nodes.push({
        type: 'divider',
        id: `hist-div-${seq++}`,
        label: `较早的对话已压缩${r.dropped ? `（合并 ${r.dropped} 条）` : ''}`,
        summary: r.summary,
      });
      continue;
    }
    if (r.t !== 'msg') continue;
    const m = r.message;
    if (m.role === 'user') {
      if (m.content.startsWith('<stop-hook>')) continue;
      const sk = /<skill name="([^"]+)">/.exec(m.content);
      if (sk) {
        nodes.push({
          type: 'user',
          id: `hist-u-${seq++}`,
          content: m.content.split('<skill ')[0]?.trim() || sk[1] || '',
          skillName: sk[1],
        });
      } else {
        nodes.push({
          type: 'user',
          id: `hist-u-${seq++}`,
          content: m.content,
        });
      }
    } else if (m.role === 'assistant') {
      const segments: TurnSegment[] = [];
      if (m.thinking) {
        segments.push({
          kind: 'thinking',
          id: `hist-th-${seq++}`,
          content: m.thinking,
          collapsed: true,
        });
      }
      if (m.content) {
        segments.push({
          kind: 'text',
          id: `hist-tx-${seq++}`,
          content: m.content,
          streaming: false,
        });
      }
      for (const c of m.toolCalls ?? []) {
        const res = toolResults.get(c.id);
        segments.push({
          kind: 'tool',
          id: `hist-tl-${c.id}`,
          toolId: c.id,
          name: c.name,
          input: c.input,
          output: res?.content ?? '',
          done: Boolean(res),
          isError: Boolean(res?.isError),
        });
      }
      nodes.push({
        type: 'assistant',
        id: `hist-a-${seq++}`,
        agentKey: defaultAssistantLabel,
        segments,
        finished: true,
      });
    }
  }

  return { nodes, todos: lastTodos, agentMeta };
}
