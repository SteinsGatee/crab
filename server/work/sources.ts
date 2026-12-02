/**
 * 来源：对话、定时、本机工作痕迹、飞书。每个来源定义：什么算一个触发、哪些触发属于同一线程、往哪里回写。
 */
import { randomUUID } from 'node:crypto';
import type { WorkConfig } from '../core/config.ts';
import type { MemoryService } from '../memory/index.ts';
import type { Source, SourceStatus } from './engine.ts';
import type { Actor, ChannelAddress, Trigger } from './model.ts';

// —— 对话：你在网页端 / CLI 直接说的话，永远是明确授权 ——

export const OWNER: Actor = { id: 'owner', name: '你', kind: 'person' };

export class ChatSource implements Source {
  readonly id = 'chat';
  readonly label = '对话';
  readonly evaluates = true;
  allows(): boolean {
    return true;
  }
  status(): SourceStatus {
    return { state: 'ok' };
  }
  /** 新对话：新线程 */
  trigger(text: string, thread = `chat:${randomUUID()}`, actor: Actor = OWNER): Trigger {
    return { id: randomUUID(), source: this.id, externalId: randomUUID(), thread, actor, text, addressed: true, ts: Date.now() };
  }
}

// —— 定时：带 cron 的规则到点产生触发（每次到点一个新线程 → 一张新工单） ——

function matchField(expr: string, value: number, min: number, max: number): boolean {
  return expr.split(',').some((part) => {
    const [rangeRaw = '*', stepRaw] = part.split('/');
    const step = stepRaw ? Number(stepRaw) : 1;
    let lo = min;
    let hi = max;
    if (rangeRaw !== '*') {
      const [a, b] = rangeRaw.split('-').map(Number);
      lo = a ?? min;
      hi = b ?? (stepRaw ? max : lo);
    }
    return value >= lo && value <= hi && (value - lo) % step === 0;
  });
}

export function cronMatches(cron: string, d: Date): boolean {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) throw new Error(`cron 需要 5 段：${cron}`);
  const [mi = '*', h = '*', dom = '*', mon = '*', dow = '*'] = f;
  return matchField(mi, d.getMinutes(), 0, 59) && matchField(h, d.getHours(), 0, 23) && matchField(dom, d.getDate(), 1, 31) && matchField(mon, d.getMonth() + 1, 1, 12) && matchField(dow, d.getDay(), 0, 6);
}

/** 下一次触发时间（最多向后找 8 天） */
export function nextRun(cron: string, from = new Date()): number | undefined {
  const d = new Date(from);
  d.setSeconds(0, 0);
  for (let i = 1; i <= 8 * 24 * 60; i++) {
    d.setMinutes(d.getMinutes() + 1);
    if (cronMatches(cron, d)) return d.getTime();
  }
  return undefined;
}

