import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { TopbarSlot } from '@/components/topbar-slot';
import { Badge, Button, Card, ChipButton, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, EmptyState, Icon, Input, PageHeader, Spinner, Textarea } from '@/components/ui';
import { del, get, post } from '@/lib/api';
import { cn } from '@/lib/cn';
import { relTime } from '@/lib/format';
import { toast } from '@/lib/toast';
import { FACT_STATUS_LABEL, KIND_LABEL, SCOPE_LABEL, SOURCE_LABEL, type Fact, type FactLog, type FactStats } from '@/lib/task-types';

type Filter = 'active' | 'pending' | 'all';

const ACTION_LABEL: Record<string, string> = {
  created: '写入',
  reinforced: '再次确认（强化）',
  superseded: '被新版本取代',
  confirmed: '你确认生效',
  deleted: '你删除',
  restored: '你恢复',
  reverted: '回退到此版本',
  expired: '过期',
  demoted: '降级为待确认',
  conflict: '与已有记忆冲突',
};

function FactDetail({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<{ fact: Fact; chain: Fact[]; log: FactLog[]; usedBy: { id: string; title: string; status: string; createdAt: number }[] } | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const load = useCallback(async () => {
    if (id === null) return;
    try {
      const d = await get<NonNullable<typeof data>>(`/api/facts/${id}`);
      setData(d);
      setDraft(d.fact.content);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    }
  }, [id]);
  useEffect(() => {
    setData(null);
    setEditing(false);
    void load();
  }, [load]);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      const r = (await fn()) as Fact | undefined;
      toast(ok, 'ok');
      onChanged();
      if (r && typeof r === 'object' && 'id' in r && r.id !== id) onClose();
      else void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    }
  };
  const f = data?.fact;
  return (
    <Dialog open={id !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="top-[6vh] w-[min(760px,calc(100vw-32px))]">
        <DialogHeader>
          <DialogTitle>记忆 M#{id}</DialogTitle>
        </DialogHeader>
        <DialogBody className="max-h-[72vh] overflow-y-auto">
          {!f || !data ? (
            <Spinner />
          ) : (
            <div className="grid gap-4">
              <div>
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                  <Badge tone={f.status === 'active' ? 'ok' : f.status === 'pending' ? 'warn' : 'neutral'}>{FACT_STATUS_LABEL[f.status]}</Badge>
                  <Badge tone="neutral">{SCOPE_LABEL(f.scope)}</Badge>
                  <Badge tone="accent">{KIND_LABEL[f.kind]}</Badge>
                  <span className="text-[12px] text-text-muted">来源：{SOURCE_LABEL[f.source]} · 置信度 {f.confidence.toFixed(2)}</span>
                </div>
                <div className="text-[13px] font-medium text-text-primary">{f.subject}</div>
                {editing ? (
                  <Textarea autoGrow value={draft} onChange={(e) => setDraft(e.target.value)} className="mt-1.5 w-full" />
                ) : (
                  <div className="mt-1 text-[14px] leading-relaxed text-text-primary">{f.content}</div>
                )}
                {f.evidence.quote && <div className="mt-2 border-l-2 border-border-strong pl-2.5 text-[12.5px] text-text-secondary">原话：“{f.evidence.quote}”</div>}
                {f.evidence.note && <div className="mt-1 text-[12px] text-text-muted">{f.evidence.note}</div>}
                {f.evidence.taskId && (
                  <div className="mt-1 text-[12px] text-text-muted">
                    出处：<Link to={`/t/${f.evidence.taskId}`}>{f.evidence.taskId}</Link>
                    {f.evidence.events?.length ? `（执行记录 #${f.evidence.events.join(' #')}）` : ''}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-4 gap-2 text-center text-[12px] text-text-muted">
                {[
                  ['被召回', f.useCount],
                  ['所在任务成功', f.successCount],
                  ['所在任务失败', f.failCount],
                  ['你重复说过', f.repeatCount],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-md bg-bg-sidebar py-2">
                    <div className="text-[16px] font-semibold text-text-primary tabular-nums">{v}</div>
                    {k}
                  </div>
                ))}
              </div>

              {data.chain.length > 1 && (
                <div>
                  <div className="mb-1.5 text-[12px] font-semibold text-text-muted">版本链（旧 → 新）</div>
                  <ol className="m-0 grid list-none gap-1.5 p-0">
                    {data.chain.map((c) => (
                      <li key={c.id} className={cn('flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-[12.5px]', c.id === f.id ? 'border-accent-border bg-accent-soft/40' : 'border-border-subtle')}>
                        <span className="font-mono text-[11px] text-text-muted">M#{c.id}</span>
                        <span className={cn('flex-1', c.status !== 'active' && 'text-text-muted')}>{c.content}</span>
                        <Badge tone={c.status === 'active' ? 'ok' : 'neutral'}>{FACT_STATUS_LABEL[c.status]}</Badge>
                        {c.status === 'superseded' && (
                          <Button size="sm" variant="ghost" onClick={() => void run(() => post(`/api/facts/${c.id}/revert`), `已回退到 M#${c.id}`)}>
                            回退到此版
                          </Button>
                        )}
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              <div>
                <div className="mb-1.5 text-[12px] font-semibold text-text-muted">变更记录</div>
                <div className="grid gap-1">
                  {data.log.map((l, i) => (
                    <div key={i} className="flex gap-2 text-[12px] text-text-secondary">
                      <span className="w-[92px] shrink-0 text-text-muted tabular-nums">{new Date(l.ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                      <span className="font-mono text-[11px] text-text-muted">M#{l.factId}</span>
                      <span>
                        {ACTION_LABEL[l.action] ?? l.action}
                        {l.detail.reason ? `：${l.detail.reason}` : ''}
                        {l.detail.taskId ? <> · <Link to={`/t/${l.detail.taskId}`}>{l.detail.taskId}</Link></> : null}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {data.usedBy.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[12px] font-semibold text-text-muted">用到它的任务</div>
                  <div className="flex flex-wrap gap-1.5">
                    {data.usedBy.map((t) => (
                      <Link key={t.id} to={`/t/${t.id}`} className="rounded-sm border border-border-subtle px-2 py-1 text-[12px] text-text-secondary no-underline hover:border-border-strong">
                        {t.title} <span className={t.status === 'done' ? 'text-status-ok' : 'text-status-err'}>●</span>
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </DialogBody>
        {f && (
          <DialogFooter>
            {f.status === 'deleted' ? (
              <Button onClick={() => void run(() => post(`/api/facts/${f.id}/status`, { status: 'active' }), '已恢复')}>恢复</Button>
            ) : (
              <Button variant="danger" onClick={() => void run(() => del(`/api/facts/${f.id}`), '已删除（可在“全部”里恢复）')}>
                <Icon name="trash" size={13} />
                删除
              </Button>
            )}
            {f.status === 'pending' && (
              <Button variant="soft" onClick={() => void run(() => post(`/api/facts/${f.id}/status`, { status: 'active' }), '已确认生效')}>
                <Icon name="check" size={13} />
                确认生效
              </Button>
            )}
            <div className="flex-1" />
            {editing ? (
              <>
                <Button variant="ghost" onClick={() => setEditing(false)}>取消</Button>
                <Button variant="primary" disabled={!draft.trim() || draft === f.content} onClick={() => void run(() => post(`/api/facts/${f.id}`, { content: draft.trim() }), '已保存为新版本，旧版本保留在版本链里')}>
                  保存为新版本
                </Button>
              </>
            ) : (
              f.status !== 'deleted' && (
                <Button onClick={() => setEditing(true)}>
                  <Icon name="edit" size={13} />
                  修改
                </Button>
              )
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AddFact({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ subject: '', content: '', scope: 'global', kind: 'convention' });
  const save = async () => {
    try {
      const r = await post<{ action: string; reason: string }>('/api/facts', form);
      toast(r.action === 'reinforced' ? '已有相同记忆，已强化' : r.action === 'superseded' ? `更新了旧记忆：${r.reason}` : '已记住', 'ok');
      setForm({ subject: '', content: '', scope: 'global', kind: 'convention' });
      onDone();
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>新增记忆</DialogTitle>
        </DialogHeader>
        <DialogBody className="grid gap-3">
          <Input placeholder="主题（10 字内），如：报告金额单位" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
          <Textarea autoGrow rows={3} placeholder="完整的规则，如：报告金额统一用万元，保留 1 位小数" value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} />
          <div className="flex flex-wrap gap-2">
            <Input className="flex-1" placeholder="范围：global 或 项目名" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })} />
            <div className="flex gap-1">
              {(['convention', 'preference', 'fact'] as const).map((k) => (
                <ChipButton key={k} active={form.kind === k} onClick={() => setForm({ ...form, kind: k })}>
                  {KIND_LABEL[k]}
                </ChipButton>
              ))}
            </div>
          </div>
          <div className="text-[12px] text-text-muted">写入时会自动和同范围的记忆比对：重复的会强化，同一主题的新说法会取代旧的（旧版本保留可回退）。</div>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={!form.subject.trim() || !form.content.trim()} onClick={() => void save()}>保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MemoryView() {
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('active');
  const [q, setQ] = useState('');
  const [data, setData] = useState<{ facts: Fact[]; stats: FactStats } | null>(null);
  const [adding, setAdding] = useState(false);
  const openId = params.get('id') ? Number(params.get('id')) : null;

  const load = useCallback(async () => {
    try {
      setData(await get(`/api/facts?status=${filter}${q ? `&q=${encodeURIComponent(q)}` : ''}`));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    }
  }, [filter, q]);
  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const m = new Map<string, Fact[]>();
    for (const f of data?.facts ?? []) m.set(f.scope, [...(m.get(f.scope) ?? []), f]);
    return [...m].sort((a, b) => (a[0] === 'global' ? -1 : b[0] === 'global' ? 1 : a[0].localeCompare(b[0])));
  }, [data]);

  return (
    <div className="mx-auto max-w-[980px] px-4 pt-6 pb-16 sm:px-6">
      <TopbarSlot title="记忆" />
      <PageHeader
        title="它记得什么"
        description="你说过的约定和偏好、项目事实、从任务里验证过的经验。每条都有来源、版本和使用记录；你可以随时修改（生成新版本）、删除或回退。复盘得出但还没验证的经验会先放在“待确认”，不会影响任务。"
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            <Icon name="plus" size={14} />
            新增
          </Button>
        }
      />
      {data && (
        <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ['生效中', data.stats.active, 'ok'],
            ['待确认', data.stats.pending, 'warn'],
            ['已被取代', data.stats.superseded, ''],
            ['你重复纠正', data.stats.repeats, ''],
          ].map(([k, v, tone]) => (
            <Card key={k} className="px-3.5 py-2.5">
              <div className="text-[11.5px] text-text-muted">{k}</div>
              <div className={cn('text-[20px] font-semibold tabular-nums', tone === 'ok' && 'text-status-ok', tone === 'warn' && 'text-status-warn')}>{v}</div>
            </Card>
          ))}
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {(['active', 'pending', 'all'] as const).map((k) => (
          <ChipButton key={k} active={filter === k} onClick={() => setFilter(k)}>
            {{ active: '生效中', pending: '待确认', all: '全部（含历史与已删除）' }[k]}
          </ChipButton>
        ))}
        <Input className="ml-auto w-56" placeholder="搜索…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {!data ? (
        <Spinner />
      ) : groups.length === 0 ? (
        <Card>
          <EmptyState iconName="memory" title={filter === 'pending' ? '没有待确认的经验' : '还没有记忆'} description="在工作台告诉它“记住：……”，或者在任务里纠正它，它会记下来并在之后的任务里自动找回。" />
        </Card>
      ) : (
        <div className="grid gap-5">
          {groups.map(([scope, list]) => (
            <div key={scope}>
              <div className="mb-1.5 flex items-center gap-2 text-[12px] font-semibold text-text-muted">
                <Icon name={scope.startsWith('project:') ? 'folder' : scope.startsWith('skill:') ? 'layers' : scope === 'env' ? 'terminal' : 'sparkle'} size={13} />
                {SCOPE_LABEL(scope)}
                <span className="font-normal">{list.length}</span>
              </div>
              <Card className="overflow-hidden">
                {list.map((f) => (
                  <button key={f.id} type="button" onClick={() => setParams({ id: String(f.id) })} className="flex w-full cursor-pointer items-start gap-3 border-b border-border-subtle px-4 py-3 text-left transition-colors last:border-0 hover:bg-bg-hover">
                    <span className="mt-0.5 w-12 shrink-0 font-mono text-[11px] text-text-muted">M#{f.id}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13px] font-medium text-text-primary">{f.subject}</span>
                        <Badge tone="accent">{KIND_LABEL[f.kind]}</Badge>
                        {f.status !== 'active' && <Badge tone={f.status === 'pending' ? 'warn' : 'neutral'}>{FACT_STATUS_LABEL[f.status]}</Badge>}
                        {f.supersedes && <Badge tone="neutral">v{'>'}1</Badge>}
                      </div>
                      <div className={cn('mt-0.5 text-[13px] leading-relaxed', f.status === 'active' || f.status === 'pending' ? 'text-text-secondary' : 'text-text-muted line-through')}>{f.content}</div>
                    </div>
                    <div className="shrink-0 text-right text-[11.5px] text-text-muted">
                      <div>{SOURCE_LABEL[f.source]}</div>
                      <div>{f.useCount ? `用过 ${f.useCount} 次` : relTime(f.updatedAt)}</div>
                    </div>
                  </button>
                ))}
              </Card>
            </div>
          ))}
        </div>
      )}
      <FactDetail
        id={openId}
        onClose={() => {
          params.delete('id');
          setParams(params);
        }}
        onChanged={() => void load()}
      />
      <AddFact open={adding} onClose={() => setAdding(false)} onDone={() => void load()} />
    </div>
  );
}
