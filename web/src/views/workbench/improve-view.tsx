import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { TopbarSlot } from '@/components/topbar-slot';
import { Badge, Card, EmptyState, Icon, PageHeader, Spinner, Table, Tbody, Td, Th, Thead, Tr } from '@/components/ui';
import { get } from '@/lib/api';
import { cn } from '@/lib/cn';
import { toast } from '@/lib/toast';
import type { MetricsBlock, RsiMetrics } from '@/lib/task-types';
import { fmtDuration } from './parts';

type Key = 'successRate' | 'firstPassRate' | 'avgRepairs' | 'avgToolErrors' | 'avgInterventions' | 'repeatCorrections' | 'avgDurationMs';

const KPIS: { key: Key; label: string; better: 'up' | 'down'; fmt: (v: number) => string; hint: string }[] = [
  { key: 'successRate', label: '任务成功率', better: 'up', fmt: (v) => `${Math.round(v * 100)}%`, hint: '检查全部通过并交付' },
  { key: 'firstPassRate', label: '首次通过率', better: 'up', fmt: (v) => `${Math.round(v * 100)}%`, hint: '第一次检查就通过，无需返工' },
  { key: 'avgRepairs', label: '平均修复轮数', better: 'down', fmt: (v) => v.toFixed(2), hint: '检查不过后自我修复的次数' },
  { key: 'avgToolErrors', label: '平均出错调用', better: 'down', fmt: (v) => v.toFixed(1), hint: '命令失败、文件找不到等' },
  { key: 'avgInterventions', label: '平均用户介入', better: 'down', fmt: (v) => v.toFixed(2), hint: '补充、纠正、重试、叫停' },
  { key: 'repeatCorrections', label: '重复纠错', better: 'down', fmt: (v) => String(v), hint: '同一件事你说了不止一次' },
  { key: 'avgDurationMs', label: '平均完成时间', better: 'down', fmt: fmtDuration, hint: '从提出到交付' },
];

function Kpi({ k, earlier, later, overall }: { k: (typeof KPIS)[number]; earlier: MetricsBlock; later: MetricsBlock; overall: MetricsBlock }) {
  const a = earlier[k.key];
  const b = later[k.key];
  const comparable = earlier.tasks > 0 && later.tasks > 0;
  const delta = b - a;
  const good = comparable && delta !== 0 && (k.better === 'up' ? delta > 0 : delta < 0);
  const bad = comparable && delta !== 0 && !good;
  return (
    <Card className="px-4 py-3">
      <div className="text-[12px] text-text-muted">{k.label}</div>
      <div className="mt-0.5 text-[24px] font-semibold tracking-tight text-text-primary tabular-nums">{k.fmt(overall[k.key])}</div>
      {comparable ? (
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1 text-[12px]">
          <span className="text-text-muted tabular-nums">
            前 {earlier.tasks} 个 {k.fmt(a)} → 后 {later.tasks} 个 {k.fmt(b)}
          </span>
          {delta !== 0 && (
            <span className={cn('inline-flex items-center gap-0.5 font-medium whitespace-nowrap', good ? 'text-status-ok' : 'text-status-err')}>
              <Icon name={good ? 'check' : 'alert'} size={11} />
              {good ? '变好' : bad ? '变差' : ''}
            </span>
          )}
        </div>
      ) : (
        <div className="mt-0.5 text-[11.5px] text-text-muted">{k.hint}</div>
      )}
    </Card>
  );
}

