import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, Field, Icon, Input, Skeleton, StatusDot, Switch, Textarea, toast } from '@/components/ui';
import { get, post } from '@/lib/api';
import { relTime } from '@/lib/format';
import type { SourceView } from '@/types';

const ICON: Record<string, string> = { chat: 'chat', feishu: 'bot', schedule: 'clock', local: 'memory' };
const DESC: Record<string, string> = {
  chat: '你在对话页直接说的话。永远被视为直接请求。',
  feishu: '同事在飞书私聊或群里 @ 它。只有允许名单里的人、或开放群里的人能让它干活。',
  schedule: '带时间的规则到点触发，例如每周五起草周报。',
  local: 'git 提交、终端命令、AI 编程会话、浏览器与应用使用。只作为证据存档，不会触发工作；数据只在本机。',
};

function toneOf(s: SourceView['status']['state']): 'ok' | 'warn' | 'err' | 'muted' {
  return s === 'ok' ? 'ok' : s === 'error' ? 'err' : s === 'setup' ? 'warn' : 'muted';
}

/** 来源：它在听哪里、是否健康。健康的来源只占一行。 */
export function SourcesView() {
  const [list, setList] = useState<SourceView[] | null>(null);
  const load = useCallback(async () => setList(await get<SourceView[]>('/api/sources')), []);
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(t);
  }, [load]);
  if (!list) return <Skeleton className="mx-auto mt-8 h-60 w-full max-w-[860px]" />;
  const order = ['chat', 'feishu', 'schedule', 'local'];
  return (
    <div className="mx-auto w-full max-w-[860px] px-6 py-7">
      <h2 className="type-card-title text-[18px] text-text-primary">来源</h2>
      <p className="mt-1 text-[13px] text-text-secondary">Crab 在听的地方。外部来的请求先过允许名单（代码判定），再交给 Crab 判断怎么处理。</p>
      <div className="mt-6 flex flex-col gap-3">
        {[...list]
          .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
          .map((s) => (
            <SourceCard key={s.id} s={s}>
              {s.id === 'feishu' && s.feishu ? <FeishuConfig s={s} onSaved={load} /> : s.id === 'schedule' ? <ScheduleBody s={s} /> : s.id === 'local' && s.local ? <LocalBody s={s} onCollected={load} /> : null}
            </SourceCard>
          ))}
      </div>
    </div>
  );
}

function SourceCard({ s, children }: { s: SourceView; children?: ReactNode }) {
  const [open, setOpen] = useState(s.id === 'feishu' && s.status.state !== 'ok' && s.status.state !== 'off' ? true : false);
  return (
    <div className="rounded-lg border border-border-subtle bg-bg-card">
      <button type="button" onClick={() => children && setOpen((v) => !v)} className="flex w-full items-center gap-3 px-4 py-3.5 text-left">
        <Icon name={ICON[s.id] ?? 'plug'} size={17} className="shrink-0 text-accent-primary" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[14px] font-medium text-text-primary">{s.label}</span>
            <StatusDot tone={toneOf(s.status.state)} />
            <span className="truncate text-[12px] text-text-muted">{s.status.detail ?? { ok: '正常', off: '未开启', error: '出错', setup: '待配置' }[s.status.state]}</span>
          </div>
          <div className="mt-0.5 text-[12px] text-text-muted">{DESC[s.id]}</div>
        </div>
        {s.last24h ? <Badge>24 小时 {s.last24h} 条</Badge> : null}
        {children && <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} className="text-text-muted" />}
      </button>
      {open && children && <div className="border-t border-border-subtle px-4 py-4">{children}</div>}
    </div>
  );
}

