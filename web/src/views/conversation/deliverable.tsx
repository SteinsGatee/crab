import { useEffect, useState } from 'react';
import { Markdown } from '@/components/markdown';
import { Badge, Icon, Skeleton } from '@/components/ui';
import { fetchBlob, get } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useMember } from '@/store/use-app-store';
import type { Deliverable, WorkDetail } from '@/types';

const TEXT_EXT = /\.(md|markdown|txt|py|js|ts|tsx|jsx|json|ya?ml|toml|sh|go|java|kt|rs|sql|csv|html|css|xml|ini|conf|log)$/i;
const MAX_PREVIEW = 200_000;

interface Loaded {
  d: Deliverable;
  docs: { id: string; title: string; content: string }[];
  files: { path: string; content: string | null }[];
}

/** 交付物：验收时直接看到的东西——文档、文件内容、产出者的说明，以及审查结论 */
export function DeliverableView({ workId, compact = false, onRefClick }: { workId: string; compact?: boolean; onRefClick?: (id: number) => void }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(!compact);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const w = await get<WorkDetail>(`/api/work/${workId}`);
        const d = w.deliverable;
        const docs = await Promise.all(d.docs.slice(0, 3).map(async (x) => ({ ...x, content: await get<{ content: string }>(`/api/docs/${x.id}`).then((r) => r.content, () => '（文档不存在或已删除）') })));
        const files = await Promise.all(
          d.files.slice(0, 4).map(async (f) => {
            if (!d.workspaceSession || !TEXT_EXT.test(f.path)) return { path: f.path, content: null };
            try {
              const blob = await fetchBlob(`/api/sessions/${d.workspaceSession}/file?path=${encodeURIComponent(f.path)}`);
              return { path: f.path, content: blob.size > MAX_PREVIEW ? null : await blob.text() };
            } catch {
              return { path: f.path, content: null };
            }
          }),
        );
        if (alive) setData({ d, docs, files });
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [workId]);

  const producer = useMember(data?.d.producer);
  const reviewer = useMember(data?.d.verdict?.by);
  if (error) return <div className="text-[12.5px] text-status-err">交付物加载失败：{error}</div>;
  if (!data) return <Skeleton className="h-24 w-full" />;
  const { d, docs, files } = data;
  // 有文档时文档就是交付物，产出者的说明常常重复文档内容，只作为补充
  const showText = d.text.trim() && (docs.length === 0 || !compact);
  const fileBody = (f: Loaded['files'][number]) => {
    if (f.content === null) return null;
    if (/\.(md|markdown)$/i.test(f.path)) return <Markdown content={f.content} {...(onRefClick ? { onRefClick } : {})} />;
    const ext = /\.(\w+)$/.exec(f.path)?.[1] ?? '';
    return <Markdown content={`\`\`\`${ext}\n${f.content.replace(/\n$/, '')}\n\`\`\``} />;
  };
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-text-muted">
        <span className="font-medium text-text-secondary">交付物</span>· {producer.avatar} {producer.title}
        {docs.map((x) => (
          <Badge key={x.id} tone="accent">
            <Icon name="report" size={11} /> {x.title}
          </Badge>
        ))}
        {files.map((f) => (
          <Badge key={f.path} className="font-mono">
            <Icon name="file" size={11} /> {f.path.replace(/^\/workspace\//, '')}
          </Badge>
        ))}
      </div>
      <div className={cn('relative overflow-hidden', !expanded && 'max-h-[240px]')}>
        <div className="flex flex-col gap-3 text-[13.5px] leading-relaxed text-text-primary">
          {showText && <Markdown content={d.text} {...(onRefClick ? { onRefClick } : {})} />}
          {docs.map((x) => (
            <div key={x.id} className="rounded-md border border-border-subtle bg-bg-canvas px-3.5 py-3">
              <Markdown content={x.content} {...(onRefClick ? { onRefClick } : {})} />
            </div>
          ))}
          {files
            .filter((f) => f.content !== null)
            .map((f) => (
              <div key={f.path}>
                <div className="mb-1 font-mono text-[11.5px] text-text-muted">{f.path}</div>
                {fileBody(f)}
              </div>
            ))}
          {!showText && docs.length === 0 && files.every((f) => f.content === null) && <div className="text-text-muted">没有可预览的内容，请在工作详情里查看执行过程。</div>}
        </div>
        {!expanded && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-bg-card to-transparent" />}
      </div>
      {compact && (
        <button type="button" onClick={() => setExpanded((v) => !v)} className="self-start text-[12px] text-accent-text hover:underline">
          {expanded ? '收起' : '展开全部'}
        </button>
      )}
      {d.verdict && (
        <div className="flex items-start gap-2 rounded-md border border-status-ok-border bg-status-ok-soft px-3 py-2 text-[12.5px]">
          <span className="shrink-0">{reviewer.avatar}</span>
          <div className="min-w-0 flex-1 text-text-primary">
            <span className="font-medium">{reviewer.title}的审查结论：</span>
            {d.verdict.summary}
          </div>
        </div>
      )}
    </div>
  );
}