const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}`;

export class ScheduleSource implements Source {
  readonly id = 'schedule';
  readonly label = '定时';
  readonly evaluates = true;
  private timer: NodeJS.Timeout | undefined;
  private readonly config: () => WorkConfig;
  private lastError: string | undefined;

  constructor(config: () => WorkConfig) {
    this.config = config;
  }
  allows(): boolean {
    return true;
  }
  /** 生成某条规则在某个时刻的触发（幂等：同一分钟只一次） */
  trigger(ruleId: string, at = new Date()): Trigger {
    const rule = this.config().rules.find((r) => r.id === ruleId);
    if (!rule) throw new Error(`未找到规则 ${ruleId}`);
    const s = stamp(at);
    return {
      id: randomUUID(),
      source: this.id,
      externalId: `${rule.id}:${s}`,
      thread: `schedule:${rule.id}:${s}`,
      actor: { id: `rule:${rule.id}`, name: `规则「${rule.name}」`, kind: 'system' },
      text: rule.instruction,
      addressed: false,
      ruleId: rule.id,
      ts: at.getTime(),
    };
  }
  start(ctx: { receive: (t: Trigger) => void }): void {
    const tick = () => {
      const now = new Date();
      for (const r of this.config().rules) {
        if (!r.enabled || !r.cron) continue;
        try {
          if (cronMatches(r.cron, now)) ctx.receive(this.trigger(r.id, now));
          this.lastError = undefined;
        } catch (error) {
          this.lastError = `规则「${r.name}」：${error instanceof Error ? error.message : String(error)}`;
        }
      }
    };
    // 对齐到整分钟
    const wait = 60_000 - (Date.now() % 60_000) + 500;
    this.timer = setTimeout(() => {
      tick();
      this.timer = setInterval(tick, 60_000);
      this.timer.unref();
    }, wait);
    this.timer.unref();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
  status(): SourceStatus {
    if (this.lastError) return { state: 'error', detail: this.lastError };
    const timed = this.config().rules.filter((r) => r.enabled && r.cron);
    if (!timed.length) return { state: 'off', detail: '没有启用的定时规则' };
    const next = Math.min(...timed.map((r) => nextRun(r.cron as string) ?? Infinity));
    return { state: 'ok', detail: Number.isFinite(next) ? `下次：${new Date(next).toLocaleString('zh-CN', { hour12: false })}` : undefined } as SourceStatus;
  }
}

// —— 本机工作痕迹：git / 终端 / AI 会话 / 浏览器 / 应用使用；只存档作证据，不评估 ——

export class LocalTraceSource implements Source {
  readonly id = 'local';
  readonly label = '本机工作痕迹';
  readonly evaluates = false;
  private timer: NodeJS.Timeout | undefined;
  private readonly memory: MemoryService;
  private readonly intervalMinutes: () => number;
  lastCollect: { at: number; added: number; errors: Record<string, string> } | undefined;

  constructor(memory: MemoryService, intervalMinutes: () => number) {
    this.memory = memory;
    this.intervalMinutes = intervalMinutes;
  }
  allows(): boolean {
    return false;
  }
  async collect(): Promise<NonNullable<LocalTraceSource['lastCollect']>> {
    const r = await this.memory.collect();
    this.lastCollect = { at: Date.now(), added: Object.values(r.added).reduce((a, b) => a + b, 0), errors: r.errors };
    return this.lastCollect;
  }
  start(): void {
    const every = Math.max(5, this.intervalMinutes()) * 60_000;
    // 启动后稍等再采集，避免拖慢启动
    const first = setTimeout(() => void this.collect().catch(() => undefined), 15_000);
    first.unref();
    this.timer = setInterval(() => void this.collect().catch(() => undefined), every);
    this.timer.unref();
    this.memory.startSampler();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.memory.stopSampler?.();
  }
  status(): SourceStatus {
    const errs = Object.entries(this.lastCollect?.errors ?? {});
    if (errs.length) return { state: 'error', detail: errs.map(([k, v]) => `${k}：${v}`).join('；') };
    return { state: 'ok' };
  }
}

// —— 飞书：长连接接收消息（无需公网地址），私聊或群里 @ 它即为直接请求 ——

export interface FeishuMessageEvent {
  sender: { sender_id?: { open_id?: string; user_id?: string }; sender_type: string };
  message: {
    message_id: string;
    root_id?: string;
    parent_id?: string;
    thread_id?: string;
    chat_id: string;
    chat_type: string;
    message_type: string;
    content: string;
    create_time: string;
    mentions?: { key: string; id: { open_id?: string }; name: string }[];
  };
}

/** 把飞书消息事件翻译成触发（纯函数，便于测试） */
export function feishuTrigger(e: FeishuMessageEvent, botOpenId: string | undefined): Trigger | null {
  const m = e.message;
  if (e.sender.sender_type !== 'user') return null; // 丢弃机器人（含自己）的消息
  let text = '';
  try {
    const c = JSON.parse(m.content) as { text?: string; title?: string; content?: { tag: string; text?: string }[][] };
    if (typeof c.text === 'string') text = c.text;
    else if (Array.isArray(c.content)) text = [c.title, ...c.content.map((line) => line.map((x) => x.text ?? '').join(''))].filter(Boolean).join('\n');
  } catch {
    return null;
  }
  const mentionedBot = Boolean(botOpenId && m.mentions?.some((x) => x.id.open_id === botOpenId));
  for (const x of m.mentions ?? []) text = text.replaceAll(x.key, x.id.open_id === botOpenId ? '' : `@${x.name}`);
  text = text.trim();
  if (!text) return null;
  const openId = e.sender.sender_id?.open_id ?? 'unknown';
  const root = m.root_id || m.message_id;
  return {
    id: randomUUID(),
    source: 'feishu',
    externalId: m.message_id,
    // 私聊：整个会话是一条线程；群：话题（根消息）是一条线程
    thread: m.chat_type === 'p2p' ? `feishu:p2p:${m.chat_id}` : `feishu:${m.chat_id}:${root}`,
    actor: { id: openId, kind: 'person' },
    text,
    addressed: m.chat_type === 'p2p' || mentionedBot,
    ts: Number(m.create_time) || Date.now(),
    channel: { source: 'feishu', chatId: m.chat_id, messageId: m.message_id, p2p: m.chat_type === 'p2p' },
    meta: { chatType: m.chat_type, chatId: m.chat_id },
  };
}

export class FeishuSource implements Source {
  readonly id = 'feishu';
  readonly label = '飞书';
  readonly evaluates = true;
  private readonly config: () => WorkConfig;
  private readonly secret: () => string | undefined;
  private client: any;
  private ws: any;
  private botOpenId: string | undefined;
  private botName: string | undefined;
  private state: SourceStatus = { state: 'off' };
  private readonly names = new Map<string, string>();

  constructor(config: () => WorkConfig, secret: () => string | undefined) {
    this.config = config;
    this.secret = secret;
  }

  allows(t: Trigger): boolean {
    const f = this.config().feishu;
    if (f.allowed.includes('*') || f.allowed.includes(t.actor.id)) return true;
    const chatId = String(t.meta?.chatId ?? '');
    return t.meta?.chatType !== 'p2p' && f.openChats.includes(chatId);
  }

  status(): SourceStatus {
    return this.state;
  }

  identity(): { botOpenId?: string; botName?: string } {
    return { ...(this.botOpenId ? { botOpenId: this.botOpenId } : {}), ...(this.botName ? { botName: this.botName } : {}) };
  }

  async start(ctx: { receive: (t: Trigger) => void }): Promise<void> {
    const f = this.config().feishu;
    if (!f.enabled) {
      this.state = { state: 'off' };
      return;
    }
    const secret = this.secret();
    if (!f.appId || !secret) {
      this.state = { state: 'setup', detail: '需要填写 App ID 并保存 App Secret' };
      return;
    }
    let lark: any;
    try {
      lark = await import('@larksuiteoapi/node-sdk');
    } catch {
      this.state = { state: 'setup', detail: '未安装 @larksuiteoapi/node-sdk：在 crab-desktop 目录执行 pnpm install' };
      return;
    }
    try {
      this.client = new lark.Client({ appId: f.appId, appSecret: secret, loggerLevel: lark.LoggerLevel.warn });
      const info = (await this.client.request({ method: 'GET', url: '/open-apis/bot/v3/info' })) as { bot?: { open_id?: string; app_name?: string } };
      this.botOpenId = info.bot?.open_id;
      this.botName = info.bot?.app_name;
      this.state = { state: 'ok', detail: `连接中…（${this.botName ?? f.appId}）` };
      const dispatcher = new lark.EventDispatcher({}).register({
        'im.message.receive_v1': async (data: FeishuMessageEvent) => {
          const t = feishuTrigger(data, this.botOpenId);
          if (!t) return;
          const name = await this.nameOf(t.actor.id);
          ctx.receive(name ? { ...t, actor: { ...t.actor, name } } : t);
        },
      });
      this.ws = new lark.WSClient({
        appId: f.appId,
        appSecret: secret,
        loggerLevel: lark.LoggerLevel.warn,
        onReady: () => (this.state = { state: 'ok', detail: `已连接：${this.botName ?? f.appId}` }),
        onReconnecting: () => (this.state = { state: 'error', detail: '连接断开，正在重连' }),
        onReconnected: () => (this.state = { state: 'ok', detail: `已连接：${this.botName ?? f.appId}` }),
        onError: (err: Error) => (this.state = { state: 'error', detail: `连接失败：${err.message}` }),
      });
      await this.ws.start({ eventDispatcher: dispatcher });
    } catch (error) {
      this.state = { state: 'error', detail: `启动失败：${error instanceof Error ? error.message : String(error)}` };
    }
  }

  stop(): void {
    try {
      this.ws?.close?.({ force: true });
    } catch {
      // ignore
    }
    this.ws = undefined;
    this.state = { state: 'off' };
  }

  /** 尽力解析姓名（需要通讯录权限；没有权限时显示 open_id） */
  private async nameOf(openId: string): Promise<string | undefined> {
    if (this.names.has(openId)) return this.names.get(openId);
    try {
      const r = (await this.client.request({ method: 'GET', url: `/open-apis/contact/v3/users/${openId}`, params: { user_id_type: 'open_id' } })) as { data?: { user?: { name?: string } } };
      const name = r.data?.user?.name;
      if (name) this.names.set(openId, name);
      return name;
    } catch {
      this.names.set(openId, '');
      return undefined;
    }
  }

  async send(channel: ChannelAddress, text: string): Promise<void> {
    if (!this.client) throw new Error('飞书未连接');
    const content = JSON.stringify({ text });
    // 群：在话题里回复；私聊：直接发到会话（避免反复引用第一条消息）
    if (channel.messageId && !channel.p2p) {
      await this.client.im.message.reply({ path: { message_id: String(channel.messageId) }, data: { content, msg_type: 'text', reply_in_thread: !channel.p2p } });
      return;
    }
    await this.client.im.message.create({ params: { receive_id_type: 'chat_id' }, data: { receive_id: String(channel.chatId), content, msg_type: 'text' } });
  }
}
