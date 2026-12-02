import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, Button, Card, Icon, Spinner, Textarea } from '@/components/ui';
import { get, post } from '@/lib/api';
import { cn } from '@/lib/cn';
import { fmtSize, relTime } from '@/lib/format';
import { toast } from '@/lib/toast';
import { PHASE_LABEL, type RsiMetrics, type Task, type TaskSummary } from '@/lib/task-types';
import { useTaskStore } from '@/store/use-task-store';
import { fmtDuration, TaskStatusBadge } from './parts';

const EXAMPLES = [
  { icon: 'chart', text: '把附件里的销售明细做成季度复盘报告，给区域负责人开会用' },
  { icon: 'book', text: '把这份讲义整理成学习笔记，出 10 道自测题，附答案和复习计划' },
  { icon: 'doc', text: '根据下面的要点写一份会议纪要，待办要写清负责人和截止时间：' },
  { icon: 'memory', text: '记住：我的周报读者是直属上级，先写结果和风险，再写过程' },
];

const MAX_FILE = 6 * 1024 * 1024;

function readAsBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });
}

function TaskRow({ t }: { t: TaskSummary }) {
  const running = t.status === 'running' || t.status === 'queued';
  return (
    <Link to={`/t/${t.id}`} className="group flex items-center gap-3 border-b border-border-subtle px-4 py-3 no-underline transition-colors last:border-0 hover:bg-bg-hover">
      <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-md', t.kind === 'memory' ? 'bg-accent-soft text-accent-text' : 'bg-bg-sidebar text-text-secondary')}>
        <Icon name={t.kind === 'memory' ? 'memory' : t.skill === 'data-report' ? 'chart' : t.skill === 'study-notes' ? 'book' : t.skill === 'doc-writer' ? 'doc' : 'bolt'} size={15} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px] font-medium text-text-primary">{t.title}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-text-muted">
          <span>{relTime(t.createdAt)}</span>
          {t.skill && <span>· {t.skill} v{t.skillVersion}</span>}
          {t.steps && <span>· {t.steps.done}/{t.steps.total} 步</span>}
          {t.artifacts > 0 && <span>· {t.artifacts} 个产物</span>}
          {t.memories > 0 && <span>· 用了 {t.memories} 条记忆</span>}
          {t.status === 'done' && t.kind !== 'memory' && <span>· {fmtDuration(t.metrics.durationMs)}</span>}
          {t.metrics.repairRounds > 0 && <span className="text-status-warn">· 修复 {t.metrics.repairRounds} 轮</span>}
        </div>
      </div>
      {running ? (
        <span className="flex items-center gap-1.5 text-[12px] text-accent-text">
          <Spinner className="h-3 w-3" />
          {PHASE_LABEL[t.phase]}
        </span>
      ) : (
        <TaskStatusBadge status={t.status} />
      )}
    </Link>
  );
}