function FeishuConfig({ s, onSaved }: { s: SourceView; onSaved: () => void }) {
  const f = s.feishu as NonNullable<SourceView['feishu']>;
  const [enabled, setEnabled] = useState(f.enabled);
  const [appId, setAppId] = useState(f.appId);
  const [secret, setSecret] = useState('');
  const [allowed, setAllowed] = useState(f.allowed.join('\n'));
  const [chats, setChats] = useState(f.openChats.join('\n'));
  const [busy, setBusy] = useState(false);
  const lines = (v: string) => v.split(/[\n,，\s]+/).map((x) => x.trim()).filter(Boolean);
  const save = async () => {
    setBusy(true);
    try {
      await post('/api/sources/feishu', { enabled, appId, ...(secret ? { appSecret: secret } : {}), allowed: lines(allowed), openChats: lines(chats) });
      setSecret('');
      toast(enabled ? '已保存，正在连接飞书' : '已保存');
      onSaved();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <label className="flex items-center gap-2.5 text-[13px] text-text-primary">
        <Switch checked={enabled} onCheckedChange={setEnabled} /> 开启飞书
        {f.botName && <Badge tone="ok">机器人：{f.botName}</Badge>}
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="App ID">
          <Input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="cli_xxx" className="font-mono" />
        </Field>
        <Field label="App Secret" hint={f.secretSet ? '已保存（只存本机 0600 文件，不回显）' : '保存到本机密钥文件'}>
          <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={f.secretSet ? '••••••（留空不修改）' : '粘贴 App Secret'} className="font-mono" />
        </Field>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="允许的人" hint="每行一个 open_id；* 表示所有人。名单里的人私聊或 @ 它都可以提需求">
          <Textarea rows={3} value={allowed} onChange={(e) => setAllowed(e.target.value)} placeholder="ou_xxx" className="font-mono text-[12px]" />
        </Field>
        <Field label="开放群" hint="每行一个 chat_id；这些群里任何人 @ 它都可以提需求">
          <Textarea rows={3} value={chats} onChange={(e) => setChats(e.target.value)} placeholder="oc_xxx" className="font-mono text-[12px]" />
        </Field>
      </div>
      <details className="text-[12px] text-text-secondary">
        <summary className="cursor-pointer text-text-primary">怎么创建飞书应用？</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5">
          <li>在飞书开放平台创建企业自建应用，开启“机器人”能力。</li>
          <li>事件与回调 → 订阅方式选“使用长连接接收事件”（不需要公网地址），添加事件 <code className="font-mono">im.message.receive_v1</code>。</li>
          <li>权限：<code className="font-mono">im:message</code>、<code className="font-mono">im:message:send_as_bot</code>；想显示提问人姓名再加 <code className="font-mono">contact:user.base:readonly</code>。</li>
          <li>发布版本后，把 App ID / App Secret 填到上面，把机器人拉进群。</li>
        </ol>
      </details>
      <div>
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          保存
        </Button>
      </div>
    </div>
  );
}

function ScheduleBody({ s }: { s: SourceView }) {
  const navigate = useNavigate();
  const rules = (s.rules ?? []).filter((r) => r.cron);
  return (
    <div className="flex flex-col gap-2">
      {rules.length === 0 && <div className="text-[13px] text-text-muted">还没有定时规则。</div>}
      {rules.map((r) => (
        <div key={r.id} className="flex items-center gap-3 rounded-md border border-border-subtle px-3 py-2.5">
          <StatusDot tone={r.enabled ? 'ok' : 'muted'} />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-text-primary">{r.name}</div>
            <div className="truncate text-[12px] text-text-muted">{r.instruction}</div>
          </div>
          <span className="shrink-0 font-mono text-[11.5px] text-text-muted">{r.cron}</span>
          <span className="w-28 shrink-0 text-right text-[11.5px] text-text-muted">{r.enabled && r.next ? `下次 ${new Date(r.next).toLocaleString('zh-CN', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}` : '已停用'}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              await post(`/api/rules/${r.id}/run`, {});
              toast('已触发，结果会出现在对话里');
            }}
          >
            立即运行
          </Button>
        </div>
      ))}
      <div>
        <Button size="sm" variant="ghost" onClick={() => navigate('/settings#rules')}>
          编辑规则 <Icon name="arrow" size={12} />
        </Button>
      </div>
    </div>
  );
}

const LOCAL_LABEL: Record<string, string> = { git: 'Git 提交', shell: '终端', 'claude-code': 'Claude Code', codex: 'Codex', crab: 'Crab', browser: '浏览器', apps: '应用使用', note: '笔记', doc: '文档', report: '报告' };

function LocalBody({ s, onCollected }: { s: SourceView; onCollected: () => void }) {
  const l = s.local as NonNullable<SourceView['local']>;
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ id: number; ts: number; source: string; project?: string; title: string }[] | null>(null);
  const collect = async () => {
    setBusy(true);
    try {
      const r = await post<{ added: number; errors: Record<string, string> }>('/api/sources/local/collect', {});
      toast(`采集完成：新增 ${r.added} 条${Object.keys(r.errors).length ? `，${Object.keys(r.errors).length} 个来源失败` : ''}`);
      onCollected();
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!q.trim()) {
      setHits(null);
      return;
    }
    const t = window.setTimeout(() => void get<typeof hits>(`/api/sources/local/triggers?q=${encodeURIComponent(q.trim())}`).then(setHits), 250);
    return () => window.clearTimeout(t);
  }, [q]);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-1.5">
        <Badge tone="accent">共 {l.stats.total} 条</Badge>
        {Object.entries(l.stats.bySource)
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => (
            <Badge key={k}>
              {LOCAL_LABEL[k] ?? k} {v}
            </Badge>
          ))}
      </div>
      <div className="flex items-center gap-2 text-[12px] text-text-muted">
        {l.lastCollect ? `上次采集 ${relTime(l.lastCollect.at)}，新增 ${l.lastCollect.added} 条` : '服务启动后会自动定时采集'}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void collect()}>
          <Icon name="retry" size={12} /> 立即采集
        </Button>
      </div>
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="看看它记得什么：搜索项目、命令、关键词…" />
      {hits && (
        <div className="max-h-72 overflow-y-auto rounded-md border border-border-subtle">
          {hits.length === 0 && <div className="px-3 py-3 text-[12.5px] text-text-muted">没有匹配的记录</div>}
          {hits.map((h) => (
            <div key={h.id} className="flex items-center gap-2 border-b border-border-subtle px-3 py-2 text-[12.5px] last:border-b-0">
              <span className="w-14 shrink-0 font-mono text-[11px] text-text-muted">#{h.id}</span>
              <Badge>{LOCAL_LABEL[h.source] ?? h.source}</Badge>
              <span className="min-w-0 flex-1 truncate text-text-primary">{h.title}</span>
              <span className="shrink-0 text-[11px] text-text-muted">{relTime(h.ts)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
