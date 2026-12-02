import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Badge, Button, ConfirmDialog, EmptyState, Icon, Skeleton, Spinner, StatusDot, toast } from '@/components/ui';
import { useEvidencePreview } from '@/hooks/use-evidence-preview';
import { get, post } from '@/lib/api';
import { relTime } from '@/lib/format';
import { NEEDS_YOU, STAGE_LABEL, stageTone, useAppStore, useMember } from '@/store/use-app-store';
import type { WorkDetail, WorkView } from '@/types';
import { AttentionCard, Composer, sourceLabel, Transcript, type ExtraNode } from '@/views/conversation/parts';
import { useSessionTranscript } from '@/views/conversation/use-session-transcript';
import { WorkspaceDrawer } from '@/views/chat/workspace-drawer';
import { useStickToBottom } from '@/views/conversation/use-stick-to-bottom';

export function WorkView() {
  const { id } = useParams();
  return id ? <WorkDetailPage id={id} /> : <WorkList />;
}

// —— 看板：按“在等谁”分列（参考 multica） ——

const COLUMNS: { key: string; label: string; icon: string; tone: 'ok' | 'warn' | 'err' | 'muted'; match: (w: WorkView) => boolean }[] = [
  { key: 'queued', label: '排队中', icon: 'clock', tone: 'muted', match: (w) => w.stage === 'queued' },
  { key: 'working', label: '进行中', icon: 'bolt', tone: 'ok', match: (w) => w.stage === 'working' || w.stage === 'idle' },
  { key: 'you', label: '等你', icon: 'check', tone: 'warn', match: (w) => w.stage === 'answer' || w.stage === 'review' },
  { key: 'blocked', label: '受阻', icon: 'shield-alert', tone: 'err', match: (w) => w.stage === 'blocked' || w.stage === 'failed' },
  { key: 'done', label: '已结束', icon: 'check', tone: 'muted', match: (w) => w.stage === 'ended' },
];