export function WorkbenchHome() {
  const navigate = useNavigate();
  const tasks = useTaskStore((s) => s.tasks);
  const loaded = useTaskStore((s) => s.loaded);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [metrics, setMetrics] = useState<RsiMetrics | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void get<RsiMetrics>('/api/rsi/metrics').then(setMetrics).catch(() => undefined);
  }, [tasks.length]);

  const addFiles = (list: FileList | File[]) => {
    const ok = [...list].filter((f) => {
      if (f.size > MAX_FILE) toast(`${f.name} 超过 6MB，先拆小一点`, 'warn');
      return f.size <= MAX_FILE;
    });
    setFiles((cur) => [...cur, ...ok.filter((f) => !cur.some((c) => c.name === f.name))].slice(0, 8));
  };

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const payload = await Promise.all(files.map(async (f) => ({ name: f.name, base64: await readAsBase64(f) })));
      const t = await post<Task>('/api/tasks', { input: text.trim(), files: payload });
      setText('');
      setFiles([]);
      navigate(`/t/${t.id}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const running = tasks.filter((t) => t.status === 'running' || t.status === 'queued');
  const attention = tasks.filter((t) => t.status === 'failed').slice(0, 3);
  const learned = metrics?.learned.slice(0, 4) ?? [];

  return (
    <div className="mx-auto max-w-[920px] px-4 pt-[7vh] pb-16 sm:px-6">
      <div className="mb-6 text-center">
        <h2 className="type-display-greeting m-0 text-text-primary">今天交给 Crab 什么事？</h2>
        <p className="mt-2 mb-0 text-[13.5px] text-text-secondary">它会找回你说过的约定、选合适的技能、在本机沙箱里做完并检查，把能直接用的文件交给你。</p>
      </div>

      <div
        className={cn('rounded-xl border bg-bg-elevated p-3 shadow-2 transition-colors', drag ? 'border-accent-primary bg-accent-soft/40' : 'border-border-strong')}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
        }}
      >
        <Textarea
          ref={inputRef}
          unstyled
          autoGrow
          maxAutoHeight={260}
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void submit();
            }
          }}
          placeholder="描述要完成的事，或告诉它以后要遵守的约定。可以把文件拖进来。"
          className="w-full resize-none bg-transparent px-2 py-1.5 text-[14.5px] leading-relaxed text-text-primary outline-none placeholder:text-text-muted"
        />
        {files.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-1.5 pb-2">
            {files.map((f) => (
              <span key={f.name} className="inline-flex items-center gap-1.5 rounded-sm border border-border-subtle bg-bg-sidebar py-1 pr-1 pl-2 text-[12px] text-text-secondary">
                <Icon name="paperclip" size={12} />
                {f.name}
                <span className="text-text-muted">{fmtSize(f.size)}</span>
                <button type="button" className="grid h-4 w-4 cursor-pointer place-items-center rounded-xs hover:bg-bg-active" onClick={() => setFiles((x) => x.filter((y) => y !== f))} aria-label={`移除 ${f.name}`}>
                  <Icon name="x" size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2 border-t border-border-subtle px-1 pt-2">
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => e.target.files && addFiles(e.target.files)} />
          <Button variant="ghost" size="sm" onClick={() => fileRef.current?.click()}>
            <Icon name="paperclip" size={13} />
            添加文件
          </Button>
          <span className="hidden text-[11.5px] text-text-muted sm:inline">简单的事直接做；复杂的事先列提纲再做，中途会自我修正</span>
          <Button variant="primary" className="ml-auto" disabled={!text.trim() || busy} onClick={() => void submit()}>
            {busy ? <Spinner className="h-3.5 w-3.5" /> : <Icon name="send" size={14} />}
            开始
            <span className="hidden text-[11px] opacity-75 sm:inline">⌘↵</span>
          </Button>
        </div>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {EXAMPLES.map((ex) => (
          <button
            key={ex.text}
            type="button"
            onClick={() => {
              setText(ex.text);
              inputRef.current?.focus();
            }}
            className="flex cursor-pointer items-start gap-2 rounded-md border border-border-subtle bg-bg-card px-3 py-2 text-left text-[12.5px] leading-relaxed text-text-secondary transition-colors hover:border-border-strong hover:text-text-primary"
          >
            <Icon name={ex.icon} size={14} className="mt-0.5 shrink-0 text-accent-text" />
            {ex.text}
          </button>
        ))}
      </div>

      {attention.length > 0 && (
        <div className="mt-8">
          <div className="mb-2 text-[12px] font-semibold tracking-wide text-status-err">需要你看一下</div>
          <Card className="overflow-hidden border-status-err-border">{attention.map((t) => <TaskRow key={t.id} t={t} />)}</Card>
        </div>
      )}

      <div className="mt-8 grid gap-6 min-[900px]:grid-cols-[minmax(0,1fr)_300px]">
        <div>
          <div className="mb-2 flex items-center gap-2 text-[12px] font-semibold tracking-wide text-text-muted">
            最近的任务
            {running.length > 0 && <Badge tone="info">{running.length} 个进行中</Badge>}
          </div>
          <Card className="overflow-hidden">
            {!loaded ? (
              <div className="p-4"><Spinner /></div>
            ) : tasks.length === 0 ? (
              <div className="px-4 py-10 text-center text-[13px] text-text-muted">还没有任务。试试上面的例子，或者先告诉它一条你的工作约定。</div>
            ) : (
              tasks.slice(0, 12).map((t) => <TaskRow key={t.id} t={t} />)
            )}
          </Card>
        </div>
        <div className="grid content-start gap-4">
          {metrics && metrics.overall.tasks > 0 && (
            <Link to="/improve" className="block no-underline">
              <Card className="px-4 py-3.5 transition-colors hover:border-border-strong">
                <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-text-muted">
                  <Icon name="trend" size={13} />
                  持续改进
                </div>
                <div className="grid grid-cols-2 gap-2 text-[12px] text-text-secondary">
                  <div>
                    <div className="text-[20px] font-semibold text-text-primary tabular-nums">{Math.round(metrics.overall.firstPassRate * 100)}%</div>
                    首次通过率
                  </div>
                  <div>
                    <div className="text-[20px] font-semibold text-text-primary tabular-nums">{metrics.memory.active}</div>
                    条生效记忆
                  </div>
                </div>
              </Card>
            </Link>
          )}
          <div>
            <div className="mb-2 text-[12px] font-semibold tracking-wide text-text-muted">它最近学到的</div>
            {learned.length === 0 ? (
              <div className="rounded-md border border-dashed border-border-subtle px-3 py-4 text-[12.5px] leading-relaxed text-text-muted">任务里出错、返工或被你纠正后，它会复盘并把验证过的经验沉淀下来，出现在这里。</div>
            ) : (
              <div className="grid gap-2">
                {learned.map((l) => (
                  <Link key={l.taskId} to={`/t/${l.taskId}`} className="block rounded-md border border-border-subtle bg-bg-card px-3 py-2.5 no-underline hover:border-border-strong">
                    <div className="truncate text-[12px] text-text-muted">{l.title}</div>
                    {l.facts.slice(0, 2).map((f) => (
                      <div key={f.id} className="mt-1 flex items-start gap-1.5 text-[12.5px] text-text-primary">
                        <Icon name="lightbulb" size={12} className="mt-1 shrink-0 text-status-warn" />
                        <span className="line-clamp-2">{f.content}</span>
                      </div>
                    ))}
                    {l.skill && <div className="mt-1 text-[12px] text-text-secondary">技能 {l.skill.name}{l.skill.version ? ` v${l.skill.version}` : ''}：{l.skill.decision === 'trial' ? '新版本试用中' : l.skill.decision === 'promoted' ? '已转正' : l.skill.decision === 'rolled-back' ? '已回退' : '未修改'}</div>}
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
