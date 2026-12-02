import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Markdown } from '@/components/markdown';
import { Badge, Button, Icon, Spinner, StatusDot, Tooltip, toast } from '@/components/ui';
import { post } from '@/lib/api';
import { cn } from '@/lib/cn';
import { relTime } from '@/lib/format';
import { STAGE_LABEL, stageTone, useAppStore, useMember } from '@/store/use-app-store';
import type { Notice, Suggestion, WorkView } from '@/types';
import { ThinkingBlock, TimelineDivider, ToolCallCard } from '@/views/chat/turn-widgets';
import type { TurnSegment } from '@/views/chat/timeline-model';
import { DeliverableView } from './deliverable';
import type { TranscriptItem } from './transcript';

const SOURCE_LABEL: Record<string, string> = { chat: '对话', feishu: '飞书', schedule: '定时', local: '本机' };
export const sourceLabel = (id: string) => SOURCE_LABEL[id] ?? id;

// —— 对话时间线 ——

export interface ExtraNode {
  id: string;
  ts: number;
  node: ReactNode;
}

export function Transcript({ items, extras = [], agentName = 'Crab', agentAvatar = '🦀', onRefClick, hideTools }: { items: TranscriptItem[]; extras?: ExtraNode[]; agentName?: string; agentAvatar?: string; onRefClick?: (id: number) => void; hideTools?: ReadonlySet<string> }) {
  // 按时间穿插：对话项与通知项
  const merged: ({ kind: 'item'; ts: number; item: TranscriptItem } | { kind: 'extra'; ts: number; extra: ExtraNode })[] = [
    ...items.map((item) => ({ kind: 'item' as const, ts: item.ts, item })),
    ...extras.map((extra) => ({ kind: 'extra' as const, ts: extra.ts, extra })),
  ];
  // 稳定排序：同一时间对话项在前；进行中的助手块始终在最后
  merged.sort((a, b) => {
    const live = (x: (typeof merged)[number]) => x.kind === 'item' && x.item.type === 'assistant' && !x.item.finished;
    if (live(a) !== live(b)) return live(a) ? 1 : -1;
    return a.ts - b.ts || (a.kind === b.kind ? 0 : a.kind === 'item' ? -1 : 1);
  });
  return (
    <div className="flex flex-col gap-5">
      {merged.map((m) => {
        if (m.kind === 'extra') return <div key={m.extra.id}>{m.extra.node}</div>;
        let item = m.item;
        // 有专门卡片展示的工具调用（如派出工作）不重复显示
        if (hideTools && item.type === 'assistant') {
          item = { ...item, segments: item.segments.filter((s) => s.kind !== 'tool' || !hideTools.has(s.name)) };
          if (!item.segments.length && item.finished) return null;
        }
        return <TranscriptRow key={item.id} item={item} agentName={agentName} agentAvatar={agentAvatar} {...(onRefClick ? { onRefClick } : {})} />;
      })}
    </div>
  );
}

function TranscriptRow({ item, agentName, agentAvatar, onRefClick }: { item: TranscriptItem; agentName: string; agentAvatar: string; onRefClick?: (id: number) => void }) {
  if (item.type === 'divider') return <TimelineDivider label={item.label} {...(item.summary ? { summary: item.summary } : {})} />;
  if (item.type === 'user' && item.from) {
    // 不是你说的话（Crab 的简报、成员的交接）：中性样式，靠左
    return (
      <div className="ml-10 rounded-md border border-border-subtle bg-bg-sidebar px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap text-text-secondary animate-fade-in">
        <div className="mb-1 text-[11.5px] font-medium text-text-muted">{item.from}</div>
        {item.content}
      </div>
    );
  }
  if (item.type === 'user') {
    return (
      <div className="flex justify-end animate-fade-in">
        <div className="max-w-[78%] rounded-lg rounded-br-xs bg-accent-soft px-3.5 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap text-text-primary">
          {item.from && <div className="mb-0.5 text-[11.5px] font-medium text-accent-text">{item.from}</div>}
          {item.content}
        </div>
      </div>
    );
  }
  return <AssistantTurn segments={item.segments} finished={item.finished} agentName={agentName} agentAvatar={agentAvatar} {...(onRefClick ? { onRefClick } : {})} />;
}

