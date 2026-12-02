/**
 * 技能注册表：技能的“清单（manifest）+ 不可变版本 + 门禁”。
 *
 * 技能清单（SKILL.md frontmatter，除了 name / description 都可选）：
 *   version     版本号（只用于内置技能升级检测）
 *   triggers    触发词：请求或输入文件命中这些词时优先考虑本技能
 *   inputs      输入说明：- name / desc / required
 *   outputs     产物说明：- pattern（相对 /workspace/artifacts 的 glob）/ desc
 *   checks      确定性检查（见 server/task/checks.ts）：- type / pattern / regex / min / command …
 *   requires    依赖的命令（python3、node…），选择时检查可用性
 *
 * 版本：~/.crab/skill-versions/<name>/v<N>/（整个技能目录的快照，生成后不再修改）+ state.json。
 * 生效版本被“物化”到 ~/.crab/skills/<name>/（沙箱里的 /opt/skills/<name>/，与 skill 工具读到的一致）。
 *
 * 门禁：复盘产生的新版本先进入试用（trial），接下来 TRIAL_RUNS 次使用该技能的任务用试用版；
 * 试用期内任一任务的检查最终失败 → 立即回退；试用期满且首次通过率、修复轮数不差于基线 → 转正（stable）。
 * 用户可随时手动转正、回退或固定到任一历史版本。
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { parseFrontmatter, searchRoots } from '../agent/markdown-defs.ts';
import { grams, similarity } from '../task/llm.ts';

export interface SkillCheck {
  readonly type: string;
  readonly [key: string]: unknown;
}

export interface SkillManifest {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly icon: string;
  readonly category: string;
  readonly triggers: readonly string[];
  readonly inputs: readonly { name: string; desc: string; required?: boolean }[];
  readonly outputs: readonly { pattern: string; desc: string }[];
  readonly checks: readonly SkillCheck[];
  readonly requires: readonly string[];
  readonly body: string;
}

export type VersionStatus = 'stable' | 'trial' | 'retired' | 'rolled-back';

export interface SkillVersion {
  readonly v: number;
  readonly createdAt: number;
  readonly parent?: number;
  readonly source: 'builtin' | 'project' | 'user' | 'reflection' | 'edit';
  readonly reason: string;
  readonly evidence?: { taskIds?: string[]; lessons?: string[] };
  status: VersionStatus;
  readonly hash: string;
  note?: string;
}

export interface SkillState {
  name: string;
  /** 当前生效版本（试用中时为试用版） */
  active: number;
  /** 最近一个稳定版本（回退目标） */
  stable: number;
  trial?: { v: number; runsLeft: number; baseline: { firstPassRate: number; avgRepairs: number; runs: number } };
  /** 用户固定的版本（固定后不参与自动转正 / 回退） */
  pinned?: number;
  versions: SkillVersion[];
}

export interface SkillRunStat {
  readonly runs: number;
  readonly ok: number;
  readonly firstPass: number;
  readonly avgRepairs: number;
  readonly avgDurationMs: number;
}

export const TRIAL_RUNS = 2;
const MAX_LESSONS = 12;
const MARK = '<!-- crab:managed -->';
const LESSON_HEAD = '## 已验证经验（自动沉淀）';

function list<T>(v: unknown, map: (x: any) => T | undefined): T[] {
  return Array.isArray(v) ? v.map(map).filter((x): x is T => x !== undefined) : [];
}

export function parseManifest(name: string, text: string): SkillManifest {
  const { meta, body } = parseFrontmatter(text);
  return {
    name: String(meta.name ?? name),
    title: String(meta.title ?? meta.name ?? name),
    description: String(meta.description ?? body.split('\n')[0] ?? ''),
    icon: String(meta.icon ?? 'sparkle'),
    category: String(meta.category ?? '通用'),
    triggers: list(meta.triggers, (x) => (typeof x === 'string' ? x : undefined)),
    inputs: list(meta.inputs, (x) => (x && typeof x === 'object' ? { name: String(x.name), desc: String(x.desc ?? ''), required: x.required === true } : undefined)),
    outputs: list(meta.outputs, (x) => (x && typeof x === 'object' ? { pattern: String(x.pattern), desc: String(x.desc ?? '') } : undefined)),
    checks: list(meta.checks, (x) => (x && typeof x === 'object' && typeof x.type === 'string' ? (x as SkillCheck) : undefined)),
    requires: list(meta.requires, (x) => (typeof x === 'string' ? x : undefined)),
    body,
  };
}

function hashDir(dir: string): string {
  const h = createHash('sha256');
  const walk = (d: string) => {
    for (const e of readdirSync(d).sort()) {
      if (e === '.crab-managed' || e.startsWith('.')) continue;
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else h.update(e).update(readFileSync(p));
    }
  };
  walk(dir);
  return h.digest('hex').slice(0, 16);
}

