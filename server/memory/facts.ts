/**
 * 长期记忆（语义记忆）：用户的偏好、项目约定、环境事实、从任务中验证过的经验。
 *
 * 与工作痕迹（memories 表，海量、自动采集、只追加）不同，这里每条都是“会影响后续行为”的结论，所以：
 * - 写入有来源（用户原话 / 纠正 / 复盘）、置信度和证据（任务、会话、事件序号）；
 * - 写入时先找同范围的相近条目，判定 重复（强化）/ 更新或冲突（新条目取代旧条目，旧条目保留在版本链）/ 无关；
 * - 状态机：pending（待确认）→ active → superseded / expired / deleted；删除是软删除，可恢复；
 * - 每次被召回、被应用、在成功或失败的任务里出现都记账，长期无效的经验自动降级为 pending，避免把一次错误固化；
 * - 所有变化写 fact_log，可追溯；用户可查看、修改（产生新版本）、删除。
 */
import type { DatabaseSync } from 'node:sqlite';
import type { ChatModel } from '../agent/types.ts';
import { askJson, grams, similarity } from '../task/llm.ts';

export type FactKind = 'preference' | 'convention' | 'fact' | 'lesson';
export type FactStatus = 'active' | 'pending' | 'superseded' | 'expired' | 'deleted';
export type FactSource = 'user' | 'correction' | 'reflection' | 'edit' | 'import';

