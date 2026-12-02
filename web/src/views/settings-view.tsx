import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Badge, Button, Field, Icon, Input, Select, Skeleton, StatusDot, Switch, Textarea, toast } from '@/components/ui';
import { get, post } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/use-app-store';
import type { ThemeMode, WorkRule, WorkSettings } from '@/types';

const KEYS = [
  { name: 'ANTHROPIC_API_KEY', label: 'Anthropic（Claude）' },
  { name: 'OPENAI_API_KEY', label: 'OpenAI（GPT）' },
  { name: 'DEEPSEEK_API_KEY', label: 'DeepSeek' },
];

const CRON_PRESETS = [
  { label: '不定时（由消息触发）', value: '' },
  { label: '每个工作日 18:00', value: '0 18 * * 1-5' },
  { label: '每周五 17:00', value: '0 17 * * 5' },
  { label: '每天 9:00', value: '0 9 * * *' },
  { label: '每周一 9:30', value: '30 9 * * 1' },
];

function Section({ id, title, desc, children }: { id?: string; title: string; desc: string; children: ReactNode }) {
  return (
    <section id={id} className="border-b border-border-subtle py-7 last:border-b-0">
      <h3 className="text-[14.5px] font-semibold text-text-primary">{title}</h3>
      <p className="mt-1 mb-4 text-[12.5px] text-text-muted">{desc}</p>
      {children}
    </section>
  );
}

