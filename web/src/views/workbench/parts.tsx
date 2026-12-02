import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Markdown } from '@/components/markdown';
import { Badge, Button, Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle, Icon, Spinner, Tooltip } from '@/components/ui';
import { fetchBlob, getAuthToken } from '@/lib/api';
import { cn } from '@/lib/cn';
import { downloadBlob, fmtSize } from '@/lib/format';
import { toast } from '@/lib/toast';
import { SCOPE_LABEL, STATUS_LABEL, type ArtifactInfo, type StepStatus, type TaskStatus, type UsedMemory } from '@/lib/task-types';

export function TaskStatusBadge({ status, className }: { status: TaskStatus; className?: string }) {
  const tone = status === 'done' ? 'ok' : status === 'failed' ? 'err' : status === 'stopped' ? 'neutral' : 'info';
  return (
    <Badge tone={tone} className={className}>
      {(status === 'running' || status === 'queued') && <Spinner className="h-2.5 w-2.5" />}
      {STATUS_LABEL[status]}
    </Badge>
  );
}

export function StepIcon({ status, size = 16 }: { status: StepStatus; size?: number }) {
  if (status === 'running') return <Icon name="loader" size={size} className="animate-spin text-status-info" />;
  if (status === 'done') return <Icon name="circle-check" size={size} className="text-status-ok" />;
  if (status === 'failed') return <Icon name="circle-x" size={size} className="text-status-err" />;
  if (status === 'skipped') return <Icon name="circle-dashed" size={size} className="text-text-disabled" />;
  return <Icon name="circle" size={size} className="text-text-disabled" />;
}

/** 区块标题：左侧细竖条 + 标题 + 右侧附加信息 */
export function SectionTitle({ icon, children, extra, className }: { icon: string; children: ReactNode; extra?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-2.5 flex items-center gap-2', className)}>
      <span className="grid h-6 w-6 place-items-center rounded-sm bg-accent-soft text-accent-text">
        <Icon name={icon} size={14} />
      </span>
      <h3 className="m-0 text-[13.5px] font-semibold text-text-primary">{children}</h3>
      {extra && <div className="ml-auto flex items-center gap-1.5 text-[12px] text-text-muted">{extra}</div>}
    </div>
  );
}