export interface Fact {
  readonly id: number;
  readonly kind: FactKind;
  /** global | project:<名称> | skill:<名称> | env */
  readonly scope: string;
  readonly subject: string;
  readonly content: string;
  readonly status: FactStatus;
  readonly confidence: number;
  readonly source: FactSource;
  readonly evidence: { taskId?: string; sessionId?: string; quote?: string; events?: number[]; note?: string };
  readonly supersedes?: number;
  readonly supersededBy?: number;
  readonly validUntil?: number;
  readonly useCount: number;
  readonly successCount: number;
  readonly failCount: number;
  /** 用户把同一件事说了第几遍（重复纠错次数的来源） */
  readonly repeatCount: number;
  readonly lastUsed?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface FactInput {
  readonly kind: FactKind;
  readonly scope: string;
  readonly subject: string;
  readonly content: string;
  readonly source: FactSource;
  readonly confidence?: number;
  readonly status?: 'active' | 'pending';
  readonly evidence?: Fact['evidence'];
  readonly validUntil?: number;
}

export interface WriteOutcome {
  readonly action: 'created' | 'reinforced' | 'superseded' | 'pending';
  readonly fact: Fact;
  /** 被取代 / 被强化的旧条目 */
  readonly previous?: Fact;
  readonly reason: string;
}

export interface RecallHit {
  readonly fact: Fact;
  readonly score: number;
  /** 为什么召回：命中的词、范围匹配、模型给出的理由 */
  readonly why: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS facts (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  scope TEXT NOT NULL,
  subject TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL,
  confidence REAL NOT NULL,
  source TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '{}',
  supersedes INTEGER,
  superseded_by INTEGER,
  valid_until INTEGER,
  use_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  fail_count INTEGER NOT NULL DEFAULT 0,
  repeat_count INTEGER NOT NULL DEFAULT 0,
  last_used INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_facts_status ON facts(status, scope);
CREATE TABLE IF NOT EXISTS fact_log (
  id INTEGER PRIMARY KEY,
  fact_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_fact_log ON fact_log(fact_id, ts);
`;

function row(r: any): Fact {
  return {
    id: Number(r.id),
    kind: r.kind,
    scope: String(r.scope),
    subject: String(r.subject),
    content: String(r.content),
    status: r.status,
    confidence: Number(r.confidence),
    source: r.source,
    evidence: JSON.parse(String(r.evidence || '{}')),
    ...(r.supersedes ? { supersedes: Number(r.supersedes) } : {}),
    ...(r.superseded_by ? { supersededBy: Number(r.superseded_by) } : {}),
    ...(r.valid_until ? { validUntil: Number(r.valid_until) } : {}),
    useCount: Number(r.use_count),
    successCount: Number(r.success_count),
    failCount: Number(r.fail_count),
    repeatCount: Number(r.repeat_count),
    ...(r.last_used ? { lastUsed: Number(r.last_used) } : {}),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

const SOURCE_CONFIDENCE: Record<FactSource, number> = { user: 0.9, correction: 0.95, edit: 1, import: 0.7, reflection: 0.6 };
const STALE_MS = 120 * 86_400_000;

const squash = (s: string) => s.toLowerCase().replace(/[\s「」“”"'《》_-]+/g, '');

export function normalizeScope(scope: string | undefined): string {
  const s = (scope ?? '').trim();
  if (!s || s === 'global') return 'global';
  if (s === 'env' || /^(project|skill):.+/.test(s)) return s;
  return `project:${s}`;
}

export class FactStore {
  readonly db: DatabaseSync;
  /** 冲突判定与检索重排用的小模型；未配置时走确定性规则 */
  judge: (() => ChatModel | undefined) | undefined;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(SCHEMA);
  }

  private log(factId: number, action: string, actor: string, detail: Record<string, unknown> = {}): void {
    this.db.prepare('INSERT INTO fact_log(fact_id, ts, action, actor, detail) VALUES (?, ?, ?, ?, ?)').run(factId, Date.now(), action, actor, JSON.stringify(detail));
  }

  get(id: number): Fact | undefined {
    const r = this.db.prepare('SELECT * FROM facts WHERE id = ?').get(id);
    return r ? row(r) : undefined;
  }

  /** 过期清扫：valid_until 已过的条目转为 expired（读路径上惰性执行） */
  sweep(now = Date.now()): number {
    const ids = (this.db.prepare("SELECT id FROM facts WHERE status = 'active' AND valid_until IS NOT NULL AND valid_until < ?").all(now) as any[]).map((r) => Number(r.id));
    for (const id of ids) {
      this.db.prepare("UPDATE facts SET status = 'expired', updated_at = ? WHERE id = ?").run(now, id);
      this.log(id, 'expired', 'system');
    }
    return ids.length;
  }

  list(opts: { status?: FactStatus | 'all'; scope?: string; kind?: FactKind; q?: string; limit?: number } = {}): Fact[] {
    this.sweep();
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (opts.status && opts.status !== 'all') {
      where.push('status = ?');
      params.push(opts.status);
    } else if (!opts.status) where.push("status IN ('active', 'pending')");
    if (opts.scope) {
      where.push('scope = ?');
      params.push(opts.scope);
    }
    if (opts.kind) {
      where.push('kind = ?');
      params.push(opts.kind);
    }
    if (opts.q) {
      where.push('(subject LIKE ? OR content LIKE ? OR scope LIKE ?)');
      params.push(`%${opts.q}%`, `%${opts.q}%`, `%${opts.q}%`);
    }
    const sql = `SELECT * FROM facts${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT ?`;
    params.push(opts.limit ?? 500);
    return (this.db.prepare(sql).all(...params) as any[]).map(row);
  }

  /** 版本链（从最早到最新）与审计日志 */
  history(id: number): { chain: Fact[]; log: { factId: number; ts: number; action: string; actor: string; detail: Record<string, unknown> }[] } {
    let first = this.get(id);
    const seen = new Set<number>();
    while (first?.supersedes && !seen.has(first.supersedes)) {
      seen.add(first.id);
      first = this.get(first.supersedes);
    }
    const chain: Fact[] = [];
    let cur = first;
    while (cur && chain.length < 50) {
      chain.push(cur);
      cur = cur.supersededBy ? this.get(cur.supersededBy) : undefined;
    }
    const ids = chain.map((f) => f.id);
    const log = ids.length
      ? (this.db.prepare(`SELECT * FROM fact_log WHERE fact_id IN (${ids.map(() => '?').join(',')}) ORDER BY ts, id`).all(...ids) as any[]).map((r) => ({
          factId: Number(r.fact_id),
          ts: Number(r.ts),
          action: String(r.action),
          actor: String(r.actor),
          detail: JSON.parse(String(r.detail || '{}')),
        }))
      : [];
    return { chain, log };
  }

  private insert(input: FactInput, extra: { supersedes?: number; status: FactStatus; confidence: number }): Fact {
    const now = Date.now();
    const r = this.db
      .prepare('INSERT INTO facts(kind, scope, subject, content, status, confidence, source, evidence, supersedes, valid_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.kind, input.scope, input.subject.slice(0, 120), input.content.slice(0, 2000), extra.status, extra.confidence, input.source, JSON.stringify(input.evidence ?? {}), extra.supersedes ?? null, input.validUntil ?? null, now, now);
    const fact = this.get(Number(r.lastInsertRowid)) as Fact;
    this.log(fact.id, 'created', input.source, { status: fact.status, ...(extra.supersedes ? { supersedes: extra.supersedes } : {}), ...(input.evidence?.taskId ? { taskId: input.evidence.taskId } : {}) });
    return fact;
  }

  /**
   * 项目名归一：同一项目在不同对话里会被叫成“Q4销售复盘”“Q4 销售复盘报告”…
   * 写入与检索前，把新名字映射到已有的项目范围（去空白标点后互相包含，或字符相似度 ≥ 0.6）。
   */
  canonicalProject(name: string): string {
    const n = squash(name);
    if (!n) return name;
    const existing = (this.db.prepare("SELECT scope, count(*) AS c FROM facts WHERE scope LIKE 'project:%' AND status IN ('active', 'pending') GROUP BY scope ORDER BY c DESC").all() as any[]).map((r) => String(r.scope).slice(8));
    const hit = existing.find((e) => this.sameProject(e, name));
    return hit ?? name;
  }

  sameProject(a: string, b: string): boolean {
    const x = squash(a);
    const y = squash(b);
    return x === y || (x.length >= 3 && y.includes(x)) || (y.length >= 3 && x.includes(y)) || similarity(grams(x), grams(y)).score >= 0.6;
  }

  canonicalScope(scope: string): string {
    return scope.startsWith('project:') ? `project:${this.canonicalProject(scope.slice(8))}` : scope;
  }

  /** 同范围内相近的有效条目（按主题 + 内容相似度） */
  similar(input: Pick<FactInput, 'scope' | 'subject' | 'content'>, limit = 4): { fact: Fact; score: number }[] {
    const q = grams(`${input.subject} ${input.content}`);
    const subj = grams(input.subject);
    return (this.db.prepare("SELECT * FROM facts WHERE status IN ('active', 'pending') AND scope = ?").all(input.scope) as any[])
      .map(row)
      .map((f) => {
        const s1 = similarity(subj, grams(f.subject)).score;
        const s2 = similarity(q, grams(`${f.subject} ${f.content}`)).score;
        return { fact: f, score: Math.max(s1 * 0.9, s2) };
      })
      .filter((x) => x.score >= 0.35)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  /**
   * 写入：先判定与已有条目的关系。
   * - duplicate：同一件事又说了一遍 → 强化（置信度上升，repeat_count+1，说明用户在重复纠正）
   * - update / conflict：同一主题的新说法 → 新条目取代旧条目（旧条目 superseded，版本链可回看）
   * - unrelated：直接新增
   * 复盘得到的经验若与“用户亲口说的”冲突，不覆盖，只记为 pending 待确认。
   */
  async write(input: FactInput, opts: { actor?: string; signal?: AbortSignal } = {}): Promise<WriteOutcome> {
    const scope = this.canonicalScope(normalizeScope(input.scope));
    const data: FactInput = { ...input, scope };
    const status: FactStatus = input.status ?? (input.source === 'reflection' ? 'pending' : 'active');
    const confidence = input.confidence ?? SOURCE_CONFIDENCE[input.source];
    const near = this.similar(data);
    if (!near.length) return { action: status === 'pending' ? 'pending' : 'created', fact: this.insert(data, { status, confidence }), reason: '没有相近的已有记忆' };

    const relation = await this.relate(data, near.map((n) => n.fact), opts.signal);
    const target = near.find((n) => n.fact.id === relation.id)?.fact ?? near[0]?.fact;
    if (!target || relation.kind === 'unrelated') return { action: status === 'pending' ? 'pending' : 'created', fact: this.insert(data, { status, confidence }), reason: relation.reason };

    const now = Date.now();
    if (relation.kind === 'duplicate') {
      const conf = Math.min(1, Math.max(target.confidence, confidence) + 0.05);
      // 复盘经验被另一次独立任务再次得出，或被用户再次确认 → 从 pending 升为 active
      const promote = target.status === 'pending' && (input.source !== 'reflection' || target.evidence.taskId !== input.evidence?.taskId);
      this.db
        .prepare('UPDATE facts SET confidence = ?, repeat_count = repeat_count + ?, status = ?, updated_at = ? WHERE id = ?')
        .run(conf, input.source === 'reflection' ? 0 : 1, promote ? 'active' : target.status, now, target.id);
      this.log(target.id, 'reinforced', opts.actor ?? input.source, { reason: relation.reason, ...(input.evidence?.taskId ? { taskId: input.evidence.taskId } : {}), ...(promote ? { promoted: true } : {}) });
      return { action: 'reinforced', fact: this.get(target.id) as Fact, previous: target, reason: relation.reason };
    }

    // 更新 / 冲突
    const protectedOld = input.source === 'reflection' && (target.source === 'user' || target.source === 'correction' || target.source === 'edit');
    if (protectedOld) {
      const fact = this.insert(data, { status: 'pending', confidence: Math.min(confidence, 0.5) });
      this.log(fact.id, 'conflict', 'system', { with: target.id, reason: `与用户明确说过的记忆冲突，待确认：${relation.reason}` });
      return { action: 'pending', fact, previous: target, reason: `与 #${target.id}（用户明确说过）冲突，记为待确认` };
    }
    const fact = this.insert(data, { status, confidence, supersedes: target.id });
    this.db.prepare("UPDATE facts SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?").run(fact.id, now, target.id);
    this.db.prepare('UPDATE facts SET repeat_count = ? WHERE id = ?').run(target.repeatCount + (input.source === 'correction' ? 1 : 0), fact.id);
    this.log(target.id, 'superseded', opts.actor ?? input.source, { by: fact.id, reason: relation.reason });
    return { action: 'superseded', fact: this.get(fact.id) as Fact, previous: target, reason: relation.reason };
  }

  private async relate(input: FactInput, near: readonly Fact[], signal?: AbortSignal): Promise<{ kind: 'duplicate' | 'update' | 'conflict' | 'unrelated'; id?: number; reason: string }> {
    const model = this.judge?.();
    const res = await askJson<{ relation?: string; id?: number; reason?: string }>(
      model,
      '你在维护用户的长期记忆。判断“新记忆”和若干“已有记忆”的关系：duplicate（说的是同一件事，结论一致）、update（同一主题，新说法细化或改变了旧说法）、conflict（同一主题，结论相互矛盾）、unrelated（主题不同）。只针对最相关的一条给出结论。输出 {"relation": "...", "id": 已有记忆编号或null, "reason": "一句话"}',
      `新记忆：[${input.scope}] ${input.subject}：${input.content}\n\n已有记忆：\n${near.map((f) => `#${f.id} [${f.scope}] ${f.subject}：${f.content}`).join('\n')}`,
      { ...(signal ? { signal } : {}), maxTokens: 400 },
    );
    const kind = res?.relation;
    if (kind === 'duplicate' || kind === 'update' || kind === 'conflict' || kind === 'unrelated') {
      return { kind, ...(typeof res?.id === 'number' ? { id: res.id } : {}), reason: String(res?.reason ?? '') };
    }
    // 兜底：主题高度相似时内容相同算重复，不同算更新
    const top = near[0] as Fact;
    if (similarity(grams(input.subject), grams(top.subject)).score >= 0.6) {
      const same = similarity(grams(input.content), grams(top.content)).score >= 0.8;
      return { kind: same ? 'duplicate' : 'update', id: top.id, reason: same ? '主题与内容都相同（规则判定）' : '同一主题的新说法（规则判定）' };
    }
    return { kind: 'unrelated', reason: '主题不同（规则判定）' };
  }

  /**
   * 召回：先用二元组相似度在有效条目里粗排（可解释），再按范围、置信度、新鲜度、历史效果加权；
   * 有模型时做一次重排，过滤掉“看起来像但其实无关”的条目，并给出应用方式。
   */
  async recall(query: string, opts: { project?: string; skill?: string; limit?: number; signal?: AbortSignal } = {}): Promise<RecallHit[]> {
    this.sweep();
    const q = grams(query);
    const now = Date.now();
    const scopes = new Set(['global', 'env', ...(opts.project ? [`project:${this.canonicalProject(opts.project)}`] : []), ...(opts.skill ? [`skill:${opts.skill}`] : [])]);
    const all = (this.db.prepare("SELECT * FROM facts WHERE status = 'active'").all() as any[]).map(row);
    const scored = all
      .map((f) => {
        const sim = similarity(q, grams(`${f.scope.replace(/^\w+:/, '')} ${f.subject} ${f.content}`));
        const inScope = scopes.has(f.scope);
        const projectScoped = f.scope.startsWith('project:') && Boolean(opts.project) && (scopes.has(f.scope) || this.sameProject(f.scope.slice(8), opts.project as string));
        // 项目名直接出现在请求里也算命中范围
        const projectNamed = f.scope.startsWith('project:') && squash(query).includes(squash(f.scope.slice(8)));
        const skillScoped = f.scope.startsWith('skill:') && opts.skill === f.scope.slice(6);
        let score = sim.score;
        if (projectNamed || projectScoped) score += 0.35;
        if (skillScoped) score += 0.3;
        if (f.scope === 'env' && f.kind === 'lesson') score += 0.1;
        score *= 0.6 + 0.4 * f.confidence;
        const effect = f.successCount + f.failCount >= 2 ? f.successCount / (f.successCount + f.failCount) : 0.7;
        score *= 0.7 + 0.3 * effect;
        if (now - (f.lastUsed ?? f.updatedAt) > STALE_MS) score *= 0.6;
        const why = [projectNamed ? `请求提到项目「${f.scope.slice(8)}」` : projectScoped ? `属于本任务的项目「${f.scope.slice(8)}」` : '', skillScoped ? `所选技能 ${opts.skill} 的经验` : '', sim.hits.length ? `命中：${sim.hits.slice(0, 6).join(' ')}` : ''].filter(Boolean).join('；');
        return { fact: f, score, why, relevant: inScope || projectNamed || sim.score >= 0.12 };
      })
      .filter((x) => x.relevant && x.score >= 0.12)
      .sort((a, b) => b.score - a.score)
      .slice(0, 14);
    if (!scored.length) return [];

    const model = this.judge?.();
    const picked = await askJson<{ use?: { id: number; how: string }[] }>(
      model,
      '从候选记忆里挑出“对完成当前请求确实有用”的条目（约定、偏好、环境限制、经验），排除只是字面相似的。对每条说明在本次任务中如何应用（一句话）。输出 {"use": [{"id": 编号, "how": "..."}]}',
      `请求：${query}\n${opts.skill ? `所选技能：${opts.skill}\n` : ''}\n候选：\n${scored.map((s) => `#${s.fact.id} [${s.fact.scope}/${s.fact.kind}] ${s.fact.subject}：${s.fact.content}`).join('\n')}`,
      { ...(opts.signal ? { signal: opts.signal } : {}), maxTokens: 800 },
    );
    // 本项目的约定 / 偏好是必须遵守的规则，不交给模型做相关性取舍（模型曾把“销售排名只放前 5”判为与渠道分析无关）
    const binding = scored.filter((s) => (s.fact.kind === 'convention' || s.fact.kind === 'preference') && s.fact.scope.startsWith('project:') && opts.project && this.sameProject(s.fact.scope.slice(8), opts.project));
    let hits: RecallHit[];
    if (picked?.use && Array.isArray(picked.use)) {
      const how = new Map(picked.use.filter((u) => u && typeof u.id === 'number').map((u) => [u.id, String(u.how ?? '')]));
      hits = scored.filter((s) => how.has(s.fact.id)).map((s) => ({ fact: s.fact, score: s.score, why: [s.why, how.get(s.fact.id) ? `应用：${how.get(s.fact.id)}` : ''].filter(Boolean).join('；') }));
    } else {
      hits = scored.filter((s) => s.score >= 0.25).map((s) => ({ fact: s.fact, score: s.score, why: s.why }));
    }
    for (const b of binding) if (!hits.some((h) => h.fact.id === b.fact.id)) hits.push({ fact: b.fact, score: b.score, why: `本项目约定，始终适用${b.why ? `；${b.why}` : ''}` });
    hits = hits.slice(0, Math.max(opts.limit ?? 8, binding.length));
    for (const h of hits) {
      this.db.prepare('UPDATE facts SET use_count = use_count + 1, last_used = ? WHERE id = ?').run(now, h.fact.id);
    }
    return hits;
  }

  /** 任务结束后给用到的记忆记账；复盘经验连续无效时降级，避免把错误固化 */
  settle(ids: readonly number[], ok: boolean, taskId: string): void {
    for (const id of ids) {
      this.db.prepare(`UPDATE facts SET ${ok ? 'success_count' : 'fail_count'} = ${ok ? 'success_count' : 'fail_count'} + 1 WHERE id = ?`).run(id);
      const f = this.get(id);
      if (f && f.source === 'reflection' && f.status === 'active' && f.failCount >= 2 && f.failCount > f.successCount) {
        this.db.prepare("UPDATE facts SET status = 'pending', updated_at = ? WHERE id = ?").run(Date.now(), id);
        this.log(id, 'demoted', 'system', { reason: `用到它的任务失败 ${f.failCount} 次、成功 ${f.successCount} 次`, taskId });
      }
    }
  }

  /** 用户修改：产生新版本（source=edit），旧版本保留在链上 */
  edit(id: number, patch: { content?: string; subject?: string; scope?: string; kind?: FactKind; validUntil?: number | null }): Fact {
    const old = this.get(id);
    if (!old) throw new Error(`记忆 #${id} 不存在`);
    const fact = this.insert(
      {
        kind: patch.kind ?? old.kind,
        scope: normalizeScope(patch.scope ?? old.scope),
        subject: patch.subject ?? old.subject,
        content: patch.content ?? old.content,
        source: 'edit',
        evidence: { ...old.evidence, note: `用户修改自 #${old.id}` },
        ...(patch.validUntil === null ? {} : patch.validUntil !== undefined ? { validUntil: patch.validUntil } : old.validUntil ? { validUntil: old.validUntil } : {}),
      },
      { status: 'active', confidence: 1, supersedes: old.id },
    );
    this.db.prepare("UPDATE facts SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?").run(fact.id, Date.now(), old.id);
    this.log(old.id, 'superseded', 'user', { by: fact.id, reason: '用户修改' });
    return fact;
  }

  setStatus(id: number, status: 'active' | 'deleted' | 'pending', actor = 'user', reason = ''): Fact {
    const f = this.get(id);
    if (!f) throw new Error(`记忆 #${id} 不存在`);
    this.db.prepare('UPDATE facts SET status = ?, confidence = ?, updated_at = ? WHERE id = ?').run(status, status === 'active' && actor === 'user' ? Math.max(f.confidence, 0.9) : f.confidence, Date.now(), id);
    this.log(id, status === 'deleted' ? 'deleted' : status === 'active' ? (f.status === 'deleted' ? 'restored' : 'confirmed') : 'demoted', actor, reason ? { reason } : {});
    return this.get(id) as Fact;
  }

  /** 回退到版本链上的某个旧版本：旧版本重新生效，当前版本被标为 superseded */
  revert(id: number): Fact {
    const target = this.get(id);
    if (!target) throw new Error(`记忆 #${id} 不存在`);
    const { chain } = this.history(id);
    for (const f of chain) {
      if (f.id !== id && f.status === 'active') {
        this.db.prepare("UPDATE facts SET status = 'superseded', updated_at = ? WHERE id = ?").run(Date.now(), f.id);
        this.log(f.id, 'superseded', 'user', { reason: `回退到 #${id}` });
      }
    }
    this.db.prepare("UPDATE facts SET status = 'active', updated_at = ? WHERE id = ?").run(Date.now(), id);
    this.log(id, 'reverted', 'user');
    return this.get(id) as Fact;
  }

  stats(): { active: number; pending: number; superseded: number; deleted: number; byKind: Record<string, number>; repeats: number } {
    const by = (sql: string) => Number((this.db.prepare(sql).get() as any).c);
    const byKind: Record<string, number> = {};
    for (const r of this.db.prepare("SELECT kind, count(*) AS c FROM facts WHERE status = 'active' GROUP BY kind").all() as any[]) byKind[r.kind] = Number(r.c);
    return {
      active: by("SELECT count(*) AS c FROM facts WHERE status = 'active'"),
      pending: by("SELECT count(*) AS c FROM facts WHERE status = 'pending'"),
      superseded: by("SELECT count(*) AS c FROM facts WHERE status = 'superseded'"),
      deleted: by("SELECT count(*) AS c FROM facts WHERE status = 'deleted'"),
      byKind,
      repeats: by('SELECT coalesce(sum(repeat_count), 0) AS c FROM facts'),
    };
  }
}
