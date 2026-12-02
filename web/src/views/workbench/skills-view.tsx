import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Markdown } from '@/components/markdown';
import { TopbarSlot } from '@/components/topbar-slot';
import { AlertBox, Badge, Button, Card, Icon, PageHeader, Spinner } from '@/components/ui';
import { get, post } from '@/lib/api';
import { cn } from '@/lib/cn';
import { fmtDate } from '@/lib/format';
import { toast } from '@/lib/toast';
import type { SkillCard, SkillRunStat, SkillState, SkillVersion, TaskSummary } from '@/lib/task-types';
import { fmtDuration, TaskStatusBadge } from './parts';

const V_TONE: Record<SkillVersion['status'], 'ok' | 'warn' | 'neutral' | 'err'> = { stable: 'ok', trial: 'warn', retired: 'neutral', 'rolled-back': 'err' };
const V_LABEL: Record<SkillVersion['status'], string> = { stable: '稳定', trial: '试用中', retired: '已退役', 'rolled-back': '已回退' };

function statLine(s: SkillRunStat): string {
  if (!s.runs) return '还没用过';
  return `${s.ok}/${s.runs} 成功 · 首次通过 ${Math.round((s.firstPass / s.runs) * 100)}% · 平均修复 ${s.avgRepairs.toFixed(1)} 轮 · ${fmtDuration(s.avgDurationMs)}`;
}

export function SkillsView() {
  const { name } = useParams();
  return name ? <SkillDetail name={name} /> : <SkillList />;
}

