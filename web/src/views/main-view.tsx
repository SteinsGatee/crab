import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Icon, Skeleton, StatusDot, toast } from '@/components/ui';
import { useEvidencePreview } from '@/hooks/use-evidence-preview';
import { get, post } from '@/lib/api';
import { cn } from '@/lib/cn';
import { onNotice, useAppStore } from '@/store/use-app-store';
import type { Notice } from '@/types';
import { AttentionCard, Composer, NoticeRow, SuggestionCard, Transcript, type ExtraNode } from '@/views/conversation/parts';
import { useSessionTranscript } from '@/views/conversation/use-session-transcript';
import { useStickToBottom } from '@/views/conversation/use-stick-to-bottom';

/** 派出工作在对话里以工作卡片呈现，工具调用本身不再显示 */
const HIDDEN_TOOLS: ReadonlySet<string> = new Set(['work_start']);

const STARTERS = [
  { icon: 'report', title: '起草本周周报', text: '用周报技能起草本周的周报，写完交给我验收。' },
  { icon: 'memory', title: '这周我都做了什么？', text: '这周我主要做了哪些事？按项目简单列一下，附上证据。' },
  { icon: 'terminal', title: '交给它一件活', text: '帮我在工作目录里写一个脚本，统计 git 仓库最近一周每天的提交数，并运行验证。' },
  { icon: 'clock', title: '设一条规则', text: '每个工作日下午 6 点，帮我把当天的工作整理成三句话的日报，等我看。' },
] as const;

function greeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

/** 对话：你只面对一个 Crab。需要你的事固定在顶部，后台工作以卡片出现在对话里。 */
export function MainView() {
  const navigate = useNavigate();
  const main = useAppStore((s) => s.main);
  const refreshMain = useAppStore((s) => s.refreshMain);
  const refreshWorks = useAppStore((s) => s.refreshWorks);
  const models = useAppStore((s) => s.models);
  const { openEvidence, evidenceDialog } = useEvidencePreview();
  const [notices, setNotices] = useState<Notice[] | null>(null);
  const [attentionOpen, setAttentionOpen] = useState(true);
  const sessionId = main?.sessionId ?? null;
  const running = Boolean(main?.running);
  const { items, loading, appendUser } = useSessionTranscript(sessionId, running);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { pin } = useStickToBottom(scrollRef);

  useEffect(() => {
    void refreshMain();
    void get<Notice[]>('/api/main/notices?limit=300').then(setNotices, () => setNotices([]));
    return onNotice((n) => setNotices((cur) => [...(cur ?? []), n]));
  }, [refreshMain]);

  // 工作的状态变化已经实时显示在它的卡片上，不再单独占一行（健康的状态不占空间）
  const extras: ExtraNode[] = useMemo(() => (notices ?? []).filter((n) => n.kind !== 'work_report' && n.kind !== 'work_ended').map((n) => ({ id: n.id, ts: n.ts, node: <NoticeRow notice={n} /> })), [notices]);

  const send = useCallback(
    async (text: string) => {
      appendUser(text);
      requestAnimationFrame(pin);
      try {
        await post('/api/main/messages', { text });
        await refreshMain();
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), 'err');
      }
    },
    [appendUser, refreshMain, pin],
  );

  const stop = async () => {
    await post('/api/main/stop', {});
    void refreshMain();
  };

  const attention = main?.attention ?? { works: [], suggestions: [] };
  const attentionCount = attention.works.length + attention.suggestions.length;
  const empty = !loading && notices !== null && items.length === 0 && (notices?.length ?? 0) === 0;
  const noModel = models.length > 0 && !models.some((m) => m.ready);
  const afterAction = () => {
    void refreshMain();
    void refreshWorks();
  };

  return (
    <div ref={scrollRef} className="mx-auto flex min-h-full w-full max-w-[780px] flex-col px-5">
      {attentionCount > 0 && (
        <div className="sticky top-0 z-10 -mx-5 bg-bg-canvas/92 px-5 pt-3 pb-2 backdrop-blur-md">
          <button type="button" onClick={() => setAttentionOpen((v) => !v)} className="flex w-full items-center gap-2 text-left">
            <StatusDot tone="warn" />
            <span className="text-[13px] font-semibold text-text-primary">{attentionCount} 件事需要你</span>
            <span className="text-[12px] text-text-muted">{attentionOpen ? '收起' : '展开'}</span>
            <Icon name={attentionOpen ? 'chevron-down' : 'chevron-right'} size={13} className="text-text-muted" />
          </button>
          {attentionOpen && (
            <div className="mt-2.5 flex max-h-[46vh] flex-col gap-2.5 overflow-y-auto pb-1">
              {attention.works.map((w) => (
                <AttentionCard key={w.id} work={w} onDone={afterAction} />
              ))}
              {attention.suggestions.map((s) => (
                <SuggestionCard key={s.id} s={s} onDone={afterAction} />
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex-1 pt-6 pb-6">
        {loading && !items.length ? (
          <div className="flex flex-col gap-4">
            <Skeleton className="ml-auto h-10 w-2/5" />
            <Skeleton className="h-24 w-4/5" />
          </div>
        ) : empty ? (
          <div className="mx-auto mt-[10vh] max-w-[560px] text-center animate-fade-in">
            <div className="text-[40px] leading-none">🦀</div>
            <h2 className="type-display-greeting mt-4 text-text-primary">{greeting()}，我是 Crab</h2>
            <p className="mx-auto mt-2 max-w-[460px] text-[13.5px] leading-relaxed text-text-secondary">
              把事情交给我：简单的我直接回答，耗时的我在后台并行去做，只在需要你决定或验收时才找你。飞书里的同事也能找到我。
            </p>
            {noModel && (
              <Button className="mt-4" variant="soft" onClick={() => navigate('/settings')}>
                <Icon name="settings" size={14} /> 先配置一个模型
              </Button>
            )}
            <div className="mt-7 grid grid-cols-1 gap-2.5 text-left sm:grid-cols-2">
              {STARTERS.map((s) => (
                <button key={s.title} type="button" onClick={() => void send(s.text)} className="group flex gap-3 rounded-lg border border-border-subtle bg-bg-card px-3.5 py-3 transition-colors hover:border-border-strong hover:bg-bg-hover">
                  <Icon name={s.icon} size={16} className="mt-0.5 shrink-0 text-accent-primary" />
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium text-text-primary">{s.title}</div>
                    <div className="mt-0.5 line-clamp-2 text-[12px] text-text-muted">{s.text}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <Transcript items={items} extras={extras} hideTools={HIDDEN_TOOLS} onRefClick={(id) => void openEvidence(id)} />
        )}
      </div>

      <div className={cn('sticky bottom-0 -mx-5 bg-gradient-to-t from-bg-canvas from-70% to-transparent px-5 pt-4 pb-5')}>
        <Composer
          onSend={send}
          running={running}
          onStop={() => void stop()}
          autoFocus
          placeholder={running ? 'Crab 正在处理，你可以继续说…' : '和 Crab 说点什么，或交给它一件事…'}
          footer={
            main ? (
              <span className="inline-flex items-center gap-1.5">
                <StatusDot tone={running ? 'ok' : 'muted'} />
                {running ? '正在处理' : '空闲'}
                {main.activity.working > 0 && ` · ${main.activity.working} 项后台工作进行中`}
              </span>
            ) : undefined
          }
        />
      </div>
      {evidenceDialog}
    </div>
  );
}