function AssistantTurn({ segments, finished, agentName, agentAvatar, onRefClick }: { segments: TurnSegment[]; finished: boolean; agentName: string; agentAvatar: string; onRefClick?: (id: number) => void }) {
  // 连续的工具调用收进“工作过程”，正文保持干净
  const groups: ({ kind: 'tools'; id: string; tools: Extract<TurnSegment, { kind: 'tool' }>[] } | { kind: 'seg'; seg: TurnSegment })[] = [];
  for (const s of segments) {
    const g = groups.at(-1);
    if (s.kind === 'tool') {
      if (g?.kind === 'tools') g.tools.push(s);
      else groups.push({ kind: 'tools', id: s.id, tools: [s] });
    } else groups.push({ kind: 'seg', seg: s });
  }
  const empty = !segments.length;
  return (
    <div className="flex gap-3 animate-fade-in">
      <div className={cn('mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[14px]', agentAvatar === '🦀' ? 'bg-accent-primary' : 'bg-bg-sidebar')}>{agentAvatar}</div>
      <div className="min-w-0 flex-1">
        <div className="mb-1 text-[12px] font-medium text-text-muted">{agentName}</div>
        <div className="flex flex-col gap-2">
          {empty && !finished && (
            <div className="flex items-center gap-2 text-[13px] text-text-muted">
              <Spinner /> 思考中…
            </div>
          )}
          {groups.map((g) =>
            g.kind === 'tools' ? (
              <ToolGroup key={g.id} tools={g.tools} />
            ) : g.seg.kind === 'text' ? (
              <div key={g.seg.id} className="text-[14px] leading-relaxed text-text-primary">
                <Markdown content={g.seg.content} streaming={g.seg.streaming} {...(onRefClick ? { onRefClick } : {})} />
              </div>
            ) : g.seg.kind === 'thinking' ? (
              <ThinkingBlock key={g.seg.id} content={g.seg.content} collapsed={g.seg.collapsed} />
            ) : g.seg.kind === 'approval' ? (
              <ApprovalCard key={g.seg.id} seg={g.seg} />
            ) : g.seg.kind === 'error' ? (
              <div key={g.seg.id} className="rounded-md border border-status-err-border bg-status-err-soft px-3 py-2 text-[13px] text-status-err">
                {g.seg.message}
              </div>
            ) : null,
          )}
        </div>
      </div>
    </div>
  );
}

function ToolGroup({ tools }: { tools: Extract<TurnSegment, { kind: 'tool' }>[] }) {
  const [open, setOpen] = useState(false);
  const running = tools.some((t) => !t.done);
  const failed = tools.filter((t) => t.isError).length;
  if (tools.length === 1 && tools[0]) return <ToolCallCard segment={tools[0]} />;
  return (
    <div className="rounded-md border border-border-subtle">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex h-9 w-full items-center gap-2 px-3 text-left text-[12.5px] text-text-secondary hover:bg-bg-hover">
        {running ? <Spinner /> : <Icon name="wrench" size={14} className="text-accent-primary" />}
        <span className="font-medium text-text-primary">{running ? '正在执行' : '执行了'} {tools.length} 个步骤</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-text-muted">{tools.map((t) => t.name).join(' · ')}</span>
        {failed > 0 && <Badge tone="err">{failed} 个失败</Badge>}
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={13} className="text-text-muted" />
      </button>
      {open && (
        <div className="flex flex-col gap-1.5 border-t border-border-subtle p-2">
          {tools.map((t) => (
            <ToolCallCard key={t.id} segment={t} />
          ))}
        </div>
      )}
    </div>
  );
}