function SkillList() {
  const [list, setList] = useState<SkillCard[] | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    void get<SkillCard[]>('/api/skill-registry').then(setList).catch((e) => toast(String(e), 'err'));
  }, []);
  return (
    <div className="mx-auto max-w-[1040px] px-4 pt-6 pb-16 sm:px-6">
      <TopbarSlot title="技能" />
      <PageHeader title="技能" description="技能 = 做法说明 + 自带脚本 + 自动检查。每次修改都是一个不可变的新版本：复盘得出的改进先“试用”，接下来两次任务不比原来差才转正，变差立刻回退。" />
      {!list ? (
        <Spinner />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {list.map((s) => (
            <button key={s.name} type="button" onClick={() => navigate(`/skills/${s.name}`)} className="cursor-pointer text-left">
              <Card className="h-full px-4 py-3.5 transition-colors hover:border-border-strong">
                <div className="flex items-center gap-2">
                  <span className="grid h-8 w-8 place-items-center rounded-md bg-accent-soft text-accent-text">
                    <Icon name={s.icon} size={16} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold text-text-primary">{s.title}</div>
                    <div className="font-mono text-[11px] text-text-muted">{s.name}</div>
                  </div>
                  <Badge tone="neutral">v{s.state.active}</Badge>
                  {s.state.trial && <Badge tone="warn">v{s.state.trial.v} 试用 · 剩 {s.state.trial.runsLeft} 次</Badge>}
                </div>
                <p className="mt-2 mb-2 line-clamp-2 text-[12.5px] leading-relaxed text-text-secondary">{s.description}</p>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-text-muted">
                  <span>{statLine(s.stats)}</span>
                  <span>{s.checks} 条自动检查</span>
                  <span>{s.state.versions.length} 个版本</span>
                </div>
              </Card>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SkillDetail({ name }: { name: string }) {
  const [d, setD] = useState<{ manifest: { title: string; description: string; triggers: string[]; requires: string[]; inputs: { name: string; desc: string; required?: boolean }[]; outputs: { pattern: string; desc: string }[]; checks: Record<string, unknown>[] }; state: SkillState; versions: (SkillVersion & { stats: SkillRunStat })[]; tasks: TaskSummary[] } | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [diff, setDiff] = useState<{ op: ' ' | '+' | '-'; line: string }[] | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [view, setView] = useState<'diff' | 'source'>('diff');

  const load = useCallback(async () => {
    try {
      const r = await get<NonNullable<typeof d>>(`/api/skill-registry/${name}`);
      setD(r);
      setSel((s) => s ?? r.state.active);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    }
  }, [name]);
  useEffect(() => {
    void load();
  }, [load]);

  const selected = d?.versions.find((v) => v.v === sel);
  useEffect(() => {
    if (!selected) return;
    setDiff(null);
    setSource(null);
    if (selected.parent) void get<typeof diff>(`/api/skill-registry/${name}/diff?a=${selected.parent}&b=${selected.v}`).then(setDiff).catch(() => setDiff([]));
    void get<{ text: string }>(`/api/skill-registry/${name}/source?v=${selected.v}`).then((r) => setSource(r.text)).catch(() => undefined);
    setView(selected.parent ? 'diff' : 'source');
  }, [name, selected]);

  const act = async (path: string, body: unknown, ok: string) => {
    try {
      await post(`/api/skill-registry/${name}/${path}`, body);
      toast(ok, 'ok');
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    }
  };

  if (!d) return <div className="p-8"><Spinner /></div>;
  const m = d.manifest;
  return (
    <div className="mx-auto max-w-[1180px] px-4 pt-5 pb-16 sm:px-6">
      <TopbarSlot title={`技能 · ${m.title}`} />
      <Link to="/skills" className="mb-2 inline-flex items-center gap-1 text-[12px] text-text-muted no-underline hover:text-text-primary">
        <Icon name="arrow-left" size={12} />
        全部技能
      </Link>
      <PageHeader title={m.title} description={m.description} />
      {d.state.trial && (
        <AlertBox tone="warn" iconName="branch" className="mb-4">
          v{d.state.trial.v} 正在试用：还需 {d.state.trial.runsLeft} 次任务。基线（v{d.state.stable}）首次通过率 {Math.round(d.state.trial.baseline.firstPassRate * 100)}%、平均修复 {d.state.trial.baseline.avgRepairs.toFixed(1)} 轮；任何一次检查最终失败会立刻回退。
        </AlertBox>
      )}
      <div className="grid gap-5 min-[1000px]:grid-cols-[360px_minmax(0,1fr)]">
        <div className="grid content-start gap-4">
          <Card className="px-4 py-3.5 text-[12.5px]">
            <div className="mb-2 text-[12px] font-semibold text-text-muted">能力边界</div>
            <div className="grid gap-2 text-text-secondary">
              <div><span className="text-text-muted">触发词：</span>{m.triggers.join('、') || '—'}</div>
              <div><span className="text-text-muted">依赖：</span>{m.requires.join('、') || '无'}</div>
              <div>
                <span className="text-text-muted">输入：</span>
                {m.inputs.map((i) => `${i.name}${i.required ? '*' : ''}（${i.desc}）`).join('；') || '—'}
              </div>
              <div>
                <span className="text-text-muted">输出：</span>
                {m.outputs.map((o) => `${o.pattern}（${o.desc}）`).join('；') || '—'}
              </div>
              <div>
                <span className="text-text-muted">执行后检查：</span>
                <ul className="mt-1 mb-0 pl-4">
                  {m.checks.map((c, i) => <li key={i}>{String(c.label ?? `${c.type} ${c.pattern ?? ''}`)}</li>)}
                </ul>
              </div>
            </div>
          </Card>

          <div>
            <div className="mb-2 text-[12px] font-semibold text-text-muted">版本</div>
            <div className="grid gap-1.5">
              {[...d.versions].reverse().map((v) => (
                <button key={v.v} type="button" onClick={() => setSel(v.v)} className={cn('cursor-pointer rounded-md border px-3 py-2.5 text-left transition-colors', sel === v.v ? 'border-accent-border bg-accent-soft/40' : 'border-border-subtle bg-bg-card hover:border-border-strong')}>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] font-semibold text-text-primary">v{v.v}</span>
                    <Badge tone={V_TONE[v.status]}>{V_LABEL[v.status]}</Badge>
                    {d.state.active === v.v && <Badge tone="accent">当前</Badge>}
                    {d.state.pinned === v.v && <Badge tone="info">已固定</Badge>}
                    <span className="ml-auto text-[11px] text-text-muted">{fmtDate(v.createdAt)}</span>
                  </div>
                  <div className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-text-secondary">{v.reason}</div>
                  {v.note && <div className="mt-0.5 text-[11.5px] text-text-muted">{v.note}</div>}
                  <div className="mt-1 text-[11.5px] text-text-muted">{statLine(v.stats)}</div>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="min-w-0">
          {selected && (
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-2.5">
                <span className="text-[13px] font-semibold">v{selected.v}</span>
                <span className="text-[12px] text-text-muted">来源：{selected.source}{selected.parent ? ` · 基于 v${selected.parent}` : ''}</span>
                {selected.evidence?.taskIds?.length ? (
                  <span className="text-[12px] text-text-muted">
                    依据：{selected.evidence.taskIds.map((t) => <Link key={t} to={`/t/${t}`} className="mr-1">{t}</Link>)}
                  </span>
                ) : null}
                <div className="ml-auto flex gap-1.5">
                  {selected.parent && (
                    <Button size="sm" variant={view === 'diff' ? 'soft' : 'ghost'} onClick={() => setView('diff')}>与 v{selected.parent} 对比</Button>
                  )}
                  <Button size="sm" variant={view === 'source' ? 'soft' : 'ghost'} onClick={() => setView('source')}>全文</Button>
                  {selected.status !== 'stable' && <Button size="sm" onClick={() => void act('promote', { v: selected.v }, `v${selected.v} 已转正`)}>转正</Button>}
                  {d.state.active !== selected.v && <Button size="sm" onClick={() => void act('rollback', { to: selected.v }, `已切换到 v${selected.v}`)}><Icon name="undo" size={12} />回退到此版</Button>}
                  <Button size="sm" variant="ghost" onClick={() => void act('pin', { v: d.state.pinned === selected.v ? null : selected.v }, d.state.pinned === selected.v ? '已取消固定' : `已固定在 v${selected.v}，不再自动试用新版本`)}>
                    <Icon name="pin" size={12} />
                    {d.state.pinned === selected.v ? '取消固定' : '固定'}
                  </Button>
                </div>
              </div>
              {selected.evidence?.lessons?.length ? (
                <div className="border-b border-border-subtle bg-status-warn-soft/40 px-4 py-2 text-[12.5px] text-text-secondary">
                  这一版新增的经验：{selected.evidence.lessons.join('；')}
                </div>
              ) : null}
              <div className="max-h-[70vh] overflow-auto">
                {view === 'diff' && selected.parent ? (
                  !diff ? (
                    <div className="p-4"><Spinner /></div>
                  ) : (
                    <pre className="m-0 py-2 font-mono text-[12px] leading-relaxed">
                      {diff.map((l, i) => (
                        <div key={i} className={cn('px-4 whitespace-pre-wrap', l.op === '+' && 'bg-status-ok-soft text-status-ok', l.op === '-' && 'bg-status-err-soft text-status-err line-through')}>
                          {l.op} {l.line}
                        </div>
                      ))}
                    </pre>
                  )
                ) : source === null ? (
                  <div className="p-4"><Spinner /></div>
                ) : (
                  <div className="px-5 py-3">
                    <Markdown content={source.replace(/^---[\s\S]*?---\n/, '')} />
                  </div>
                )}
              </div>
            </Card>
          )}

          {d.tasks.length > 0 && (
            <div className="mt-5">
              <div className="mb-2 text-[12px] font-semibold text-text-muted">最近用这个技能的任务</div>
              <Card className="overflow-hidden">
                {d.tasks.map((t) => (
                  <Link key={t.id} to={`/t/${t.id}`} className="flex items-center gap-3 border-b border-border-subtle px-4 py-2.5 text-[13px] no-underline last:border-0 hover:bg-bg-hover">
                    <Badge tone="neutral">v{t.skillVersion}</Badge>
                    <span className="min-w-0 flex-1 truncate text-text-primary">{t.title}</span>
                    <span className="text-[11.5px] text-text-muted">{t.metrics.firstPass ? '一次通过' : `修复 ${t.metrics.repairRounds} 轮`} · {fmtDuration(t.metrics.durationMs)}</span>
                    <TaskStatusBadge status={t.status} />
                  </Link>
                ))}
              </Card>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