function WorkList() {
  const navigate = useNavigate();
  const [all, setAll] = useState<WorkView[] | null>(null);
  const [who, setWho] = useState('');
  const live = useAppStore((s) => s.workIndex);
  const members = useAppStore((s) => s.members);
  useEffect(() => {
    void get<WorkView[]>('/api/work?filter=all').then(setAll, () => setAll([]));
  }, []);
  const merged = useMemo(() => {
    const base = (all ?? []).map((w) => live[w.id] ?? w);
    const extra = Object.values(live).filter((w) => !(all ?? []).some((x) => x.id === w.id));
    return [...extra, ...base].filter((w) => !who || w.assignee === who).sort((a, b) => b.updatedAt - a.updatedAt);
  }, [all, live, who]);
  if (!all) return <Skeleton className="mx-auto mt-8 h-40 w-full max-w-[860px]" />;
  return (
    <div className="flex h-full flex-col px-6 py-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="type-card-title text-[18px] text-text-primary">工作</h2>
          <p className="mt-1 text-[13px] text-text-secondary">Crab 把事情派给团队成员并行去做；每项工作有自己的会话和目录，需要你时会出现在“等你”一列和对话顶部。</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <ChipFilter active={!who} onClick={() => setWho('')}>
            全部
          </ChipFilter>
          {members.map((m) => (
            <ChipFilter key={m.name} active={who === m.name} onClick={() => setWho(m.name)}>
              {m.avatar} {m.title}
            </ChipFilter>
          ))}
        </div>
      </div>
      {merged.length === 0 && !who ? (
        <div className="mt-10">
          <EmptyState title="还没有工作" description="在对话里交给 Crab 一件需要花时间的事，它会派给合适的团队成员。" action={<Button onClick={() => navigate('/chat')}>去对话</Button>} />
        </div>
      ) : (
        <div className="mt-5 flex min-h-0 flex-1 gap-3 overflow-x-auto pb-2">
          {COLUMNS.map((col) => {
            const list = merged.filter(col.match).slice(0, col.key === 'done' ? 40 : 200);
            return (
              <section key={col.key} className="flex w-[272px] shrink-0 flex-col rounded-lg bg-bg-sidebar">
                <div className="flex items-center gap-2 px-3 pt-3 pb-2">
                  <StatusDot tone={col.tone} />
                  <span className="text-[13px] font-semibold text-text-primary">{col.label}</span>
                  <span className="text-[12px] text-text-muted">{list.length}</span>
                </div>
                <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
                  {list.length === 0 && <div className="px-2 py-4 text-center text-[12px] text-text-muted">无</div>}
                  {list.map((w) => (
                    <BoardCard key={w.id} w={w} onOpen={() => navigate(`/work/${w.id}`)} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ChipFilter({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={active ? 'h-7 rounded-full border border-accent-border bg-accent-soft px-3 text-[12px] text-accent-text' : 'h-7 rounded-full border border-border-subtle px-3 text-[12px] text-text-secondary hover:bg-bg-hover'}>
      {children}
    </button>
  );
}

function BoardCard({ w, onOpen }: { w: WorkView; onOpen: () => void }) {
  const m = useMember(w.assignee);
  const summary = w.report && w.report.status !== 'progress' ? (w.report.question?.text ?? w.report.summary).replace(/```\w*|[#*`>]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return (
    <button type="button" onClick={onOpen} className="flex flex-col gap-2 rounded-md border border-border-subtle bg-bg-card px-3 py-2.5 text-left shadow-1 transition-colors hover:border-border-strong">
      <div className="flex items-center gap-1.5 text-[11px] text-text-muted">
        <span className="font-mono">{w.id.slice(-6)}</span>
        <span className="ml-auto inline-flex items-center gap-1">
          {w.stage === 'working' ? (
            <>
              <Spinner /> 执行中
            </>
          ) : w.ended?.outcome === 'stopped' ? (
            '已叫停'
          ) : (
            STAGE_LABEL[w.stage]
          )}
        </span>
      </div>
      <div className="line-clamp-2 text-[13.5px] leading-snug font-medium text-text-primary">{w.title}</div>
      {summary && <div className="line-clamp-2 text-[12px] text-text-secondary">{summary}</div>}
      <div className="flex items-center gap-1.5 text-[11.5px] text-text-muted">
        <span className="text-[13px]">{m.avatar}</span>
        <span className="text-text-secondary">{m.title}</span>
        {w.source !== 'chat' && <Badge className="h-[18px] px-1.5 text-[10.5px]">{sourceLabel(w.source)}</Badge>}
        <span className="ml-auto">{relTime(w.updatedAt)}</span>
      </div>
    </button>
  );
}

// —— 详情：来龙去脉 + 完整执行过程 ——

const REPORT_LABEL: Record<string, string> = { progress: '进展', question: '提问', ready: '交付', blocked: '受阻', failed: '失败', dropped: '无需处理' };
/** "writer→reviewer：说明" → "写手 → 审查员" */
function handoffLabel(text: string, members: { name: string; title: string }[]): string {
  const m = /^([\w-]+)→([\w-]+)：/.exec(text);
  if (!m) return text.slice(0, 60);
  const t = (n: string) => members.find((x) => x.name === n)?.title ?? n;
  return `${t(m[1] ?? '')} → ${t(m[2] ?? '')}`;
}

const EVENT_LABEL: Record<string, string> = { handoff: '交接', accepted: '验收通过', returned: '退回修改', stopped: '已叫停', resumed: '恢复执行', retried: '重试', interrupted: '服务重启，执行被中断', replied: '已回复到原对话' };

function WorkDetailPage({ id }: { id: string }) {
  const navigate = useNavigate();
  const [w, setW] = useState<WorkDetail | null>(null);
  const [error, setError] = useState('');
  const [confirmStop, setConfirmStop] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const liveView = useAppStore((s) => s.workIndex[id]);
  const refreshMain = useAppStore((s) => s.refreshMain);
  const { openEvidence, evidenceDialog } = useEvidencePreview();

  const load = useCallback(async () => {
    try {
      setW(await get<WorkDetail>(`/api/work/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load, liveView?.updatedAt]);

  // 多位成员接力过时，可以切换查看每个人的执行过程；默认看当前负责人
  const [runSession, setRunSession] = useState<string | undefined>();
  const shownSession = runSession ?? w?.sessionId;
  const running = w?.run === 'running' && shownSession === w?.sessionId;
  const assignee = useMember(w?.assignee);
  const members = useAppStore((s) => s.members);
  const shownMember = members.find((x) => x.name === w?.runs.find((r) => r.sessionId === shownSession)?.agent);
  const { items: rawItems, appendUser } = useSessionTranscript(shownSession, running);
  // 第一条输入是 Crab 交代的简报，不是你说的话
  const items = useMemo(() => {
    let first = true;
    return rawItems.map((it) => {
      if (it.type !== 'user') return it;
      const from = first ? (/把这项工作交给你：/.test(it.content) ? '交接' : 'Crab 的简报') : /把这项工作交给你：/.test(it.content) ? '交接' : undefined;
      first = false;
      return from ? { ...it, from } : it;
    });
  }, [rawItems]);
  const pageRef = useRef<HTMLDivElement>(null);
  const { pin } = useStickToBottom(pageRef, Boolean(w));

  const extras: ExtraNode[] = useMemo(() => {
    if (!w) return [];
    const out: ExtraNode[] = w.reports
      .filter((r) => r.status !== 'progress')
      .map((r) => ({
        id: r.id,
        ts: r.ts,
        node: (
          <div className="ml-10 flex items-start gap-2 rounded-md border border-border-subtle bg-bg-sidebar px-3 py-2 text-[12.5px]">
            <Badge tone={r.status === 'failed' || r.status === 'blocked' ? 'err' : r.status === 'ready' ? 'ok' : 'warn'}>{REPORT_LABEL[r.status]}</Badge>
            <div className="min-w-0 flex-1 whitespace-pre-wrap text-text-primary">
              {r.question?.text ?? r.summary}
              {r.question?.options?.length ? <div className="mt-1 text-text-muted">选项：{r.question.options.join(' / ')}</div> : null}
            </div>
          </div>
        ),
      }));
    for (const [i, e] of w.events.entries()) {
      if (!EVENT_LABEL[e.kind]) continue;
      out.push({
        id: `ev-${i}`,
        ts: e.ts,
        node: (
          <div className="flex items-center gap-3 text-[11.5px] text-text-muted">
            <span className="h-px flex-1 bg-border-subtle" />
            {EVENT_LABEL[e.kind]}
            {e.kind === 'handoff' && e.text ? `：${handoffLabel(e.text, members)}` : e.text && e.kind !== 'replied' ? `：${e.text.slice(0, 80)}` : ''} · {relTime(e.ts)}
            <span className="h-px flex-1 bg-border-subtle" />
          </div>
        ),
      });
    }
    return out;
  }, [w, members]);

  if (error) return <EmptyState title="打不开这项工作" description={error} action={<Button onClick={() => navigate('/work')}>返回工作列表</Button>} />;
  if (!w) return <Skeleton className="mx-auto mt-8 h-60 w-full max-w-[820px]" />;

  const view: WorkView = { id: w.id, title: w.title, assignee: w.assignee, stage: w.stage, source: w.mandate.source, actor: w.mandate.actor, createdAt: w.createdAt, updatedAt: w.updatedAt, ...(w.reports.at(-1) ? { report: w.reports.at(-1) as NonNullable<WorkView['report']> } : {}) };
  const stopped = w.ended?.outcome === 'stopped';

  const send = async (text: string) => {
    appendUser(text);
    requestAnimationFrame(pin);
    try {
      await post(`/api/work/${w.id}/messages`, { text });
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    }
  };

  return (
    <div ref={pageRef} className="mx-auto flex min-h-full w-full max-w-[820px] flex-col px-5">
      <div className="pt-5">
        <button type="button" onClick={() => navigate(-1)} className="inline-flex items-center gap-1 text-[12px] text-text-muted hover:text-text-primary">
          <Icon name="arrow-left" size={13} /> 返回
        </button>
        <div className="mt-2 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-[19px] leading-snug font-semibold text-text-primary">{w.title}</h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-text-muted">
              <span className="inline-flex items-center gap-1.5">
                {running ? <Spinner /> : <StatusDot tone={stageTone(w.stage)} />}
                {stopped ? '已叫停' : w.ended?.outcome === 'done' ? '已完成' : STAGE_LABEL[w.stage]}
              </span>
              <span className="inline-flex items-center gap-1 text-text-secondary">
                <span className="text-[13px]">{assignee.avatar}</span>负责人 {assignee.title}
              </span>
              <span>来自 {sourceLabel(w.mandate.source)} · {w.mandate.actor.name ?? w.mandate.actor.id}</span>
              <span>{w.mandate.strength === 'explicit' ? '直接请求' : `规则${w.mandate.ruleName ? `「${w.mandate.ruleName}」` : ''}`}</span>
              <span>{relTime(w.createdAt)}</span>
            </div>
          </div>
          {w.sessionId && (
            <Button size="sm" variant="ghost" onClick={() => setFilesOpen(true)}>
              <Icon name="folder" size={13} /> 工作目录
            </Button>
          )}
          {!w.ended && (
            <Button size="sm" variant="ghost" onClick={() => setConfirmStop(true)}>
              <Icon name="stop" size={12} /> 叫停
            </Button>
          )}
        </div>
        <div className="mt-3 rounded-md border border-border-subtle bg-bg-sidebar px-3.5 py-2.5 text-[12.5px] text-text-secondary">
          <span className="font-medium text-text-primary">授权范围</span>：{w.mandate.scope}
          {w.origin.trigger && (
            <div className="mt-1.5 border-l-2 border-border-strong pl-2.5 text-text-primary">
              {w.origin.trigger.actor.name ?? w.origin.trigger.actor.id}：{w.origin.trigger.text}
            </div>
          )}
        </div>
        {w.deliveryError && <div className="mt-2 rounded-md border border-status-err-border bg-status-err-soft px-3 py-2 text-[12.5px] text-status-err">{w.deliveryError}</div>}
        {NEEDS_YOU.has(w.stage) && (
          <div className="mt-3">
            <AttentionCard
              work={view}
              onDone={() => {
                void load();
                void refreshMain();
              }}
            />
          </div>
        )}
      </div>

      {w.runs.length > 1 && (
        <div className="mt-4 flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-text-muted">执行过程：</span>
          {w.runs.map((r) => {
            const m = members.find((x) => x.name === r.agent);
            const active = r.sessionId === shownSession;
            return (
              <button key={r.sessionId} type="button" onClick={() => setRunSession(r.sessionId === w.sessionId ? undefined : r.sessionId)} className={active ? 'h-7 rounded-full border border-accent-border bg-accent-soft px-3 text-accent-text' : 'h-7 rounded-full border border-border-subtle px-3 text-text-secondary hover:bg-bg-hover'}>
                {m?.avatar ?? '🤖'} {m?.title ?? r.agent}
                {r.sessionId === w.sessionId ? ' · 当前' : ''}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex-1 py-6">
        {items.length === 0 && !running ? (
          <div className="py-10 text-center text-[13px] text-text-muted">{w.run === 'none' || w.stage === 'queued' ? '排队中，等待空闲的执行槽位…' : '还没有执行记录'}</div>
        ) : (
          <Transcript
            items={items}
            extras={shownSession === w.sessionId ? extras : []}
            agentName={shownMember?.title ?? assignee.title}
            agentAvatar={shownMember?.avatar ?? assignee.avatar}
            onRefClick={(rid) => void openEvidence(rid)}
          />
        )}
      </div>

      <div className="sticky bottom-0 -mx-5 bg-gradient-to-t from-bg-canvas from-70% to-transparent px-5 pt-4 pb-5">
        <Composer
          onSend={send}
          disabled={stopped}
          placeholder={stopped ? '这项工作已叫停' : w.ended ? '发消息会让这项工作继续…' : '补充要求、回答问题，或提修改意见…'}
          footer={<span>消息直接发给这项工作，不经过主对话</span>}
        />
      </div>
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title="叫停这项工作？"
        description="会中止正在进行的执行并撤回授权；之后它不会再接收消息。"
        confirmLabel="叫停"
        danger
        onConfirm={async () => {
          await post(`/api/work/${w.id}/stop`, {});
          setConfirmStop(false);
          void load();
          void refreshMain();
        }}
      />
      {filesOpen && w.sessionId && <WorkspaceDrawer sessionId={w.sessionId} onClose={() => setFilesOpen(false)} onRefClick={(rid) => void openEvidence(rid)} />}
      {evidenceDialog}
    </div>
  );
}