function ApprovalCard({ seg }: { seg: Extract<TurnSegment, { kind: 'approval' }> }) {
  const [decided, setDecided] = useState<'allowed' | 'denied' | undefined>(seg.decided);
  const decide = async (ok: boolean) => {
    try {
      await post(`/api/approvals/${seg.approvalId}`, { ok });
      setDecided(ok ? 'allowed' : 'denied');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    }
  };
  return (
    <div className="rounded-md border border-status-warn-border bg-status-warn-soft px-3.5 py-3">
      <div className="flex items-center gap-2 text-[13px] font-medium text-text-primary">
        <Icon name="shield-alert" size={15} className="text-status-warn" />
        需要你批准：{seg.request.tool}
      </div>
      <div className="mt-1 text-[12.5px] text-text-secondary">{seg.request.reason}</div>
      {seg.request.summary && <pre className="type-code-stream mt-2 max-h-40 overflow-auto rounded-sm bg-bg-code p-2 whitespace-pre-wrap">{seg.request.summary}</pre>}
      <div className="mt-2.5 flex gap-2">
        {decided ? (
          <Badge tone={decided === 'allowed' ? 'ok' : 'err'}>{decided === 'allowed' ? '已批准' : '已拒绝'}</Badge>
        ) : (
          <>
            <Button size="sm" variant="primary" onClick={() => void decide(true)}>
              批准
            </Button>
            <Button size="sm" onClick={() => void decide(false)}>
              拒绝
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

// —— 通知与工作卡片 ——

export function NoticeRow({ notice }: { notice: Notice }) {
  if (notice.kind === 'work_started' && notice.workId) return <WorkCard workId={notice.workId} title={notice.text} ts={notice.ts} {...(notice.actor && notice.source !== 'chat' ? { from: `${sourceLabel(notice.source ?? '')} · ${notice.actor.name ?? notice.actor.id}` } : {})} />;
  const icon = notice.kind === 'request' ? 'chat' : notice.kind === 'rule' ? 'clock' : notice.kind === 'ignored' ? 'x' : notice.kind === 'replied' ? 'send' : notice.kind === 'suggestion' ? 'sparkle' : 'bolt';
  const tone = notice.kind === 'work_report' && (notice.status === 'failed' || notice.status === 'blocked') ? 'text-status-err' : notice.kind === 'work_report' ? 'text-status-warn' : 'text-text-muted';
  const who = notice.actor && notice.source && notice.source !== 'chat' ? `${sourceLabel(notice.source)} · ${notice.actor.name ?? notice.actor.id}` : '';
  return (
    <div className="flex items-start gap-2.5 pl-10 text-[12.5px] animate-fade-in">
      <Icon name={icon} size={13} className={cn('mt-[3px] shrink-0', tone)} />
      <div className="min-w-0 flex-1 text-text-secondary">
        {who && <span className="mr-1.5 font-medium text-text-primary">{who}</span>}
        {notice.kind === 'request' ? <span className="text-text-primary">“{notice.text}”</span> : notice.text}
      </div>
      <span className="shrink-0 text-[11px] text-text-muted">{relTime(notice.ts)}</span>
    </div>
  );
}

export function WorkCard({ workId, title, ts, from }: { workId: string; title: string; ts: number; from?: string }) {
  const navigate = useNavigate();
  const w = useAppStore((s) => s.workIndex[workId]);
  const member = useMember(w?.assignee);
  const stage = w?.stage ?? 'queued';
  const report = w?.report;
  return (
    <button type="button" onClick={() => navigate(`/work/${workId}`)} className="ml-10 flex w-[calc(100%-2.5rem)] max-w-[560px] flex-col gap-1.5 rounded-lg border border-border-subtle bg-bg-card px-3.5 py-3 text-left shadow-1 transition-colors hover:border-border-strong animate-fade-in">
      <div className="flex items-center gap-2">
        {stage === 'working' ? <Spinner /> : <StatusDot tone={stageTone(stage)} />}
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-text-primary">{w?.title ?? title}</span>
        <Badge tone={stageTone(stage) === 'warn' ? 'warn' : stageTone(stage) === 'err' ? 'err' : stage === 'ended' ? 'neutral' : 'accent'}>{STAGE_LABEL[stage]}</Badge>
      </div>
      {report && report.status !== 'progress' && <div className="line-clamp-2 text-[12.5px] text-text-secondary">{(report.question?.text ?? report.summary).replace(/```\w*|[#*`>]/g, ' ').replace(/\s+/g, ' ').trim()}</div>}
      <div className="flex items-center gap-1.5 text-[11.5px] text-text-muted">
        {w ? <span className="text-[12px]">{member.avatar}</span> : <Icon name="bolt" size={11} />}
        {w ? member.title : '后台工作'}
        {from ? ` · 来自 ${from}` : ''} · {relTime(ts)}
        <span className="ml-auto inline-flex items-center gap-0.5 text-accent-text">
          查看过程 <Icon name="chevron-right" size={11} />
        </span>
      </div>
    </button>
  );
}

// —— 需要你的 ——

export function AttentionCard({ work, onDone }: { work: WorkView; onDone?: () => void }) {
  const navigate = useNavigate();
  const [reply, setReply] = useState('');
  const [mode, setMode] = useState<'idle' | 'return'>('idle');
  const [busy, setBusy] = useState(false);
  const r = work.report;
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try {
      await fn();
      toast(msg);
      setReply('');
      setMode('idle');
      onDone?.();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const send = (text: string, kind: 'message' | 'returned' = 'message') => act(() => post(`/api/work/${work.id}/messages`, { text, kind }), kind === 'returned' ? '已退回修改' : '已回复');
  const tone = stageTone(work.stage);
  const member = useMember(work.assignee);
  return (
    <div className={cn('rounded-lg border bg-bg-card px-4 py-3.5 shadow-1', tone === 'err' ? 'border-status-err-border' : 'border-status-warn-border')}>
      <div className="flex items-center gap-2">
        <StatusDot tone={tone} />
        <span className="text-[12px] font-medium text-text-secondary">{STAGE_LABEL[work.stage]}</span>
        <span className="text-[12px] text-text-muted" title={member.title}>
          {member.avatar} {member.title}
        </span>
        <button type="button" onClick={() => navigate(`/work/${work.id}`)} className="min-w-0 flex-1 truncate text-left text-[13.5px] font-medium text-text-primary hover:underline">
          {work.title}
        </button>
        <span className="text-[11px] text-text-muted">{relTime(work.updatedAt)}</span>
      </div>
      {work.stage === 'review' ? (
        <div className="mt-2.5">
          <DeliverableView workId={work.id} compact />
        </div>
      ) : r && (
        <div className="relative mt-1.5 max-h-44 overflow-hidden text-[13px] leading-relaxed text-text-primary">
          <Markdown content={work.stage === 'answer' && r.question ? r.question.text : r.summary} />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-bg-card to-transparent" />
        </div>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {work.stage === 'answer' && (
          <>
            {r?.question?.options?.map((o) => (
              <Button key={o} size="sm" variant="soft" disabled={busy} onClick={() => void send(o)}>
                {o}
              </Button>
            ))}
            <InlineReply value={reply} onChange={setReply} placeholder="回答…" disabled={busy} onSubmit={() => reply.trim() && void send(reply.trim())} />
          </>
        )}
        {work.stage === 'review' &&
          (mode === 'return' ? (
            <InlineReply value={reply} onChange={setReply} placeholder="哪里需要改？" autoFocus disabled={busy} onSubmit={() => reply.trim() && void send(reply.trim(), 'returned')} onCancel={() => setMode('idle')} />
          ) : (
            <>
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(() => post(`/api/work/${work.id}/accept`, {}), '已验收')}>
                <Icon name="check" size={13} /> 验收通过
              </Button>
              <Button size="sm" disabled={busy} onClick={() => setMode('return')}>
                提修改意见
              </Button>
              <Button size="sm" variant="ghost" onClick={() => navigate(`/work/${work.id}`)}>
                查看过程
              </Button>
            </>
          ))}
        {(work.stage === 'failed' || work.stage === 'blocked') && (
          <>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(() => post(`/api/work/${work.id}/retry`, {}), '已重试')}>
              <Icon name="retry" size={13} /> 重试
            </Button>
            <InlineReply value={reply} onChange={setReply} placeholder="补充信息后继续…" disabled={busy} onSubmit={() => reply.trim() && void send(reply.trim())} />
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => post(`/api/work/${work.id}/stop`, {}), '已叫停')}>
              不做了
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export function SuggestionCard({ s, onDone }: { s: Suggestion; onDone?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [title, ...rest] = (s.wouldDo ?? '').split('\n');
  const act = async (action: 'start' | 'dismiss') => {
    setBusy(true);
    try {
      await post(`/api/suggestions/${s.id}`, { action });
      toast(action === 'start' ? '已开始' : '已忽略');
      onDone?.();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-lg border border-border-subtle bg-bg-card px-4 py-3.5 shadow-1">
      <div className="flex items-center gap-2">
        <Icon name="sparkle" size={14} className="text-accent-primary" />
        <span className="text-[12px] font-medium text-text-secondary">建议 · {s.reason}</span>
        <span className="ml-auto text-[11px] text-text-muted">{relTime(s.ts)}</span>
      </div>
      <div className="mt-1.5 text-[13.5px] font-medium text-text-primary">{title}</div>
      {rest.join('\n').trim() && <div className="mt-0.5 line-clamp-3 text-[12.5px] text-text-secondary">{rest.join('\n')}</div>}
      <div className="mt-2.5 flex gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void act('start')}>
          <Icon name="play" size={12} /> 开始
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('dismiss')}>
          忽略
        </Button>
        <Tooltip content="规则触发的主动工作当前设为“只记录”，可在设置里改为直接执行">
          <span className="ml-auto self-center text-[11px] text-text-muted">为什么问我？</span>
        </Tooltip>
      </div>
    </div>
  );
}

function InlineReply({ value, onChange, onSubmit, onCancel, placeholder, disabled, autoFocus }: { value: string; onChange: (v: string) => void; onSubmit: () => void; onCancel?: () => void; placeholder: string; disabled?: boolean; autoFocus?: boolean }) {
  return (
    <div className="flex min-w-[220px] flex-1 items-center gap-1.5 rounded-sm border border-border-strong bg-bg-canvas pr-1 pl-2.5 focus-within:shadow-[var(--focus-ring)]">
      <input
        className="h-[var(--control-sm)] min-w-0 flex-1 bg-transparent text-[13px] text-text-primary outline-none placeholder:text-text-muted"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) onSubmit();
          if (e.key === 'Escape') onCancel?.();
        }}
      />
      <Button size="icon-sm" variant="ghost" disabled={disabled || !value.trim()} onClick={onSubmit} aria-label="发送">
        <Icon name="send" size={13} />
      </Button>
    </div>
  );
}

// —— 输入框 ——

export function Composer({ onSend, running, onStop, placeholder, disabled, autoFocus, footer }: { onSend: (text: string) => void | Promise<void>; running?: boolean; onStop?: () => void; placeholder: string; disabled?: boolean; autoFocus?: boolean; footer?: ReactNode }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  const submit = () => {
    const t = text.trim();
    if (!t || disabled) return;
    setText('');
    void onSend(t);
  };
  return (
    <div className="rounded-xl border border-border-strong bg-bg-card shadow-2 focus-within:shadow-[var(--focus-ring)]">
      <textarea
        ref={ref}
        rows={1}
        value={text}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
        className="block max-h-[240px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[14px] leading-relaxed text-text-primary outline-none placeholder:text-text-muted"
      />
      <div className="flex items-center gap-2 px-2.5 pb-2.5">
        <div className="min-w-0 flex-1 text-[11.5px] text-text-muted">{footer ?? 'Enter 发送 · Shift+Enter 换行'}</div>
        {running && onStop && (
          <Button size="sm" variant="ghost" onClick={onStop}>
            <Icon name="stop" size={12} /> 停止
          </Button>
        )}
        <Button size="icon" variant="primary" className="rounded-full" disabled={!text.trim() || disabled} onClick={submit} aria-label="发送">
          <Icon name="send" size={16} />
        </Button>
      </div>
    </div>
  );
}
