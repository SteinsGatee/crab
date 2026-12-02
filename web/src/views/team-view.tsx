import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, Icon, Skeleton, Spinner, StatusDot, Textarea, toast } from '@/components/ui';
import { post } from '@/lib/api';
import { relTime } from '@/lib/format';
import { STAGE_LABEL, stageTone, useAppStore } from '@/store/use-app-store';
import type { Member, WorkView } from '@/types';

/** 团队：Crab 手下的成员。参考 multica——成员像同事一样被派活、汇报、交接。 */
export function TeamView() {
  const members = useAppStore((s) => s.members);
  const refreshMembers = useAppStore((s) => s.refreshMembers);
  const workIndex = useAppStore((s) => s.workIndex);
  const [assignTo, setAssignTo] = useState<Member | null>(null);
  useEffect(() => {
    void refreshMembers();
  }, [refreshMembers, workIndex]);
  if (!members.length) return <Skeleton className="mx-auto mt-8 h-60 w-full max-w-[960px]" />;
  return (
    <div className="mx-auto w-full max-w-[960px] px-6 py-7">
      <h2 className="type-card-title text-[18px] text-text-primary">团队</h2>
      <p className="mt-1 text-[13px] text-text-secondary">
        Crab 是队长：它听到所有请求，决定交给谁。成员之间可以交接（比如工程师做完交给审查员），来回超过 3 轮会停下来问你。在 <code className="font-mono text-[12px]">~/.crab/agents/</code> 放一个 Markdown 文件就能加一位成员。
      </p>
      <div className="mt-6 grid grid-cols-1 gap-3 md:grid-cols-2">
        {members.map((m) => (
          <MemberCard key={m.name} m={m} live={workIndex} onAssign={() => setAssignTo(m)} />
        ))}
      </div>
      <AssignDialog member={assignTo} onClose={() => setAssignTo(null)} />
    </div>
  );
}

function MemberCard({ m, live, onAssign }: { m: Member; live: Record<string, WorkView>; onAssign: () => void }) {
  const navigate = useNavigate();
  const recent = m.recent.map((w) => live[w.id] ?? w);
  const busy = m.working > 0;
  return (
    <div className="flex flex-col rounded-lg border border-border-subtle bg-bg-card p-4">
      <div className="flex items-start gap-3">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-bg-sidebar text-[22px]">{m.avatar}</div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-semibold text-text-primary">{m.title}</span>
            <span className="font-mono text-[11.5px] text-text-muted">{m.name}</span>
            {m.scope !== 'builtin' && <Badge tone="accent">自定义</Badge>}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-text-muted">
            {busy ? <Spinner /> : <StatusDot tone={m.queued ? 'ok' : 'muted'} />}
            {busy ? `正在做 ${m.working} 项` : m.queued ? `${m.queued} 项排队中` : '空闲'}
            {m.needsYou > 0 && <span className="text-status-warn">· {m.needsYou} 项等你</span>}
            {m.done > 0 && <span>· 已完成 {m.done}</span>}
          </div>
        </div>
        <Button size="sm" onClick={onAssign}>
          <Icon name="plus" size={13} /> 派活
        </Button>
      </div>
      <p className="mt-3 text-[12.5px] leading-relaxed text-text-secondary">{m.description}</p>
      {m.tools && (
        <div className="mt-2 flex flex-wrap gap-1">
          {m.tools.slice(0, 8).map((t) => (
            <span key={t} className="rounded-xs bg-bg-sidebar px-1.5 py-0.5 font-mono text-[10.5px] text-text-muted">
              {t}
            </span>
          ))}
          {m.tools.length > 8 && <span className="text-[10.5px] text-text-muted">+{m.tools.length - 8}</span>}
        </div>
      )}
      {recent.length > 0 && (
        <div className="mt-3 border-t border-border-subtle pt-2">
          {recent.slice(0, 3).map((w) => (
            <button key={w.id} type="button" onClick={() => navigate(`/work/${w.id}`)} className="flex w-full items-center gap-2 rounded-xs px-1 py-1.5 text-left text-[12.5px] hover:bg-bg-hover">
              {w.stage === 'working' ? <Spinner /> : <StatusDot tone={stageTone(w.stage)} />}
              <span className="min-w-0 flex-1 truncate text-text-primary">{w.title}</span>
              <span className="shrink-0 text-[11px] text-text-muted">
                {STAGE_LABEL[w.stage]} · {relTime(w.updatedAt)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function AssignDialog({ member, onClose }: { member: Member | null; onClose: () => void }) {
  const navigate = useNavigate();
  const [brief, setBrief] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!member || !brief.trim()) return;
    setBusy(true);
    try {
      const w = await post<WorkView>('/api/work', { brief: brief.trim(), assignee: member.name });
      setBrief('');
      onClose();
      toast(`已交给${member.title}`);
      navigate(`/work/${w.id}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={Boolean(member)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {member?.avatar} 交给{member?.title}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Textarea
            rows={5}
            autoFocus
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            placeholder="写清目标、约束和交付物。例如：把 /workspace/data.csv 按月汇总，输出一张 markdown 表格，并说明你怎么验证的。"
            className="w-full"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit();
            }}
          />
          <div className="text-[12px] text-text-muted">直接派活不经过 Crab；完成后会出现在“等你”里请你验收。⌘Enter 提交</div>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={busy || !brief.trim()} onClick={() => void submit()}>
            派活
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
