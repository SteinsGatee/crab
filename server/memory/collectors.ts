/**
 * 工作记忆采集器（增量、只读、本地）：
 *   git          指定根目录下各仓库中“我”的提交
 *   shell        ~/.zsh_history（按小时聚合，避免碎片化）
 *   claude-code  ~/.claude/projects/<project>/<session>.jsonl 中的用户提问
 *   codex        ~/.codex/sessions/**\/*.jsonl 中的用户提问
 *   crab         本应用自身的会话
 * 每个采集器返回新增 MemoryItem 与新游标；隐私过滤由上层统一执行。
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { basename, join } from 'node:path';
import type { MemoryItem } from './store.ts';

export interface CollectResult {
  readonly items: MemoryItem[];
  readonly cursor: string;
}

export interface Collector {
  readonly name: string;
  readonly description: string;
  collect(cursor: string | undefined, now: number): CollectResult;
}

const DAY = 86_400_000;
const INITIAL_LOOKBACK = 30 * DAY;

function shortProject(dir: string): string {
  return basename(dir.replace(/\/+$/, '')) || dir;
}

// —— git ——
export function findGitRepos(roots: readonly string[], maxDepth = 3): string[] {
  const repos: string[] = [];
  const visit = (dir: string, depth: number) => {
    if (depth > maxDepth || !existsSync(dir)) return;
    if (existsSync(join(dir, '.git'))) {
      repos.push(dir);
      return;
    }
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.startsWith('.') || e === 'node_modules') continue;
      const full = join(dir, e);
      try {
        if (statSync(full).isDirectory()) visit(full, depth + 1);
      } catch {
        // ignore
      }
    }
  };
  for (const r of roots) visit(r, 0);
  return repos;
}

export function gitCollector(roots: readonly string[], extraEmails: readonly string[]): Collector {
  return {
    name: 'git',
    description: '本地 git 仓库中自己的提交',
    collect(cursor, now) {
      const since = cursor ? Number(cursor) : now - INITIAL_LOOKBACK;
      const items: MemoryItem[] = [];
      for (const repo of findGitRepos(roots)) {
        const emails = new Set(extraEmails.map((e) => e.toLowerCase()));
        const own = spawnSync('git', ['-C', repo, 'config', 'user.email'], { encoding: 'utf8' }).stdout.trim().toLowerCase();
        if (own) emails.add(own);
        if (emails.size === 0) continue;
        const args = ['-C', repo, 'log', '--all', '--no-merges', `--since=${Math.floor(since / 1000)}`, '--date=unix', '--pretty=format:%x1e%H%x1f%at%x1f%ae%x1f%D%x1f%s%x1f%b', '--shortstat'];
        const out = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 20_000 });
        if (out.status !== 0) continue;
        for (const rec of out.stdout.split('\x1e')) {
          if (!rec.trim()) continue;
          const [hash = '', at = '0', email = '', refs = '', subject = '', rest = ''] = rec.split('\x1f');
          if (!emails.has(email.toLowerCase())) continue;
          const lines = rest.split('\n');
          const stat = lines.find((l) => /files? changed/.test(l))?.trim() ?? '';
          const body = lines.filter((l) => !/files? changed/.test(l)).join('\n').trim();
          const branch = refs.split(',').map((s) => s.trim()).find((s) => s && !s.startsWith('tag:')) ?? '';
          items.push({
            ts: Number(at) * 1000,
            source: 'git',
            kind: 'commit',
            title: subject.slice(0, 200),
            content: [subject, body, stat].filter(Boolean).join('\n'),
            project: shortProject(repo),
            meta: { repo, hash: hash.slice(0, 12), branch: branch.replace(/^HEAD -> /, ''), stat },
          });
        }
      }
      return { items, cursor: String(now) };
    },
  };
}

// —— shell ——
export function parseZshHistory(text: string): { ts: number; cmd: string }[] {
  const out: { ts: number; cmd: string }[] = [];
  let cur: { ts: number; cmd: string } | null = null;
  for (const line of text.split('\n')) {
    const m = /^: (\d+):\d+;(.*)$/.exec(line);
    if (m) {
      if (cur) out.push(cur);
      cur = { ts: Number(m[1]) * 1000, cmd: m[2] ?? '' };
    } else if (cur && cur.cmd.endsWith('\\')) {
      cur.cmd = `${cur.cmd.slice(0, -1)}\n${line}`;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const NOISY = /^(ls|ll|la|cd|pwd|clear|exit|z|j|history|cat|less|vim?|nvim|code|open|top|htop|claude|codex)(\s|$)/;

export function shellCollector(file = join(homedir(), '.zsh_history')): Collector {
  return {
    name: 'shell',
    description: 'zsh 命令历史（按小时聚合）',
    collect(cursor, now) {
      if (!existsSync(file)) return { items: [], cursor: cursor ?? String(now) };
      const since = cursor ? Number(cursor) : now - INITIAL_LOOKBACK;
      const text = readFileSync(file, 'latin1');
      const decoded = Buffer.from(text, 'latin1').toString('utf8');
      const cmds = parseZshHistory(decoded).filter((c) => c.ts > since && c.ts <= now && !NOISY.test(c.cmd.trim()));
      const buckets = new Map<number, string[]>();
      for (const c of cmds) {
        const hour = Math.floor(c.ts / 3_600_000) * 3_600_000;
        const list = buckets.get(hour) ?? [];
        if (!list.includes(c.cmd)) list.push(c.cmd);
        buckets.set(hour, list);
      }
      // 当前小时尚未结束，留到下次采集
      const currentHour = Math.floor(now / 3_600_000) * 3_600_000;
      const items: MemoryItem[] = [];
      let maxTs = since;
      for (const [hour, list] of buckets) {
        if (hour >= currentHour) continue;
        maxTs = Math.max(maxTs, hour + 3_600_000 - 1);
        const d = new Date(hour);
        items.push({
          ts: hour,
          source: 'shell',
          kind: 'command',
          title: `终端操作 ${d.toLocaleDateString('zh-CN')} ${d.getHours()}:00（${list.length} 条）`,
          content: list.slice(0, 80).join('\n'),
          meta: { count: list.length },
        });
      }
      return { items, cursor: String(maxTs) };
    },
  };
}

// —— AI 编程会话：Claude Code / Codex ——
function* jsonlFiles(dir: string, depth = 4): Generator<string> {
  if (!existsSync(dir) || depth < 0) return;
  for (const e of readdirSync(dir)) {
    const full = join(dir, e);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) yield* jsonlFiles(full, depth - 1);
    else if (e.endsWith('.jsonl')) yield full;
  }
}

function isInjected(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith('<') || t.startsWith('# AGENTS.md') || t.startsWith('Caveat:') || t.startsWith('[Request interrupted') || t.length < 2;
}

function conversationItem(source: string, file: string, prompts: { ts: number; text: string }[], cwd: string): MemoryItem | null {
  if (!prompts.length) return null;
  const first = prompts[0] as { ts: number; text: string };
  const last = prompts[prompts.length - 1] as { ts: number; text: string };
  const title = first.text.replace(/\s+/g, ' ').slice(0, 80);
  return {
    ts: first.ts,
    source,
    kind: 'conversation',
    title,
    content: prompts.map((p) => `- ${p.text.replace(/\s+/g, ' ').slice(0, 400)}`).join('\n').slice(0, 8000),
    project: cwd ? shortProject(cwd) : undefined,
    meta: { file, cwd, prompts: prompts.length, endTs: last.ts },
  };
}

export function claudeCodeCollector(root = join(homedir(), '.claude', 'projects')): Collector {
  return {
    name: 'claude-code',
    description: 'Claude Code 会话中的用户提问',
    collect(cursor, now) {
      const since = cursor ? Number(cursor) : now - INITIAL_LOOKBACK;
      const items: MemoryItem[] = [];
      for (const file of jsonlFiles(root, 1)) {
        if (statSync(file).mtimeMs <= since) continue;
        const prompts: { ts: number; text: string }[] = [];
        let cwd = '';
        for (const line of readFileSync(file, 'utf8').split('\n')) {
          if (!line.includes('"type":"user"')) continue;
          try {
            const j = JSON.parse(line);
            if (j.isSidechain || j.isMeta) continue;
            cwd ||= j.cwd ?? '';
            const c = j.message?.content;
            const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n') : '';
            if (!text || isInjected(text)) continue;
            prompts.push({ ts: Date.parse(j.timestamp) || statSync(file).mtimeMs, text });
          } catch {
            // ignore
          }
        }
        const item = conversationItem('claude-code', file, prompts, cwd);
        if (item) items.push(item);
      }
      return { items, cursor: String(now) };
    },
  };
}

export function codexCollector(root = join(homedir(), '.codex', 'sessions')): Collector {
  return {
    name: 'codex',
    description: 'Codex 会话中的用户提问',
    collect(cursor, now) {
      const since = cursor ? Number(cursor) : now - INITIAL_LOOKBACK;
      const items: MemoryItem[] = [];
      for (const file of jsonlFiles(root, 4)) {
        if (statSync(file).mtimeMs <= since) continue;
        const prompts: { ts: number; text: string }[] = [];
        let cwd = '';
        const seen = new Set<string>();
        for (const line of readFileSync(file, 'utf8').split('\n')) {
          if (!line.trim()) continue;
          try {
            const j = JSON.parse(line);
            const p = j.payload ?? {};
            if (j.type === 'session_meta' || p.cwd) cwd ||= p.cwd ?? '';
            let text = '';
            if (j.type === 'event_msg' && p.type === 'user_message') text = String(p.message ?? '');
            else if (j.type === 'response_item' && p.type === 'message' && p.role === 'user') {
              text = (p.content ?? []).filter((b: any) => b.type === 'input_text').map((b: any) => b.text).join('\n');
            }
            if (!text || isInjected(text) || seen.has(text)) continue;
            seen.add(text);
            prompts.push({ ts: Date.parse(j.timestamp) || statSync(file).mtimeMs, text });
          } catch {
            // ignore
          }
        }
        const item = conversationItem('codex', file, prompts, cwd);
        if (item) items.push(item);
      }
      return { items, cursor: String(now) };
    },
  };
}

export function crabCollector(sessionsDir: string): Collector {
  return {
    name: 'crab',
    description: 'Crab 自身的 Agent 会话',
    collect(cursor, now) {
      const since = cursor ? Number(cursor) : 0;
      const items: MemoryItem[] = [];
      if (!existsSync(sessionsDir)) return { items, cursor: String(now) };
      for (const f of readdirSync(sessionsDir)) {
        if (!f.endsWith('.jsonl')) continue;
        const file = join(sessionsDir, f);
        if (statSync(file).mtimeMs <= since) continue;
        const prompts: { ts: number; text: string }[] = [];
        let cwd = '';
        let parent = false;
        for (const line of readFileSync(file, 'utf8').split('\n')) {
          if (!line.trim()) continue;
          try {
            const r = JSON.parse(line);
            if (r.t === 'meta') {
              cwd = r.cwd ?? '';
              parent = Boolean(r.parent);
            }
            if (r.t === 'msg' && r.message?.role === 'user' && !isInjected(r.message.content)) prompts.push({ ts: r.ts, text: String(r.message.content).split('<skill ')[0]?.trim() ?? '' });
          } catch {
            // ignore
          }
        }
        if (parent) continue; // 子 Agent 会话不单独计入
        const item = conversationItem('crab', file, prompts, cwd);
        if (item) items.push(item);
      }
      return { items, cursor: String(now) };
    },
  };
}

// —— 浏览器历史（Chrome / Arc / Edge / Brave，Chromium 系 History SQLite）——
const CHROMIUM_EPOCH_OFFSET_US = 11_644_473_600_000_000;

export function browserProfiles(): { name: string; file: string }[] {
  const base = join(homedir(), 'Library', 'Application Support');
  const roots: [string, string][] = [
    ['Chrome', join(base, 'Google', 'Chrome')],
    ['Arc', join(base, 'Arc', 'User Data')],
    ['Edge', join(base, 'Microsoft Edge')],
    ['Brave', join(base, 'BraveSoftware', 'Brave-Browser')],
  ];
  const out: { name: string; file: string }[] = [];
  for (const [name, root] of roots) {
    if (!existsSync(root)) continue;
    for (const prof of readdirSync(root)) {
      if (prof !== 'Default' && !/^Profile \d+$/.test(prof)) continue;
      const f = join(root, prof, 'History');
      if (existsSync(f)) out.push({ name: `${name}/${prof}`, file: f });
    }
  }
  return out;
}

export function browserCollector(profiles = browserProfiles()): Collector {
  return {
    name: 'browser',
    description: '浏览器历史（按小时、按站点聚合）',
    collect(cursor, now) {
      const since = cursor ? Number(cursor) : now - 7 * DAY;
      const currentHour = Math.floor(now / 3_600_000) * 3_600_000;
      const buckets = new Map<string, { hour: number; domain: string; titles: Set<string>; count: number }>();
      for (const p of profiles) {
        // 浏览器运行时数据库被锁：复制一份只读快照再查询
        const tmp = join(tmpdir(), `crab-history-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
        try {
          copyFileSync(p.file, tmp);
          const db = new DatabaseSync(tmp, { readOnly: true });
          const rows = db
            .prepare('SELECT u.url AS url, u.title AS title, v.visit_time AS t FROM visits v JOIN urls u ON u.id = v.url WHERE v.visit_time > ? ORDER BY v.visit_time')
            .all(since * 1000 + CHROMIUM_EPOCH_OFFSET_US) as { url: string; title: string; t: number }[];
          db.close();
          for (const r of rows) {
            const ts = Math.floor((Number(r.t) - CHROMIUM_EPOCH_OFFSET_US) / 1000);
            const hour = Math.floor(ts / 3_600_000) * 3_600_000;
            if (hour >= currentHour) continue;
            let domain = '';
            try {
              const u = new URL(r.url);
              if (!/^https?:$/.test(u.protocol)) continue;
              domain = u.hostname.replace(/^www\./, '');
            } catch {
              continue;
            }
            const key = `${hour}|${domain}`;
            const b = buckets.get(key) ?? { hour, domain, titles: new Set<string>(), count: 0 };
            b.count += 1;
            if (r.title && b.titles.size < 15) b.titles.add(r.title.slice(0, 120));
            buckets.set(key, b);
          }
        } catch {
          // 无权限或格式不符：跳过该配置文件
        } finally {
          try {
            rmSync(tmp, { force: true });
          } catch {
            // ignore
          }
        }
      }
      const items: MemoryItem[] = [...buckets.values()]
        .filter((b) => b.count >= 2 || b.titles.size > 0)
        .map((b) => ({
          ts: b.hour,
          source: 'browser',
          kind: 'browse',
          title: `浏览 ${b.domain}（${b.count} 次）${[...b.titles][0] ? ` · ${[...b.titles][0]}` : ''}`,
          content: [...b.titles].map((t) => `- ${t}`).join('\n'),
          project: b.domain,
          meta: { domain: b.domain, visits: b.count },
        }));
      return { items, cursor: String(currentHour - 1) };
    },
  };
}

// —— 前台应用采样（记忆面包式的“工作现场”，仅应用名与窗口标题，不截屏）——
export interface ActivitySample {
  readonly ts: number;
  readonly app: string;
  readonly title: string;
}

const FRONT_SCRIPT = `tell application "System Events"
  set p to first application process whose frontmost is true
  set n to name of p
  set t to ""
  try
    set t to name of front window of p
  end try
end tell
return n & "\\t" & t`;

export function sampleFrontmost(): ActivitySample | null {
  if (process.platform !== 'darwin') return null;
  const r = spawnSync('osascript', ['-e', FRONT_SCRIPT], { encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0) return null;
  const [app = '', title = ''] = r.stdout.trim().split('\t');
  if (!app) return null;
  return { ts: Date.now(), app, title };
}

export function appsCollector(file: string): Collector {
  return {
    name: 'apps',
    description: '前台应用使用时长（每分钟采样，按小时汇总）',
    collect(cursor, now) {
      const since = cursor ? Number(cursor) : 0;
      const currentHour = Math.floor(now / 3_600_000) * 3_600_000;
      if (!existsSync(file)) return { items: [], cursor: cursor ?? String(currentHour - 1) };
      const byHour = new Map<number, Map<string, { minutes: number; titles: Map<string, number> }>>();
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line) continue;
        let s: ActivitySample;
        try {
          s = JSON.parse(line);
        } catch {
          continue;
        }
        const hour = Math.floor(s.ts / 3_600_000) * 3_600_000;
        if (s.ts <= since || hour >= currentHour) continue;
        const apps = byHour.get(hour) ?? new Map();
        const a = apps.get(s.app) ?? { minutes: 0, titles: new Map<string, number>() };
        a.minutes += 1;
        if (s.title) a.titles.set(s.title, (a.titles.get(s.title) ?? 0) + 1);
        apps.set(s.app, a);
        byHour.set(hour, apps);
      }
      const items: MemoryItem[] = [];
      for (const [hour, apps] of byHour) {
        const sorted = [...apps.entries()].sort((x, y) => y[1].minutes - x[1].minutes);
        const d = new Date(hour);
        items.push({
          ts: hour,
          source: 'apps',
          kind: 'activity',
          title: `${d.getHours()}:00 主要在 ${sorted.slice(0, 3).map(([n, a]) => `${n} ${a.minutes} 分钟`).join('、')}`,
          content: sorted
            .map(([n, a]) => `${n}（${a.minutes} 分钟）\n${[...a.titles.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([t, c]) => `  - ${t}（${c}）`).join('\n')}`)
            .join('\n'),
          meta: { apps: Object.fromEntries(sorted.map(([n, a]) => [n, a.minutes])) },
        });
      }
      return { items, cursor: String(currentHour - 1) };
    },
  };
}
