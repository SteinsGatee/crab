import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Markdown } from '@/components/markdown';
import { TopbarSlot } from '@/components/topbar-slot';
import { AlertBox, Badge, Button, Card, Icon, Skeleton, Spinner, Textarea, Tooltip } from '@/components/ui';
import { get, post, stream } from '@/lib/api';
import { cn } from '@/lib/cn';
import { fmtTime } from '@/lib/format';
import { toast } from '@/lib/toast';
import { PHASE_LABEL, type ArtifactInfo, type CheckResult, type Task, type TaskEvent } from '@/lib/task-types';
import { ArtifactPreview, ArtifactRow, fmtDuration, MemoryCard, Metric, SectionTitle, StepIcon, TaskStatusBadge, withMemoryRefs } from './parts';

const PIPELINE: { key: Task['phase'][]; label: string; icon: string }[] = [
  { key: ['triage'], label: '理解', icon: 'target' },
  { key: ['skill', 'recall'], label: '记忆 · 技能', icon: 'memory' },
  { key: ['plan'], label: '大纲', icon: 'plan' },
  { key: ['execute', 'repair'], label: '执行', icon: 'terminal' },
  { key: ['check'], label: '检查', icon: 'shield' },
  { key: ['deliver', 'reflect', 'done'], label: '交付 · 复盘', icon: 'lightbulb' },
];

/** 顶部流程条：当前阶段高亮；简单任务跳过“大纲” */
function PipelineBar({ task }: { task: Task }) {
  const idx = PIPELINE.findIndex((p) => p.key.includes(task.phase));
  const finished = task.status === 'done';
  return (
    <div className="flex items-center gap-1 overflow-x-auto pb-1">
      {PIPELINE.map((p, i) => {
        const skipped = p.label === '大纲' && task.complexity === 'simple' && task.phase !== 'triage';
        const state = skipped ? 'skip' : finished || i < idx ? 'done' : i === idx ? (task.status === 'failed' ? 'fail' : task.status === 'running' ? 'now' : 'done') : 'todo';
        return (
          <div key={p.label} className="flex shrink-0 items-center gap-1">
            <div
              className={cn(
                'flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px] whitespace-nowrap',
                state === 'done' && 'border-status-ok-border bg-status-ok-soft text-status-ok',
                state === 'now' && 'border-accent-border bg-accent-soft font-medium text-accent-text',
                state === 'fail' && 'border-status-err-border bg-status-err-soft text-status-err',
                state === 'todo' && 'border-border-subtle text-text-muted',
                state === 'skip' && 'border-dashed border-border-subtle text-text-disabled line-through',
              )}
              title={skipped ? '简单任务：直接执行，不单独列大纲' : undefined}
            >
              {state === 'now' ? <Spinner className="h-3 w-3" /> : <Icon name={state === 'done' ? 'check' : state === 'fail' ? 'x' : p.icon} size={12} />}
              {p.label}
            </div>
            {i < PIPELINE.length - 1 && <span className="h-px w-3 bg-border-strong" />}
          </div>
        );
      })}
    </div>
  );
}