/** 文本里的 [M#12] 渲染成可点的记忆引用 */
export function withMemoryRefs(text: string, memories: readonly UsedMemory[]): ReactNode[] {
  const parts = text.split(/(\[M#\d+\])/g);
  return parts.map((p, i) => {
    const m = /^\[M#(\d+)\]$/.exec(p);
    if (!m) return <span key={i}>{p}</span>;
    const id = Number(m[1]);
    const mem = memories.find((x) => x.id === id);
    return (
      <Tooltip key={i} content={mem ? `${mem.subject}：${mem.content}` : `记忆 #${id}`}>
        <Link to={`/memory?id=${id}`} className="mx-0.5 inline-flex items-center rounded-xs border border-accent-border bg-accent-soft px-1 font-mono text-[11px] text-accent-text no-underline hover:brightness-95">
          M#{id}
        </Link>
      </Tooltip>
    );
  });
}

export function MemoryCard({ m }: { m: UsedMemory }) {
  return (
    <div className="rounded-md border border-border-subtle bg-bg-card px-3 py-2.5">
      <div className="mb-1 flex flex-wrap items-center gap-1.5">
        <Link to={`/memory?id=${m.id}`} className="font-mono text-[11px] text-accent-text no-underline hover:underline">
          M#{m.id}
        </Link>
        <Badge tone="neutral">{SCOPE_LABEL(m.scope)}</Badge>
        <span className="text-[12.5px] font-medium text-text-primary">{m.subject}</span>
      </div>
      <div className="text-[12.5px] leading-relaxed text-text-secondary">{m.content}</div>
      {m.why && <div className="mt-1.5 border-t border-dashed border-border-subtle pt-1.5 text-[11.5px] leading-relaxed text-text-muted">为什么用它：{m.why}</div>}
    </div>
  );
}

const ART_ICON = (mime: string) => (mime === 'text/html' ? 'browser' : mime === 'text/csv' ? 'chart' : mime === 'text/markdown' ? 'doc' : mime.startsWith('image/') ? 'eye' : /python|javascript|typescript/.test(mime) ? 'code' : 'file');

export function fileUrl(taskId: string, path: string, download = false): string {
  return `/api/tasks/${encodeURIComponent(taskId)}/${download ? 'download' : 'file'}?path=${encodeURIComponent(`artifacts/${path}`)}&token=${encodeURIComponent(getAuthToken())}`;
}

export function ArtifactRow({ taskId, a, onPreview, partial }: { taskId: string; a: ArtifactInfo; onPreview: () => void; partial?: boolean }) {
  const download = async () => {
    try {
      downloadBlob(a.path.split('/').pop() ?? a.path, await fetchBlob(fileUrl(taskId, a.path, true)));
    } catch (e) {
      toast(`下载失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    }
  };
  return (
    <div className="group flex items-center gap-2.5 rounded-md border border-border-subtle bg-bg-card px-2.5 py-2 transition-colors hover:border-border-strong">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-sm bg-bg-hover text-text-secondary">
        <Icon name={ART_ICON(a.mime)} size={16} />
      </span>
      <button type="button" onClick={onPreview} className="min-w-0 flex-1 cursor-pointer text-left">
        <div className="truncate text-[13px] font-medium text-text-primary" title={a.path}>
          {a.path}
        </div>
        <div className="text-[11.5px] text-text-muted">
          {fmtSize(a.size)} · sha256 {a.sha256.slice(0, 8)}
          {partial && <span className="ml-1 text-status-warn">· 失败前已生成</span>}
        </div>
      </button>
      <Tooltip content="预览">
        <Button variant="ghost" size="icon-sm" onClick={onPreview} aria-label="预览">
          <Icon name="eye" size={14} />
        </Button>
      </Tooltip>
      <Tooltip content="下载">
        <Button variant="ghost" size="icon-sm" onClick={() => void download()} aria-label="下载">
          <Icon name="download" size={14} />
        </Button>
      </Tooltip>
    </div>
  );
}

function CsvTable({ text }: { text: string }) {
  const rows = useMemo(() => {
    const out: string[][] = [];
    for (const line of text.split(/\r?\n/).slice(0, 300)) {
      if (!line.trim()) continue;
      const cells: string[] = [];
      let cur = '';
      let q = false;
      for (let i = 0; i < line.length; i += 1) {
        const c = line[i];
        if (c === '"') {
          if (q && line[i + 1] === '"') {
            cur += '"';
            i += 1;
          } else q = !q;
        } else if (c === ',' && !q) {
          cells.push(cur);
          cur = '';
        } else cur += c;
      }
      cells.push(cur);
      out.push(cells);
    }
    return out;
  }, [text]);
  const [head, ...body] = rows;
  return (
    <div className="max-h-[62vh] overflow-auto rounded-md border border-border-subtle">
      <table className="w-full border-collapse text-[12.5px]">
        <thead className="sticky top-0 bg-bg-sidebar">
          <tr>{head?.map((h, i) => <th key={i} className="border-b border-border-subtle px-2.5 py-1.5 text-left font-medium whitespace-nowrap text-text-secondary">{h}</th>)}</tr>
        </thead>
        <tbody>
          {body.map((r, i) => (
            <tr key={i} className="border-b border-border-subtle last:border-0">
              {r.map((c, j) => <td key={j} className="px-2.5 py-1.5 whitespace-nowrap tabular-nums">{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 产物预览：HTML / SVG 用隔离 iframe（服务端加了 CSP + sandbox），表格渲染成表，Markdown 渲染，其余按文本 */
export function ArtifactPreview({ taskId, artifact, onClose }: { taskId: string; artifact: ArtifactInfo | null; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const kind = artifact ? (artifact.mime === 'text/html' || artifact.mime === 'image/svg+xml' ? 'frame' : artifact.mime.startsWith('image/') ? 'image' : artifact.mime === 'text/csv' ? 'csv' : artifact.mime === 'text/markdown' ? 'md' : /^text\/|json|xml|javascript|python|typescript/.test(artifact.mime) ? 'text' : 'binary') : 'binary';
  useEffect(() => {
    setText(null);
    if (!artifact || kind === 'frame' || kind === 'image' || kind === 'binary') return;
    let alive = true;
    void fetchBlob(fileUrl(taskId, artifact.path))
      .then((b) => b.text())
      .then((t) => alive && setText(t))
      .catch((e) => alive && setText(`读取失败：${e instanceof Error ? e.message : String(e)}`));
    return () => {
      alive = false;
    };
  }, [artifact, kind, taskId]);
  return (
    <Dialog open={Boolean(artifact)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="top-[4vh] w-[min(1100px,calc(100vw-32px))]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-10">
            <span className="truncate">{artifact?.path}</span>
            {artifact && <Badge tone="neutral">{fmtSize(artifact.size)}</Badge>}
            {artifact && (
              <a href={fileUrl(taskId, artifact.path)} target="_blank" rel="noreferrer" className="ml-auto text-[12px] font-normal text-accent-text no-underline hover:underline">
                新窗口打开 <Icon name="external" size={12} className="inline" />
              </a>
            )}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="max-h-[80vh] overflow-auto p-3">
          {artifact && kind === 'frame' && <iframe title={artifact.path} src={fileUrl(taskId, artifact.path)} sandbox="allow-scripts" className="h-[74vh] w-full rounded-md border border-border-subtle bg-white" />}
          {artifact && kind === 'image' && <img alt={artifact.path} src={fileUrl(taskId, artifact.path)} className="mx-auto max-h-[74vh]" />}
          {kind === 'csv' && (text === null ? <Spinner /> : <CsvTable text={text} />)}
          {kind === 'md' && (text === null ? <Spinner /> : <div className="px-2"><Markdown content={text} /></div>)}
          {kind === 'text' && (text === null ? <Spinner /> : <pre className="m-0 max-h-[72vh] overflow-auto rounded-md bg-bg-code p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">{text}</pre>)}
          {kind === 'binary' && <div className="p-6 text-center text-[13px] text-text-muted">这个文件不能在浏览器里预览，请下载后打开。</div>}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

export function Metric({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: string; tone?: 'ok' | 'warn' | 'err' }) {
  return (
    <div className="rounded-md bg-bg-sidebar px-2.5 py-2">
      <div className="text-[11px] text-text-muted">{label}</div>
      <div className={cn('text-[15px] font-semibold tabular-nums text-text-primary', tone === 'ok' && 'text-status-ok', tone === 'warn' && 'text-status-warn', tone === 'err' && 'text-status-err')}>{value}</div>
      {hint && <div className="text-[10.5px] text-text-muted">{hint}</div>}
    </div>
  );
}

export function fmtDuration(ms: number): string {
  if (!ms) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}