function hasCommand(cmd: string): boolean {
  return spawnSync('sh', ['-c', `command -v ${cmd.replace(/[^A-Za-z0-9_.-]/g, '')}`], { encoding: 'utf8' }).status === 0;
}

export class SkillRegistry {
  private readonly versionsRoot: string;
  private readonly liveRoot: string;
  private readonly projectDir: string;
  private readonly userHome: string;
  private synced = 0;

  constructor(opts: { versionsRoot: string; liveRoot: string; projectDir: string; userHome: string }) {
    this.versionsRoot = opts.versionsRoot;
    this.liveRoot = opts.liveRoot;
    this.projectDir = opts.projectDir;
    this.userHome = opts.userHome;
    mkdirSync(this.versionsRoot, { recursive: true });
    mkdirSync(this.liveRoot, { recursive: true });
  }

  private stateFile(name: string): string {
    return join(this.versionsRoot, name, 'state.json');
  }

  state(name: string): SkillState | undefined {
    const f = this.stateFile(name);
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as SkillState) : undefined;
  }

  private save(s: SkillState): void {
    mkdirSync(dirname(this.stateFile(s.name)), { recursive: true });
    writeFileSync(this.stateFile(s.name), `${JSON.stringify(s, null, 2)}\n`);
  }

  versionDir(name: string, v: number): string {
    return join(this.versionsRoot, name, `v${v}`);
  }

  /** 发现源头技能（内置 / 项目 / 用户手写），跳过本注册表物化出来的目录 */
  private sources(): Map<string, { dir: string; scope: 'builtin' | 'project' | 'user' }> {
    const out = new Map<string, { dir: string; scope: 'builtin' | 'project' | 'user' }>();
    for (const root of searchRoots(this.projectDir, this.userHome).reverse()) {
      const dir = join(root.dir, 'skills');
      if (!existsSync(dir)) continue;
      for (const e of readdirSync(dir)) {
        const sd = join(dir, e);
        if (!existsSync(join(sd, 'SKILL.md')) || existsSync(join(sd, '.crab-managed'))) continue;
        out.set(e, { dir: sd, scope: root.scope });
      }
    }
    return out;
  }

  /** 同步：新技能建 v1；源头改了（内置升级 / 用户手改）生成新稳定版本。每 10 秒最多一次。 */
  sync(force = false): void {
    if (!force && Date.now() - this.synced < 10_000) return;
    this.synced = Date.now();
    for (const [name, src] of this.sources()) {
      const hash = hashDir(src.dir);
      let s = this.state(name);
      if (!s) {
        cpSync(src.dir, this.versionDir(name, 1), { recursive: true });
        s = { name, active: 1, stable: 1, versions: [{ v: 1, createdAt: Date.now(), source: src.scope, reason: `初始版本（来自 ${src.scope}）`, status: 'stable', hash }] };
        this.save(s);
        this.materialize(name, 1);
        continue;
      }
      const lastFromSource = [...s.versions].reverse().find((v) => v.source === src.scope);
      if (lastFromSource && lastFromSource.hash !== hash && !s.versions.some((v) => v.hash === hash)) {
        this.addVersion(name, { fromDir: src.dir, source: src.scope, reason: `源头技能已更新（${src.scope}）`, status: 'stable' });
      } else if (!existsSync(join(this.liveRoot, name, 'SKILL.md'))) {
        this.materialize(name, s.active);
      }
    }
  }

  names(): string[] {
    this.sync();
    return existsSync(this.versionsRoot) ? readdirSync(this.versionsRoot).filter((n) => existsSync(this.stateFile(n))).sort() : [];
  }

  manifest(name: string, v?: number): SkillManifest {
    const s = this.state(name);
    if (!s) throw new Error(`未找到技能 ${name}`);
    const dir = this.versionDir(name, v ?? s.active);
    return parseManifest(name, readFileSync(join(dir, 'SKILL.md'), 'utf8'));
  }

  all(): { manifest: SkillManifest; state: SkillState }[] {
    return this.names().map((n) => ({ manifest: this.manifest(n), state: this.state(n) as SkillState }));
  }

  private materialize(name: string, v: number): void {
    const live = join(this.liveRoot, name);
    if (existsSync(live) && !existsSync(join(live, '.crab-managed'))) return; // 用户手写的同名技能不覆盖
    rmSync(live, { recursive: true, force: true });
    cpSync(this.versionDir(name, v), live, { recursive: true });
    writeFileSync(join(live, '.crab-managed'), `${name} v${v}\n`);
  }

  private addVersion(name: string, o: { fromDir?: string; text?: string; source: SkillVersion['source']; reason: string; status: VersionStatus; evidence?: SkillVersion['evidence']; parent?: number }): SkillVersion {
    const s = this.state(name) as SkillState;
    const v = Math.max(...s.versions.map((x) => x.v)) + 1;
    const dir = this.versionDir(name, v);
    cpSync(o.fromDir ?? this.versionDir(name, o.parent ?? s.active), dir, { recursive: true });
    if (o.text !== undefined) writeFileSync(join(dir, 'SKILL.md'), o.text);
    const ver: SkillVersion = { v, createdAt: Date.now(), parent: o.parent ?? s.active, source: o.source, reason: o.reason, status: o.status, hash: hashDir(dir), ...(o.evidence ? { evidence: o.evidence } : {}) };
    s.versions.push(ver);
    if (o.status === 'stable' && !s.pinned) {
      for (const x of s.versions) if (x.v !== v && x.status === 'stable') x.status = 'retired';
      s.active = v;
      s.stable = v;
      delete s.trial;
    }
    this.save(s);
    if (s.active === v) this.materialize(name, v);
    return ver;
  }

  /**
   * 复盘产生的“经验”写成新版本进入试用。经验只追加到固定小节，条数有上限且去重——
   * 避免“提示词越改越长、越改越偏”。
   */
  propose(name: string, lessons: readonly string[], o: { reason: string; taskIds: string[]; baseline: SkillRunStat }): SkillVersion | undefined {
    const s = this.state(name);
    if (!s || s.trial || s.pinned) return undefined;
    const base = readFileSync(join(this.versionDir(name, s.stable), 'SKILL.md'), 'utf8');
    const existing = base.includes(LESSON_HEAD) ? base.slice(base.indexOf(LESSON_HEAD)).split('\n').filter((l) => l.startsWith('- ')).map((l) => l.replace(/^- /, '').replace(/（来源：.*?）$/, '')) : [];
    const fresh = lessons.filter((l) => l.trim() && !existing.some((e) => similarity(grams(e), grams(l)).score >= 0.6));
    if (!fresh.length) return undefined;
    const merged = [...existing.map((e) => ({ text: e, src: '' })), ...fresh.map((l) => ({ text: l.trim(), src: o.taskIds.join(',') }))].slice(-MAX_LESSONS);
    const head = base.includes(LESSON_HEAD) ? base.slice(0, base.indexOf(LESSON_HEAD)).trimEnd() : base.trimEnd();
    const text = `${head}\n\n${LESSON_HEAD}\n\n${MARK}\n${merged.map((m) => `- ${m.text}${m.src ? `（来源：${m.src}）` : ''}`).join('\n')}\n`;
    const ver = this.addVersion(name, { text, source: 'reflection', reason: o.reason, status: 'trial', evidence: { taskIds: o.taskIds, lessons: fresh }, parent: s.stable });
    const s2 = this.state(name) as SkillState;
    s2.active = ver.v;
    s2.trial = { v: ver.v, runsLeft: TRIAL_RUNS, baseline: { firstPassRate: o.baseline.runs ? o.baseline.firstPass / o.baseline.runs : 0, avgRepairs: o.baseline.avgRepairs, runs: o.baseline.runs } };
    this.save(s2);
    this.materialize(name, ver.v);
    return ver;
  }

  /** 试用版每跑完一次任务调用一次：失败立刻回退，跑满后按基线判定 */
  settleTrial(name: string, v: number, run: { ok: boolean; firstPass: boolean; repairs: number }, trialStats: () => SkillRunStat): { decision: 'continue' | 'promoted' | 'rolled-back'; reason: string } | undefined {
    const s = this.state(name);
    if (!s?.trial || s.trial.v !== v) return undefined;
    if (!run.ok) return { decision: 'rolled-back', reason: this.rollback(name, `试用版 v${v} 的任务检查未通过，自动回退到 v${s.stable}`) };
    s.trial.runsLeft -= 1;
    this.save(s);
    if (s.trial.runsLeft > 0) return { decision: 'continue', reason: `试用中，还需 ${s.trial.runsLeft} 次` };
    const t = trialStats();
    const b = s.trial.baseline;
    const fp = t.runs ? t.firstPass / t.runs : 0;
    if (fp + 1e-9 >= b.firstPassRate && t.avgRepairs <= b.avgRepairs + 0.5) {
      return { decision: 'promoted', reason: this.promote(name, v, `试用 ${t.runs} 次：首次通过率 ${(fp * 100).toFixed(0)}%（基线 ${(b.firstPassRate * 100).toFixed(0)}%），平均修复 ${t.avgRepairs.toFixed(1)} 轮（基线 ${b.avgRepairs.toFixed(1)}）`) };
    }
    return { decision: 'rolled-back', reason: this.rollback(name, `试用版不如基线：首次通过率 ${(fp * 100).toFixed(0)}% vs ${(b.firstPassRate * 100).toFixed(0)}%，平均修复 ${t.avgRepairs.toFixed(1)} vs ${b.avgRepairs.toFixed(1)}`) };
  }

  promote(name: string, v: number, note = '用户手动转正'): string {
    const s = this.state(name);
    if (!s) throw new Error(`未找到技能 ${name}`);
    const ver = s.versions.find((x) => x.v === v);
    if (!ver) throw new Error(`${name} 没有 v${v}`);
    for (const x of s.versions) if (x.status === 'stable' && x.v !== v) x.status = 'retired';
    ver.status = 'stable';
    ver.note = note;
    s.active = v;
    s.stable = v;
    delete s.trial;
    this.save(s);
    this.materialize(name, v);
    return note;
  }

  rollback(name: string, note = '用户手动回退', to?: number): string {
    const s = this.state(name);
    if (!s) throw new Error(`未找到技能 ${name}`);
    const cur = s.versions.find((x) => x.v === s.active);
    const target = to ?? (s.trial ? s.stable : (cur?.parent ?? s.stable));
    if (!s.versions.some((x) => x.v === target)) throw new Error(`${name} 没有 v${target}`);
    if (cur && cur.v !== target) {
      cur.status = 'rolled-back';
      cur.note = note;
    }
    const t = s.versions.find((x) => x.v === target) as SkillVersion;
    t.status = 'stable';
    s.active = target;
    s.stable = target;
    delete s.trial;
    this.save(s);
    this.materialize(name, target);
    return note;
  }

  pin(name: string, v: number | undefined): void {
    const s = this.state(name);
    if (!s) throw new Error(`未找到技能 ${name}`);
    if (v === undefined) delete s.pinned;
    else {
      if (!s.versions.some((x) => x.v === v)) throw new Error(`${name} 没有 v${v}`);
      s.pinned = v;
      s.active = v;
      delete s.trial;
      this.materialize(name, v);
    }
    this.save(s);
  }

  /** 行级差异（展示用） */
  diff(name: string, a: number, b: number): { op: ' ' | '+' | '-'; line: string }[] {
    const la = readFileSync(join(this.versionDir(name, a), 'SKILL.md'), 'utf8').split('\n');
    const lb = readFileSync(join(this.versionDir(name, b), 'SKILL.md'), 'utf8').split('\n');
    const n = la.length;
    const m = lb.length;
    const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) (dp[i] as number[])[j] = la[i] === lb[j] ? ((dp[i + 1] as number[])[j + 1] as number) + 1 : Math.max((dp[i + 1] as number[])[j] as number, (dp[i] as number[])[j + 1] as number);
    const out: { op: ' ' | '+' | '-'; line: string }[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (la[i] === lb[j]) {
        out.push({ op: ' ', line: la[i] as string });
        i += 1;
        j += 1;
      } else if (((dp[i + 1] as number[])[j] as number) >= ((dp[i] as number[])[j + 1] as number)) out.push({ op: '-', line: la[i++] as string });
      else out.push({ op: '+', line: lb[j++] as string });
    }
    while (i < n) out.push({ op: '-', line: la[i++] as string });
    while (j < m) out.push({ op: '+', line: lb[j++] as string });
    return out;
  }

  /**
   * 选择依据（可解释）：触发词与请求 / 输入文件扩展名的命中、描述相似度、依赖是否可用、历史成功率。
   * 返回排序后的候选，由规划步骤（模型）在前几名里做最终选择。
   */
  rank(request: string, files: readonly string[], stats: (name: string) => SkillRunStat): { name: string; score: number; why: string; missing: string[] }[] {
    const q = grams(`${request} ${files.join(' ')}`);
    const lower = `${request} ${files.join(' ')}`.toLowerCase();
    return this.all()
      .map(({ manifest: m }) => {
        const trig = m.triggers.filter((t) => lower.includes(t.toLowerCase()));
        const sim = similarity(q, grams(`${m.title} ${m.description} ${m.triggers.join(' ')}`));
        const missing = m.requires.filter((r) => !hasCommand(r));
        const st = stats(m.name);
        const rate = st.runs >= 2 ? st.ok / st.runs : 0.8;
        const score = (Math.min(trig.length, 3) * 0.25 + sim.score) * (missing.length ? 0.3 : 1) * (0.7 + 0.3 * rate);
        const why = [trig.length ? `触发词：${trig.join('、')}` : '', sim.hits.length ? `描述相近：${sim.hits.slice(0, 4).join(' ')}` : '', st.runs ? `历史 ${st.ok}/${st.runs} 成功` : '', missing.length ? `缺少依赖：${missing.join('、')}` : '']
          .filter(Boolean)
          .join('；');
        return { name: m.name, score, why, missing };
      })
      .filter((x) => x.score > 0.05)
      .sort((a, b) => b.score - a.score);
  }
}