/** 设置：只保留真正需要你决定的东西。其他用默认值。 */
export function SettingsView() {
  const models = useAppStore((s) => s.models);
  const refreshModels = useAppStore((s) => s.refreshModels);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const [cfg, setCfg] = useState<{ defaultModel: string; smallModel: string } | null>(null);
  const [secrets, setSecrets] = useState<Record<string, boolean>>({});
  const [work, setWork] = useState<WorkSettings | null>(null);
  const [keyInput, setKeyInput] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const [c, w] = await Promise.all([get<{ config: { defaultModel: string; smallModel: string }; secrets: Record<string, boolean> }>('/api/config'), get<WorkSettings>('/api/work-settings')]);
    setCfg({ defaultModel: c.config.defaultModel, smallModel: c.config.smallModel });
    setSecrets(c.secrets);
    setWork(w);
  }, []);
  useEffect(() => {
    void load();
    void refreshModels();
  }, [load, refreshModels]);
  useEffect(() => {
    if (work && location.hash.includes('rules')) document.getElementById('rules')?.scrollIntoView({ behavior: 'smooth' });
  }, [work]);

  if (!cfg || !work) return <Skeleton className="mx-auto mt-8 h-80 w-full max-w-[760px]" />;

  const modelOptions = models.map((m) => ({ value: m.id, label: `${m.label ?? m.id}${m.ready ? '' : '（缺少密钥）'}` }));
  const saveConfig = async (patch: Partial<typeof cfg>) => {
    await post('/api/config', patch);
    setCfg({ ...cfg, ...patch });
    toast('已保存');
    void refreshModels();
  };
  const saveWork = async (patch: Partial<WorkSettings>) => {
    try {
      setWork(await post<WorkSettings>('/api/work-settings', patch));
      toast('已保存');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    }
  };
  const saveKey = async (name: string) => {
    const value = keyInput[name]?.trim();
    if (!value) return;
    setSecrets(await post<Record<string, boolean>>('/api/secrets', { name, value }));
    setKeyInput({ ...keyInput, [name]: '' });
    toast('密钥已保存到本机');
    void refreshModels();
  };

  return (
    <div className="mx-auto w-full max-w-[760px] px-6 py-4">
      <Section title="模型" desc="主对话与后台工作用“主模型”；判断群消息、压缩上下文等轻活用“轻量模型”。密钥只保存在本机。">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="主模型">
            <Select value={cfg.defaultModel} options={modelOptions} onValueChange={(v) => void saveConfig({ defaultModel: v })} />
          </Field>
          <Field label="轻量模型">
            <Select value={cfg.smallModel} options={modelOptions} onValueChange={(v) => void saveConfig({ smallModel: v })} />
          </Field>
        </div>
        <div className="mt-4 flex flex-col gap-2">
          {KEYS.map((k) => (
            <div key={k.name} className="flex items-center gap-2.5">
              <StatusDot tone={secrets[k.name] ? 'ok' : 'muted'} />
              <span className="w-40 shrink-0 text-[13px] text-text-primary">{k.label}</span>
              <Input type="password" className="flex-1 font-mono" placeholder={secrets[k.name] ? '已配置（留空不修改）' : `粘贴 ${k.name}`} value={keyInput[k.name] ?? ''} onChange={(e) => setKeyInput({ ...keyInput, [k.name]: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && void saveKey(k.name)} />
              <Button size="sm" disabled={!keyInput[k.name]?.trim()} onClick={() => void saveKey(k.name)}>
                保存
              </Button>
            </div>
          ))}
        </div>
      </Section>

      <Section title="主动工作" desc="没人直接要求、由规则触发的工作。刚开始建议“只记录”：它会把本来要做的事作为建议放到对话顶部，你一键开始；看着靠谱再改为直接执行。">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {(
            [
              { v: 'record', t: '只记录，等我确认', d: '规则到点时生成建议，不会自己开工' },
              { v: 'act', t: '直接执行', d: '规则到点直接派出后台工作，完成后找你验收' },
            ] as const
          ).map((o) => (
            <button key={o.v} type="button" onClick={() => void saveWork({ proactive: o.v })} className={cn('rounded-lg border px-3.5 py-3 text-left transition-colors', work.proactive === o.v ? 'border-accent-primary bg-accent-soft' : 'border-border-subtle hover:bg-bg-hover')}>
              <div className="text-[13.5px] font-medium text-text-primary">{o.t}</div>
              <div className="mt-0.5 text-[12px] text-text-muted">{o.d}</div>
            </button>
          ))}
        </div>
        <div className="mt-4 flex items-center gap-3 text-[13px] text-text-primary">
          同时进行的后台工作
          <Select value={String(work.concurrency)} options={[1, 2, 3, 4, 5, 6].map((n) => ({ value: String(n), label: `${n} 项` }))} onValueChange={(v) => void saveWork({ concurrency: Number(v) })} className="w-28" />
          <span className="text-[12px] text-text-muted">你的消息总有一个保留名额，不会被排队挡住</span>
        </div>
      </Section>

      <Section id="rules" title="规则" desc="用一句话写下希望它主动做的事。带时间的规则到点触发；不带时间的规则用来判断群里没点名的消息要不要处理。">
        <RulesEditor rules={work.rules} onSave={(rules) => saveWork({ rules })} />
      </Section>

      <Section title="外观" desc="跟随系统、浅色或深色。">
        <div className="flex gap-2">
          {(
            [
              ['auto', '跟随系统', 'monitor'],
              ['light', '浅色', 'sun'],
              ['dark', '深色', 'moon'],
            ] as const
          ).map(([v, l, icon]) => (
            <Button key={v} variant={theme === v ? 'soft' : 'secondary'} onClick={() => setTheme(v as ThemeMode)}>
              <Icon name={icon} size={14} /> {l}
            </Button>
          ))}
        </div>
      </Section>
    </div>
  );
}

function RulesEditor({ rules, onSave }: { rules: WorkRule[]; onSave: (rules: WorkRule[]) => Promise<void> }) {
  const [draft, setDraft] = useState<WorkRule[]>(rules);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    setDraft(rules);
    setDirty(false);
  }, [rules]);
  const update = (i: number, patch: Partial<WorkRule>) => {
    setDraft(draft.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    setDirty(true);
  };
  return (
    <div className="flex flex-col gap-3">
      {draft.map((r, i) => (
        <div key={r.id} className="rounded-lg border border-border-subtle bg-bg-card p-3.5">
          <div className="flex items-center gap-2.5">
            <Switch checked={r.enabled} onCheckedChange={(v) => update(i, { enabled: v })} />
            <Input className="flex-1 font-medium" value={r.name} onChange={(e) => update(i, { name: e.target.value })} placeholder="名称" />
            <Select
              className="w-48"
              value={CRON_PRESETS.some((p) => p.value === (r.cron ?? '')) ? (r.cron ?? '') : '__custom'}
              options={[...CRON_PRESETS, ...(CRON_PRESETS.some((p) => p.value === (r.cron ?? '')) ? [] : [{ label: `自定义：${r.cron}`, value: '__custom' }])]}
              onValueChange={(v) => v !== '__custom' && update(i, v ? { cron: v } : { cron: '' })}
            />
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="删除规则"
              onClick={() => {
                setDraft(draft.filter((_, j) => j !== i));
                setDirty(true);
              }}
            >
              <Icon name="trash" size={13} />
            </Button>
          </div>
          <Textarea className="mt-2.5 w-full" rows={2} value={r.instruction} onChange={(e) => update(i, { instruction: e.target.value })} placeholder="例如：根据本周工作记忆起草周报（使用 weekly-report 技能），完成后交给我验收。" />
          {r.cron !== undefined && r.cron !== '' && !CRON_PRESETS.some((p) => p.value === r.cron) && <Badge className="mt-2">cron：{r.cron}</Badge>}
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          variant="ghost"
          onClick={() => {
            setDraft([...draft, { id: `rule-${Date.now().toString(36)}`, name: '', instruction: '', cron: '0 18 * * 1-5', enabled: true }]);
            setDirty(true);
          }}
        >
          <Icon name="plus" size={14} /> 添加规则
        </Button>
        {dirty && (
          <Button variant="primary" onClick={() => void onSave(draft.map((r) => ({ ...r, ...(r.cron ? {} : { cron: undefined }) })).map(({ next: _n, ...r }) => r as WorkRule))}>
            保存规则
          </Button>
        )}
      </div>
    </div>
  );
}