function OutlineCard({ task, events }: { task: Task; events: TaskEvent[] }) {
  const [showHistory, setShowHistory] = useState(false);
  const o = task.outline;
  const revisions = events.filter((e) => e.type === 'revise');
  if (!o) {
    return (
      <Card className="px-4 py-3.5">
        <SectionTitle icon="bolt">直接执行</SectionTitle>
        <p className="m-0 text-[13px] text-text-secondary">{task.kind === 'memory' ? '这是一条要记住的约定，不需要执行，已写入长期记忆。' : '判断为简单任务：不列大纲、不等确认，直接完成。'}</p>
      </Card>
    );
  }
  const done = o.steps.filter((s) => s.status === 'done').length;
  return (
    <Card className="overflow-hidden">
      <div className="border-b border-border-subtle px-4 py-3.5">
        <SectionTitle
          icon="plan"
          extra={
            <>
              <Badge tone={o.version > 1 ? 'warn' : 'neutral'}>大纲 v{o.version}</Badge>
              <span className="tabular-nums">
                {done}/{o.steps.length} 步
              </span>
            </>
          }
        >
          目标与计划
        </SectionTitle>
        <div className="flex items-start gap-2 rounded-md bg-bg-sidebar px-3 py-2.5">
          <Icon name="target" size={15} className="mt-0.5 shrink-0 text-accent-text" />
          <div className="text-[13.5px] leading-relaxed text-text-primary">{o.goal}</div>
        </div>
        {o.constraints.length > 0 && (
          <ul className="mt-2.5 mb-0 grid list-none gap-1 p-0">
            {o.constraints.map((c, i) => (
              <li key={i} className="flex gap-2 text-[12.5px] leading-relaxed text-text-secondary">
                <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-[1px] bg-accent-primary" />
                <span>{withMemoryRefs(c, task.memories)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ol className="m-0 list-none p-0">
        {o.steps.map((s, i) => (
          <li key={s.id} className={cn('flex gap-3 border-b border-border-subtle px-4 py-2.5 last:border-0', s.status === 'running' && 'bg-accent-soft/40', s.status === 'failed' && 'bg-status-err-soft/50')}>
            <div className="flex flex-col items-center pt-0.5">
              <StepIcon status={s.status} />
              {i < o.steps.length - 1 && <span className="mt-1 w-px flex-1 bg-border-subtle" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-[11px] text-text-muted">{s.id}</span>
                <span className={cn('text-[13.5px] font-medium', s.status === 'skipped' ? 'text-text-disabled line-through' : 'text-text-primary')}>{s.title}</span>
              </div>
              {s.detail && <div className="mt-0.5 text-[12.5px] leading-relaxed text-text-secondary">{s.detail}</div>}
              {s.check && (
                <div className="mt-1 flex items-start gap-1 text-[12px] text-text-muted">
                  <Icon name="shield" size={12} className="mt-0.5 shrink-0" />
                  判据：{s.check}
                </div>
              )}
              {s.note && <div className={cn('mt-1.5 rounded-sm px-2 py-1 text-[12px] leading-relaxed', s.status === 'failed' ? 'bg-status-err-soft text-status-err' : 'bg-bg-sidebar text-text-secondary')}>{s.note}</div>}
            </div>
          </li>
        ))}
      </ol>
      {revisions.length > 0 && (
        <div className="border-t border-border-subtle bg-status-warn-soft/40 px-4 py-2.5">
          <button type="button" className="flex w-full cursor-pointer items-center gap-2 text-left text-[12.5px] text-text-secondary" onClick={() => setShowHistory((v) => !v)}>
            <Icon name="undo" size={13} className="text-status-warn" />
            <span>
              自我修正 {revisions.length} 次（计划修订 {task.metrics.planRevisions} · 修复 {task.metrics.repairRounds} 轮）
            </span>
            <Icon name={showHistory ? 'chevron-down' : 'chevron-right'} size={13} className="ml-auto" />
          </button>
          {showHistory && (
            <ol className="mt-2 mb-0 grid list-none gap-1.5 p-0">
              {revisions.map((r) => (
                <li key={r.seq} className="text-[12px] leading-relaxed text-text-secondary">
                  <span className="mr-1.5 font-mono text-text-muted">{fmtTime(r.ts)}</span>
                  <Badge tone="warn" className="mr-1.5">
                    {r.data.kind === 'repair' ? `修复 #${r.data.round}` : r.data.kind === 'check' ? '作废检查' : `v${r.data.from}→v${r.data.to}`}
                  </Badge>
                  {String(r.data.reason)}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </Card>
  );
}

/** 一条工具调用：默认一行，点开看输入与输出 */
function ToolRow({ start, end, live }: { start?: TaskEvent; end?: TaskEvent; live?: string }) {
  const [open, setOpen] = useState(false);
  const d = (end ?? start)?.data ?? {};
  const input = (d.input ?? {}) as Record<string, any>;
  const name = String(d.name);
  if (name === 'plan_step') return null;
  const summary = String(input.command ?? input.path ?? input.query ?? input.subject ?? input.reason ?? input.pattern ?? '').split('\n')[0] ?? '';
  const running = !end;
  return (
    <div className={cn('rounded-md border text-[12.5px]', end?.data.isError ? 'border-status-err-border' : 'border-border-subtle')}>
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left">
        {running ? <Spinner className="h-3 w-3" /> : <Icon name={end?.data.isError ? 'circle-x' : name === 'bash' ? 'terminal' : name.includes('file') ? 'file' : name === 'plan_revise' ? 'undo' : 'wrench'} size={13} className={end?.data.isError ? 'text-status-err' : 'text-text-muted'} />}
        <span className="font-mono text-[11.5px] text-text-secondary">{name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-text-muted">{summary}</span>
        {end?.data.exit !== undefined && <Badge tone={end.data.exit === 0 ? 'neutral' : 'err'}>exit {end.data.exit}</Badge>}
        {end && <span className="shrink-0 text-[11px] text-text-muted tabular-nums">{end.data.durationMs < 1000 ? `${end.data.durationMs}ms` : `${(end.data.durationMs / 1000).toFixed(1)}s`}</span>}
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} className="text-text-muted" />
      </button>
      {(open || (running && live)) && (
        <div className="border-t border-border-subtle bg-bg-code px-2.5 py-2">
          {open && (
            <pre className="m-0 mb-1.5 max-h-48 overflow-auto font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-text-secondary">
              {input.command ? String(input.command) : JSON.stringify(input, null, 2).slice(0, 4000)}
            </pre>
          )}
          {(end?.data.output || live) && (
            <pre className="m-0 max-h-64 overflow-auto border-t border-dashed border-border-subtle pt-1.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-text-primary">{String(end?.data.output ?? live ?? '')}</pre>
          )}
        </div>
      )}
    </div>
  );
}

function CheckList({ results }: { results: CheckResult[] }) {
  return (
    <div className="grid gap-1">
      {results.map((r) => (
        <div key={r.id} className="flex items-start gap-2 rounded-sm px-1 py-1 text-[12.5px]">
          <Icon name={r.voided ? 'circle-dashed' : r.ok ? 'circle-check' : 'circle-x'} size={14} className={cn('mt-0.5 shrink-0', r.voided ? 'text-text-muted' : r.ok ? 'text-status-ok' : 'text-status-err')} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={cn('text-text-primary', r.voided && 'text-text-muted line-through')}>{r.label}</span>
              <Badge tone={r.kind === 'judge' ? 'info' : r.kind === 'memory' ? 'accent' : 'neutral'}>{r.kind === 'judge' ? '评审' : r.kind === 'memory' ? '记忆约定' : '规则'}</Badge>
            </div>
            {(r.voided || !r.ok || r.kind === 'judge') && <div className="mt-0.5 text-[12px] leading-relaxed whitespace-pre-wrap text-text-muted">{r.voided ? `检查本身有误，已作废：${r.voided}` : r.detail}</div>}
            {!r.ok && r.samples?.length ? <div className="mt-1 rounded-sm bg-bg-code px-2 py-1 font-mono text-[11px] text-text-secondary">{r.samples.slice(0, 3).join('\n')}</div> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

/** 执行时间线：按步骤缩进，修订（Revise）块高亮 */
function Timeline({ events, live, streaming }: { events: TaskEvent[]; live: Record<string, string>; streaming: string }) {
  const items = useMemo(() => {
    const ends = new Map<string, TaskEvent>();
    for (const e of events) if (e.type === 'tool' && e.data.phase === 'end') ends.set(String(e.data.id), e);
    let step = false;
    return events
      .filter((e) => !(e.type === 'tool' && e.data.phase === 'end' && events.some((s) => s.type === 'tool' && s.data.phase === 'start' && s.data.id === e.data.id)))
      .map((e) => {
        if (e.type === 'phase' && ['execute', 'repair', 'check', 'reflect'].includes(String(e.data.phase))) step = false;
        if (e.type === 'step' && e.data.status === 'running') step = true;
        return { e, end: e.type === 'tool' ? ends.get(String(e.data.id)) : undefined, inStep: step };
      });
  }, [events]);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
      {items.map(({ e, end, inStep }) => {
        const d = e.data;
        switch (e.type) {
          case 'phase':
            if (!['execute', 'repair', 'check', 'reflect'].includes(String(d.phase))) return null;
            return (
              <div key={e.seq} className="mt-2 flex items-center gap-2 text-[11.5px] font-medium tracking-wide text-text-muted">
                <span className="h-px w-4 bg-border-strong" />
                {PHASE_LABEL[d.phase as Task['phase']]}
                {d.note ? ` · ${d.note}` : ''}
                <span className="h-px flex-1 bg-border-subtle" />
                <span className="font-normal">{fmtTime(e.ts)}</span>
              </div>
            );
          case 'triage':
            return (
              <div key={e.seq} className="flex items-start gap-2 text-[12.5px] text-text-secondary">
                <Icon name="target" size={14} className="mt-0.5 text-accent-text" />
                <span>
                  <b className="font-medium text-text-primary">{d.kind === 'memory' ? '这是一条约定，记下来' : d.complexity === 'complex' ? '复杂任务 → 先列大纲再执行' : '简单任务 → 直接执行'}</b>
                  <span className="text-text-muted">　{d.reason}</span>
                </span>
              </div>
            );
          case 'remember':
            return (
              <div key={e.seq} className="flex items-start gap-2 rounded-md border border-accent-border bg-accent-soft/50 px-2.5 py-1.5 text-[12.5px]">
                <Icon name="memory" size={14} className="mt-0.5 text-accent-text" />
                <span>
                  {{ created: '记住', reinforced: '已记得（强化）', superseded: '更新记忆', pending: '待确认' }[String(d.action)] ?? d.action}{' '}
                  <Link to={`/memory?id=${d.id}`} className="font-mono text-accent-text">M#{d.id}</Link> {d.subject}：{d.content}
                  {d.previous && <span className="text-text-muted">（取代 M#{d.previous.id}：{d.previous.content}）</span>}
                </span>
              </div>
            );
          case 'memory':
            return (
              <div key={e.seq} className="flex items-start gap-2 text-[12.5px] text-text-secondary">
                <Icon name="memory" size={14} className="mt-0.5 text-accent-text" />
                <span>{(d.hits ?? []).length ? <>找回 {(d.hits ?? []).length} 条相关记忆：{(d.hits as any[]).map((h) => <span key={h.id} className="mr-1 inline-block rounded-xs bg-accent-soft px-1 font-mono text-[11px] text-accent-text">M#{h.id} {h.subject}</span>)}</> : '没有找到相关记忆'}</span>
              </div>
            );
          case 'skill':
            return (
              <div key={e.seq} className="flex items-start gap-2 text-[12.5px] text-text-secondary">
                <Icon name="layers" size={14} className="mt-0.5 text-accent-text" />
                <span>
                  {d.picked ? <>选择技能 <Link to={`/skills/${d.picked}`} className="font-medium text-text-primary">{d.picked} v{d.version}</Link></> : '不使用技能'}
                  <span className="text-text-muted">　{d.why}</span>
                </span>
              </div>
            );
          case 'plan':
            return (
              <div key={e.seq} className="flex items-start gap-2 text-[12.5px] text-text-secondary">
                <Icon name="plan" size={14} className="mt-0.5 text-accent-text" />
                <span>
                  列出大纲：{d.outline.steps.length} 步、{(d.checks ?? []).length} 条自动检查
                  {(d.rejected ?? []).length > 0 && <span className="text-status-warn">；丢弃 {(d.rejected as any[]).length} 条与约定矛盾的检查</span>}
                </span>
              </div>
            );
          case 'step':
            return (
              <div key={e.seq} className={cn('flex items-start gap-2 text-[12.5px]', d.status === 'running' ? 'mt-1 font-medium text-text-primary' : 'pl-5 text-text-secondary')}>
                <StepIcon status={d.status} size={14} />
                <span>
                  <span className="mr-1 font-mono text-[11px] text-text-muted">{d.id}</span>
                  {d.status === 'running' ? d.title : d.note ? String(d.note) : `${d.title} → ${d.status}`}
                </span>
              </div>
            );
          case 'tool':
            return (
              <div key={e.seq} className={inStep ? 'pl-5' : ''}>
                <ToolRow start={e} {...(end ? { end } : {})} {...(live[String(d.id)] ? { live: live[String(d.id)] } : {})} />
              </div>
            );
          case 'text':
            return (
              <div key={e.seq} className={cn('rounded-md bg-bg-sidebar px-3 py-2 text-[12.5px] leading-relaxed text-text-secondary', inStep && 'ml-5')}>
                <Markdown content={String(d.text).slice(0, 1500)} />
              </div>
            );
          case 'revise':
            return (
              <div key={e.seq} className="rounded-md border border-status-warn-border bg-status-warn-soft px-3 py-2 text-[12.5px]">
                <div className="flex items-center gap-1.5 font-medium text-status-warn">
                  <Icon name="undo" size={13} />
                  {d.kind === 'repair' ? `Revise · 检查未通过，修复第 ${d.round} 轮` : d.kind === 'check' ? 'Revise · 作废一条有误的检查' : `Revise · 计划 v${d.from} → v${d.to}`}
                </div>
                <div className="mt-1 leading-relaxed text-text-primary">{String(d.reason)}</div>
                {(d.failed ?? []).map((f: any, i: number) => (
                  <div key={i} className="mt-0.5 text-[12px] text-text-secondary">✗ {f.label}：{String(f.detail).slice(0, 220)}</div>
                ))}
                {(d.dropped ?? []).length > 0 && <div className="mt-0.5 text-[12px] text-text-muted">放弃：{(d.dropped as string[]).join('、')}</div>}
              </div>
            );
          case 'check': {
            const rs = d.results as CheckResult[];
            const bad = rs.filter((r) => !r.ok);
            return (
              <div key={e.seq} className={cn('flex items-center gap-2 text-[12.5px]', bad.length ? 'text-status-err' : 'text-status-ok')}>
                <Icon name="shield" size={14} />
                检查 {rs.length - bad.length}/{rs.length} 通过{bad.length ? `：${bad.map((b) => b.label).join('、')}` : ''}
              </div>
            );
          }
          case 'message':
            return (
              <div key={e.seq} className="ml-auto max-w-[85%] rounded-lg rounded-br-sm bg-accent-soft px-3 py-2 text-[13px] text-text-primary">
                {d.retry ? '↻ ' : ''}
                {String(d.text)}
              </div>
            );
          case 'error':
            return (
              <AlertBox key={e.seq} tone="err" iconName="alert">
                {d.step ? <b>在「{String(d.step)}」：</b> : null}
                {String(d.message).slice(0, 600)}
              </AlertBox>
            );
          case 'learn':
            return (
              <div key={e.seq} className="flex items-start gap-2 text-[12.5px] text-text-secondary">
                <Icon name="lightbulb" size={14} className="mt-0.5 text-status-warn" />
                <span>复盘：{String(d.summary)}</span>
              </div>
            );
          default:
            return null;
        }
      })}
      {streaming && (
        <div className="rounded-md bg-bg-sidebar px-3 py-2 text-[12.5px] text-text-secondary">
          <Markdown content={streaming.slice(-1500)} streaming />
        </div>
      )}
    </div>
  );
}

export function TaskView() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [task, setTask] = useState<Task | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [live, setLive] = useState<Record<string, string>>({});
  const [streaming, setStreaming] = useState('');
  const [preview, setPreview] = useState<ArtifactInfo | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'process' | 'result'>('process');
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await get<{ task: Task; events: TaskEvent[] }>(`/api/tasks/${id}`);
      setTask(r.task);
      setEvents(r.events);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  useEffect(() => {
    setTask(null);
    setEvents([]);
    setStreaming('');
    void load();
    const h = stream(`/api/task-events?task=${encodeURIComponent(id)}`, undefined, (name, data) => {
      if (name === 'task') setTask(data as Task);
      else if (name === 'event') {
        const e = data as TaskEvent;
        setEvents((xs) => (xs.some((x) => x.seq === e.seq) ? xs : [...xs, e]));
        if (e.type === 'text' || e.type === 'tool') setStreaming('');
      } else if (name === 'delta') setStreaming((s) => s + String((data as { text: string }).text));
      else if (name === 'progress') {
        const p = data as { toolId: string; text: string };
        setLive((l) => ({ ...l, [p.toolId]: ((l[p.toolId] ?? '') + p.text).slice(-4000) }));
      }
    });
    return () => h.abort();
  }, [id, load]);

  useEffect(() => {
    if (task?.status === 'done' && task.artifacts.length) setTab('result');
  }, [task?.status, task?.artifacts.length]);

  const running = task?.status === 'running' || task?.status === 'queued';
  useEffect(() => {
    if (running && tab === 'process') bottomRef.current?.scrollIntoView({ block: 'nearest' });
  }, [events.length, running, tab]);

  const act = async (path: string, body: unknown = {}, ok?: string) => {
    setBusy(true);
    try {
      await post(`/api/tasks/${id}/${path}`, body);
      if (ok) toast(ok, 'ok');
      setTab('process');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const replay = async () => {
    setBusy(true);
    try {
      const r = await post<{ matched: string[]; differed: string[]; missing: string[]; steps: number }>(`/api/tasks/${id}/replay`);
      toast(`回放 ${r.steps} 步：${r.matched.length} 个产物哈希一致${r.differed.length ? `，${r.differed.length} 个不同` : ''}${r.missing.length ? `，缺 ${r.missing.length} 个` : ''}`, r.differed.length || r.missing.length ? 'warn' : 'ok');
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  if (error) return <div className="mx-auto max-w-3xl p-8"><AlertBox tone="err">{error}</AlertBox></div>;
  if (!task) return <div className="mx-auto max-w-5xl p-7"><Skeleton className="mb-3 h-7 w-64" /><Skeleton className="h-60 w-full" /></div>;

  const partial = task.status !== 'done';
  const checksOk = task.checks.filter((c) => c.ok).length;

  return (
    <div className="mx-auto grid max-w-[1320px] grid-cols-[minmax(0,1fr)] gap-5 px-4 pt-5 pb-40 sm:px-6 min-[1100px]:grid-cols-[minmax(0,1fr)_340px]">
      <TopbarSlot title="任务" badge={<TaskStatusBadge status={task.status} />}>
        {running && <Button size="sm" variant="danger" disabled={busy} onClick={() => void act('stop', {}, '已叫停，已有产物保留')}><Icon name="stop" size={12} />叫停</Button>}
        {(task.status === 'failed' || task.status === 'stopped') && <Button size="sm" variant="primary" disabled={busy} onClick={() => void act('retry', {}, '从失败处继续')}><Icon name="retry" size={12} />从失败处继续</Button>}
        {!running && task.kind !== 'memory' && (
          <Tooltip content="只用执行记录在全新工作区重放（不调用模型），比对产物哈希">
            <Button size="sm" disabled={busy} onClick={() => void replay()}><Icon name="replay" size={12} />回放复现</Button>
          </Tooltip>
        )}
      </TopbarSlot>

      {/* 主列 */}
      <div className="min-w-0">
        <div className="mb-3">
          <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[12px] text-text-muted">
            <Button variant="ghost" size="sm" className="-ml-2" onClick={() => navigate('/')}><Icon name="arrow-left" size={12} />工作台</Button>
            <Badge tone={task.complexity === 'complex' ? 'accent' : 'neutral'}>{task.kind === 'memory' ? '记忆' : task.complexity === 'complex' ? '复杂 · 先列提纲' : '简单 · 直接做'}</Badge>
            {task.project && <Badge tone="neutral">项目 · {task.project}</Badge>}
            <span>{new Date(task.createdAt).toLocaleString('zh-CN')}</span>
          </div>
          <h2 className="type-page-title m-0 text-text-primary">{task.title}</h2>
          <p className="mt-1.5 mb-3 text-[13px] leading-relaxed whitespace-pre-wrap text-text-secondary">{task.input}</p>
          <PipelineBar task={task} />
        </div>

        {(task.status === 'failed' || task.status === 'stopped') && task.error && (
          <AlertBox tone={task.status === 'failed' ? 'err' : 'warn'} iconName="alert" className="mb-4">
            <div className="font-medium">
              {task.status === 'stopped' ? '已叫停' : `在「${task.error.step ?? PHASE_LABEL[task.error.phase]}」失败`}
            </div>
            <div className="mt-0.5 text-[12.5px] leading-relaxed whitespace-pre-wrap opacity-90">{task.error.message.slice(0, 700)}</div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-text-secondary">
              <span>{task.artifacts.length ? `已生成的 ${task.artifacts.length} 个文件都保留着；` : ''}工作区和已完成的步骤不会丢。</span>
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void act('retry', {}, '从失败处继续')}>从失败处继续</Button>
              <span>或在下方补充说明后继续</span>
            </div>
          </AlertBox>
        )}

        <OutlineCard task={task} events={events} />

        <div className="mt-5 mb-2 flex items-center gap-4 border-b border-border-subtle">
          {(['process', 'result'] as const).map((k) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={cn('-mb-px h-9 cursor-pointer border-b-2 px-1 text-[13px]', tab === k ? 'border-accent-primary font-medium text-accent-text' : 'border-transparent text-text-secondary hover:text-text-primary')}>
              {k === 'process' ? `执行过程 · ${task.metrics.toolCalls} 次调用` : `结果与检查 · ${task.checks.length ? `${checksOk}/${task.checks.length}` : '—'}`}
            </button>
          ))}
          {running && <span className="ml-auto flex items-center gap-1.5 text-[12px] text-accent-text"><Spinner className="h-3 w-3" />{PHASE_LABEL[task.phase]}</span>}
        </div>

        {tab === 'process' ? (
          <Timeline events={events} live={live} streaming={streaming} />
        ) : (
          <div className="grid gap-4">
            {task.answer ? (
              <Card className="px-4 py-3.5">
                <SectionTitle icon="sparkle">交付说明</SectionTitle>
                <Markdown content={task.answer} />
              </Card>
            ) : (
              <div className="text-[13px] text-text-muted">{running ? '还在进行中…' : '没有交付说明。'}</div>
            )}
            {task.checks.length > 0 && (
              <Card className="px-4 py-3.5">
                <SectionTitle icon="shield" extra={<span>规则为主 · 评审为辅 · 有误的检查会被仲裁作废</span>}>结果检查</SectionTitle>
                <CheckList results={task.checks} />
              </Card>
            )}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* 右侧面板 */}
      <aside className="grid content-start gap-4 min-[1100px]:sticky min-[1100px]:top-4 min-[1100px]:max-h-[calc(100vh-var(--topbar-h)-2rem)] min-[1100px]:overflow-y-auto">
        <section>
          <SectionTitle icon="archive" extra={task.artifacts.length ? `${task.artifacts.length} 个` : undefined}>产物</SectionTitle>
          {task.artifacts.length ? (
            <div className="grid gap-1.5">
              {task.artifacts.map((a) => <ArtifactRow key={a.path} taskId={task.id} a={a} partial={partial} onPreview={() => setPreview(a)} />)}
            </div>
          ) : (
            <div className="rounded-md border border-dashed border-border-subtle px-3 py-4 text-center text-[12.5px] text-text-muted">{running ? '生成后会出现在这里' : '没有生成文件'}</div>
          )}
        </section>

        {task.skill && (
          <section>
            <SectionTitle icon="layers">技能</SectionTitle>
            <Link to={`/skills/${task.skill}`} className="block rounded-md border border-border-subtle bg-bg-card px-3 py-2.5 no-underline hover:border-border-strong">
              <div className="flex items-center gap-1.5 text-[13px] font-medium text-text-primary">
                {task.skill}
                <Badge tone={task.skillWhy?.includes('试用') ? 'warn' : 'neutral'}>v{task.skillVersion}{task.skillWhy?.includes('试用') ? ' 试用' : ''}</Badge>
              </div>
              <div className="mt-1 text-[12px] leading-relaxed text-text-muted">{task.skillWhy}</div>
            </Link>
          </section>
        )}

        <section>
          <SectionTitle icon="memory" extra={task.memories.length ? `${task.memories.length} 条` : undefined}>用到的记忆</SectionTitle>
          {task.memories.length ? <div className="grid gap-1.5">{task.memories.map((m) => <MemoryCard key={m.id} m={m} />)}</div> : <div className="text-[12.5px] text-text-muted">没有用到长期记忆。</div>}
        </section>

        {task.learned && (task.learned.facts.length > 0 || task.learned.skill || task.learned.summary) && (
          <section>
            <SectionTitle icon="lightbulb">这次学到了</SectionTitle>
            <div className="grid gap-1.5 rounded-md border border-border-subtle bg-bg-card px-3 py-2.5 text-[12.5px]">
              <div className="leading-relaxed text-text-secondary">{task.learned.summary}</div>
              {task.learned.facts.map((f) => (
                <Link key={f.id} to={`/memory?id=${f.id}`} className="flex items-start gap-1.5 no-underline">
                  <Badge tone={f.status === 'active' ? 'ok' : 'warn'}>{f.status === 'active' ? '已生效' : '待确认'}</Badge>
                  <span className="text-text-primary">{f.content}</span>
                </Link>
              ))}
              {task.learned.skill && (
                <div className="flex items-start gap-1.5">
                  <Badge tone={task.learned.skill.decision === 'promoted' ? 'ok' : task.learned.skill.decision === 'rolled-back' ? 'err' : 'warn'}>
                    {{ trial: '技能试用', promoted: '技能转正', 'rolled-back': '技能回退', skipped: '未改技能' }[task.learned.skill.decision] ?? task.learned.skill.decision}
                  </Badge>
                  <span className="text-text-secondary">{task.learned.skill.reason}</span>
                </div>
              )}
            </div>
          </section>
        )}

        <section>
          <SectionTitle icon="eval">本次指标</SectionTitle>
          <div className="grid grid-cols-3 gap-1.5">
            <Metric label="耗时" value={running ? '进行中' : fmtDuration(task.metrics.durationMs)} />
            <Metric label="首次通过" value={running && !task.checks.length ? '—' : task.metrics.firstPass ? '是' : '否'} {...(running && !task.checks.length ? {} : { tone: task.metrics.firstPass ? ('ok' as const) : ('warn' as const) })} />
            <Metric label="修复轮数" value={task.metrics.repairRounds} tone={task.metrics.repairRounds ? 'warn' : undefined} />
            <Metric label="计划修订" value={task.metrics.planRevisions} />
            <Metric label="工具调用" value={task.metrics.toolCalls} hint={task.metrics.toolErrors ? `出错 ${task.metrics.toolErrors}` : undefined} />
            <Metric label="你的介入" value={task.metrics.interventions} />
          </div>
        </section>

        {task.inputs.length > 0 && (
          <section>
            <SectionTitle icon="paperclip">输入文件</SectionTitle>
            {task.inputs.map((p) => <div key={p} className="truncate font-mono text-[12px] text-text-secondary">{p}</div>)}
          </section>
        )}
      </aside>

      {/* 底部补充 / 纠正 */}
      <div className="pointer-events-none fixed right-0 bottom-0 left-0 z-20 min-[861px]:left-[var(--sidebar-w)]">
        <div className="pointer-events-auto mx-auto max-w-[880px] px-4 pb-4">
          <div className="flex items-end gap-2 rounded-lg border border-border-strong bg-bg-elevated p-2 shadow-2">
            <Textarea
              unstyled
              autoGrow
              maxAutoHeight={160}
              rows={1}
              value={msg}
              placeholder={running ? '随时补充或纠正（会先停下当前步骤，再带着新信息继续）…' : '补充、纠正，或让它在这个结果上继续改…'}
              className="min-h-[34px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[13.5px] text-text-primary outline-none placeholder:text-text-muted"
              onChange={(e) => setMsg(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && msg.trim()) {
                  e.preventDefault();
                  void act('message', { text: msg.trim() }).then(() => setMsg(''));
                }
              }}
            />
            <Button variant="primary" size="icon" disabled={!msg.trim() || busy} onClick={() => void act('message', { text: msg.trim() }).then(() => setMsg(''))} aria-label="发送">
              <Icon name="send" size={16} />
            </Button>
          </div>
        </div>
      </div>

      <ArtifactPreview taskId={task.id} artifact={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