/** 单系列柱状：每个任务一根，悬停看任务；失败任务柱下加 ✕ 标记（不只靠颜色） */
function BarStrip({ title, values, labels, fmt, ok }: { title: string; values: number[]; labels: string[]; fmt: (v: number) => string; ok: boolean[] }) {
  const max = Math.max(1, ...values);
  const h = 120;
  const w = Math.max(320, values.length * 26);
  const bw = Math.min(16, (w / values.length) * 0.6);
  return (
    <Card className="px-4 py-3">
      <div className="mb-2 text-[12.5px] font-medium text-text-primary">{title}</div>
      <div className="overflow-x-auto">
        <svg viewBox={`0 0 ${w} ${h + 34}`} width="100%" style={{ minWidth: Math.min(w, 640) }} role="img" aria-label={title}>
          <line x1={0} x2={w} y1={h} y2={h} stroke="var(--border-strong)" strokeWidth={1} />
          {values.map((v, i) => {
            const x = (w / values.length) * i + (w / values.length - bw) / 2;
            const bh = (v / max) * (h - 16);
            return (
              <g key={i}>
                <title>{`#${i + 1} ${labels[i]}：${fmt(v)}${ok[i] ? '' : '（失败）'}`}</title>
                <rect x={x - 4} y={0} width={bw + 8} height={h + 30} fill="transparent" />
                {v > 0 && <path d={`M${x},${h} v${-Math.max(0, bh - 4)} a4,4 0 0 1 4,-4 h${bw - 8} a4,4 0 0 1 4,4 v${Math.max(0, bh - 4)} z`} fill="var(--accent-primary)" opacity={ok[i] ? 1 : 0.45} />}
                {v > 0 && i === values.length - 1 && (
                  <text x={x + bw / 2} y={h - bh - 5} textAnchor="middle" fontSize={10.5} fill="var(--text-secondary)">
                    {fmt(v)}
                  </text>
                )}
                <text x={x + bw / 2} y={h + 14} textAnchor="middle" fontSize={10} fill="var(--text-muted)">
                  {i + 1}
                </text>
                {!ok[i] && (
                  <text x={x + bw / 2} y={h + 27} textAnchor="middle" fontSize={10} fill="var(--status-err)">
                    ✕
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </Card>
  );
}

export function ImproveView() {
  const [m, setM] = useState<RsiMetrics | null>(null);
  useEffect(() => {
    void get<RsiMetrics>('/api/rsi/metrics').then(setM).catch((e) => toast(String(e), 'err'));
  }, []);
  if (!m) return <div className="p-8"><Spinner /></div>;
  const s = m.series;
  return (
    <div className="mx-auto max-w-[1080px] px-4 pt-6 pb-16 sm:px-6">
      <TopbarSlot title="改进" />
      <PageHeader
        title="它在变好吗"
        description="执行 → 检查 → 复盘 → 沉淀 → 复用。下面的数字全部来自真实执行记录：按任务先后分成前一半和后一半对比，看沉淀下来的记忆和技能版本有没有让后面的任务更少返工、更少需要你纠正。"
      />
      {m.overall.tasks === 0 ? (
        <Card>
          <EmptyState iconName="trend" title="还没有完成的任务" description="完成几个任务后，这里会显示成功率、首次通过率、修复轮数、重复纠错和用户介入的变化。" />
        </Card>
      ) : (
        <>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {KPIS.map((k) => <Kpi key={k.key} k={k} earlier={m.earlier} later={m.later} overall={m.overall} />)}
            <Card className="px-4 py-3">
              <div className="text-[12px] text-text-muted">生效的长期记忆</div>
              <div className="mt-0.5 text-[24px] font-semibold text-text-primary tabular-nums">{m.memory.active}</div>
              <div className="mt-0.5 text-[11.5px] text-text-muted">待确认 {m.memory.pending} · 已取代 {m.memory.superseded}</div>
            </Card>
          </div>

          <div className="mt-5 grid gap-3 lg:grid-cols-2">
            <BarStrip title="每个任务的修复轮数（越低越好）" values={s.map((x) => x.repairs)} labels={s.map((x) => x.title)} fmt={(v) => `${v} 轮`} ok={s.map((x) => x.ok)} />
            <BarStrip title="每个任务的出错调用数（越低越好）" values={s.map((x) => x.toolErrors)} labels={s.map((x) => x.title)} fmt={(v) => `${v} 次`} ok={s.map((x) => x.ok)} />
          </div>

          <div className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
            <div>
              <div className="mb-2 text-[12px] font-semibold text-text-muted">逐个任务</div>
              <Card className="overflow-x-auto">
                <Table>
                  <Thead>
                    <tr>
                      <Th>#</Th>
                      <Th>任务</Th>
                      <Th>技能</Th>
                      <Th>结果</Th>
                      <Th className="text-right">修复</Th>
                      <Th className="text-right">出错</Th>
                      <Th className="text-right">介入</Th>
                      <Th className="text-right">记忆</Th>
                      <Th className="text-right">耗时</Th>
                    </tr>
                  </Thead>
                  <Tbody>
                    {s.map((x) => (
                      <Tr key={x.id}>
                        <Td className="text-text-muted tabular-nums">{x.i}</Td>
                        <Td className="max-w-[220px] truncate"><Link to={`/t/${x.id}`}>{x.title}</Link></Td>
                        <Td className="whitespace-nowrap text-text-secondary">{x.skill ? `${x.skill} v${x.version}` : '—'}</Td>
                        <Td>{x.ok ? <Badge tone="ok">{x.firstPass ? '一次通过' : '修复后通过'}</Badge> : <Badge tone="err">失败</Badge>}</Td>
                        <Td className="text-right tabular-nums">{x.repairs}</Td>
                        <Td className="text-right tabular-nums">{x.toolErrors}</Td>
                        <Td className="text-right tabular-nums">{x.interventions}</Td>
                        <Td className="text-right tabular-nums">{x.memories}</Td>
                        <Td className="text-right tabular-nums">{fmtDuration(x.durationMs)}</Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              </Card>
            </div>
            <div>
              <div className="mb-2 text-[12px] font-semibold text-text-muted">沉淀记录（可追溯、可回退）</div>
              {m.learned.length === 0 ? (
                <div className="rounded-md border border-dashed border-border-subtle px-3 py-4 text-[12.5px] text-text-muted">还没有沉淀。</div>
              ) : (
                <div className="grid gap-2">
                  {m.learned.map((l) => (
                    <Card key={l.taskId} className="px-3.5 py-2.5 text-[12.5px]">
                      <Link to={`/t/${l.taskId}`} className="text-[12px] text-text-muted">{l.title}</Link>
                      <div className="mt-0.5 text-text-secondary">{l.summary}</div>
                      {l.facts.map((f) => (
                        <Link key={f.id} to={`/memory?id=${f.id}`} className="mt-1 flex items-start gap-1.5 text-text-primary no-underline">
                          <Badge tone={f.status === 'active' ? 'ok' : 'warn'}>{f.status === 'active' ? '生效' : '待确认'}</Badge>
                          <span>{f.content}</span>
                        </Link>
                      ))}
                      {l.skill && (
                        <Link to={`/skills/${l.skill.name}`} className="mt-1 flex items-start gap-1.5 no-underline">
                          <Badge tone={l.skill.decision === 'promoted' ? 'ok' : l.skill.decision === 'rolled-back' ? 'err' : 'warn'}>
                            {l.skill.name}
                            {l.skill.version ? ` v${l.skill.version}` : ''}
                          </Badge>
                          <span className="text-text-secondary">{l.skill.reason}</span>
                        </Link>
                      )}
                    </Card>
                  ))}
                </div>
              )}
              <div className="mt-4 mb-2 text-[12px] font-semibold text-text-muted">技能版本</div>
              <Card className="overflow-hidden">
                {m.skills.map((k) => (
                  <Link key={k.name} to={`/skills/${k.name}`} className="flex items-center gap-2 border-b border-border-subtle px-3.5 py-2 text-[12.5px] no-underline last:border-0 hover:bg-bg-hover">
                    <span className="flex-1 text-text-primary">{k.title}</span>
                    <span className="text-text-muted">{k.versions} 个版本</span>
                    <Badge tone="neutral">v{k.active}</Badge>
                    {k.trial && <Badge tone="warn">试用</Badge>}
                  </Link>
                ))}
              </Card>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
