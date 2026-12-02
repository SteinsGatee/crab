import type { AgentEvent, SessionRecord } from '@/types';
import type { TurnSegment } from '@/views/chat/timeline-model';

/** 对话里的一项：你的消息、助手的一轮、压缩分隔线。带时间戳，便于与通知穿插 */
export type TranscriptItem =
  | { type: 'user'; id: string; ts: number; content: string; from?: string }
  | { type: 'assistant'; id: string; ts: number; segments: TurnSegment[]; finished: boolean }
  | { type: 'divider'; id: string; ts: number; label: string; summary?: string };

/**
 * 主 Agent 的输入里会夹带 <notices> / <events>（通知在界面上单独展示），
 * 只保留你亲口说的部分；纯事件的输入不显示气泡。
 */
export function visibleUserText(content: string): string {
  return content
    .replace(/<notices>[\s\S]*?<\/notices>/g, '')
    .replace(/<events>[\s\S]*?<\/events>/g, '')
    .replace(/\n---\n工作 W[0-9A-Z]+｜授权：.*$/s, '')
    .replace(/^（服务重启，上一轮执行被中断。[^）]*）\s*/, '')
    .trim();
}

let seq = 0;
const nid = (p: string) => `${p}-${++seq}`;

export function buildTranscript(recs: SessionRecord[]): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  const results = new Map<string, { content: string; isError: boolean }>();
  for (const r of recs) if (r.t === 'msg' && r.message.role === 'tool') results.set(r.message.toolCallId, { content: r.message.content, isError: Boolean(r.message.isError) });

  // 一轮里的多次模型调用合并成一个助手块（直到下一条你的消息）
  let current: Extract<TranscriptItem, { type: 'assistant' }> | null = null;
  // id 由记录位置决定：重新加载不会让整段对话重新挂载（否则动画重放、滚动跳动）
  for (const [i, r] of recs.entries()) {
    if (r.t === 'compact') {
      current = null;
      items.push({ type: 'divider', id: `d-${i}`, ts: r.ts, label: '较早的对话已压缩', ...(r.summary ? { summary: r.summary } : {}) });
      continue;
    }
    if (r.t !== 'msg') continue;
    const m = r.message;
    if (m.role === 'user') {
      if (m.content.startsWith('<stop-hook>')) continue;
      current = null;
      const text = visibleUserText(m.content);
      if (text) items.push({ type: 'user', id: `u-${i}`, ts: r.ts, content: text });
      continue;
    }
    if (m.role !== 'assistant') continue;
    if (!current) {
      current = { type: 'assistant', id: `a-${i}`, ts: r.ts, segments: [], finished: true };
      items.push(current);
    }
    if (m.thinking) current.segments.push({ kind: 'thinking', id: `th-${i}`, content: m.thinking, collapsed: true });
    if (m.content) current.segments.push({ kind: 'text', id: `tx-${i}`, content: m.content, streaming: false });
    for (const c of m.toolCalls ?? []) {
      const res = results.get(c.id);
      current.segments.push({ kind: 'tool', id: `tl-${c.id}`, toolId: c.id, name: c.name, input: c.input, output: res?.content ?? '', done: Boolean(res), isError: Boolean(res?.isError) });
    }
  }
  return items;
}

/** 把实时事件合并进对话（不可变更新） */
export function applyEvent(items: TranscriptItem[], e: AgentEvent): TranscriptItem[] {
  const last = items.at(-1);
  const turn = last?.type === 'assistant' && !last.finished ? last : null;
  const withTurn = (fn: (segs: TurnSegment[]) => TurnSegment[]): TranscriptItem[] => {
    if (turn) return [...items.slice(0, -1), { ...turn, segments: fn(turn.segments) }];
    return [...items, { type: 'assistant', id: nid('a'), ts: Date.now(), segments: fn([]), finished: false }];
  };
  switch (e.type) {
    case 'text':
      return withTurn((segs) => {
        const s = segs.at(-1);
        if (s?.kind === 'text' && s.streaming) return [...segs.slice(0, -1), { ...s, content: s.content + e.delta }];
        return [...segs, { kind: 'text', id: nid('tx'), content: e.delta, streaming: true }];
      });
    case 'thinking':
      return withTurn((segs) => {
        const s = segs.at(-1);
        if (s?.kind === 'thinking') return [...segs.slice(0, -1), { ...s, content: s.content + e.delta }];
        return [...segs, { kind: 'thinking', id: nid('th'), content: e.delta, collapsed: false }];
      });
    case 'tool_start':
      return withTurn((segs) => [...closeText(segs), { kind: 'tool', id: `tl-${e.id}`, toolId: e.id, name: e.name, input: e.input, output: '', done: false, isError: false }]);
    case 'tool_progress':
      return withTurn((segs) => segs.map((s) => (s.kind === 'tool' && s.toolId === e.id ? { ...s, output: (s.output + e.text).slice(-20_000) } : s)));
    case 'tool_end':
      return withTurn((segs) => segs.map((s) => (s.kind === 'tool' && s.toolId === e.id ? { ...s, output: e.output, done: true, isError: e.isError } : s)));
    case 'approval':
      return withTurn((segs) => [...segs, { kind: 'approval', id: nid('ap'), approvalId: e.id, request: e.request }]);
    case 'error':
      if (e.message === '已停止') return finish(items);
      return withTurn((segs) => [...segs, { kind: 'error', id: nid('er'), message: e.message }]);
    case 'done':
      return finish(items);
    default:
      return items;
  }
}

function closeText(segs: TurnSegment[]): TurnSegment[] {
  return segs.map((s) => (s.kind === 'text' && s.streaming ? { ...s, streaming: false } : s.kind === 'thinking' && !s.collapsed ? { ...s, collapsed: true } : s));
}

export function finish(items: TranscriptItem[]): TranscriptItem[] {
  const last = items.at(-1);
  if (last?.type !== 'assistant' || last.finished) return items;
  return [...items.slice(0, -1), { ...last, finished: true, segments: closeText(last.segments) }];
}
