/**
 * 基于 Markdown + frontmatter 的声明式扩展（与 Claude Code 生态保持同构，便于直接复用）：
 *   - Skills：   <dir>/skills/<name>/SKILL.md          渐进式披露：系统提示只放 name+description，按需用 skill 工具加载全文
 *   - Agents：   <dir>/agents/<name>.md                子 Agent：frontmatter 定义 tools / model，正文为系统提示
 *   - Commands： <dir>/commands/<name>.md              斜杠命令：正文为提示模板，$ARGUMENTS 替换为参数
 *   - Teams：    <dir>/teams/<name>.md                 专家团：frontmatter 定义 members（引用 agents）
 * 搜索目录：项目 .crab/ 与 .claude/（兼容）→ 用户 ~/.crab/
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface MdDef {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly meta: Record<string, unknown>;
  readonly file: string;
  readonly scope: 'project' | 'user' | 'builtin';
}

/** 极简 YAML frontmatter 解析：支持 key: value、key: [a, b]、以及 "- item" 列表与一层嵌套对象列表。 */
export function parseFrontmatter(text: string): { meta: Record<string, unknown>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, unknown> = {};
  const lines = (m[1] ?? '').split(/\r?\n/);
  let listKey: string | null = null;
  let currentObj: Record<string, unknown> | null = null;
  const scalar = (v: string): unknown => {
    const t = v.trim();
    if (t === '') return '';
    if (t === 'true' || t === 'false') return t === 'true';
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    if (t.startsWith('[') && t.endsWith(']')) {
      return t
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    }
    return t.replace(/^["']|["']$/g, '');
  };
  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const item = /^\s*-\s+(.*)$/.exec(raw);
    if (item && listKey) {
      const content = item[1] ?? '';
      const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(content);
      const arr = meta[listKey] as unknown[];
      if (kv) {
        currentObj = { [kv[1] ?? '']: scalar(kv[2] ?? '') };
        arr.push(currentObj);
      } else {
        currentObj = null;
        arr.push(scalar(content));
      }
      continue;
    }
    const nested = /^\s{2,}([A-Za-z0-9_-]+):\s*(.*)$/.exec(raw);
    if (nested && currentObj) {
      currentObj[nested[1] ?? ''] = scalar(nested[2] ?? '');
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(raw);
    if (kv) {
      const key = kv[1] ?? '';
      const value = kv[2] ?? '';
      currentObj = null;
      if (value.trim() === '') {
        meta[key] = [];
        listKey = key;
      } else {
        meta[key] = scalar(value);
        listKey = null;
      }
    }
  }
  return { meta, body: (m[2] ?? '').trim() };
}

/** 仓库内置的技能 / 专家团 / Agent 定义（skills/、teams/、agents/） */
export const BUILTIN_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export function searchRoots(projectDir: string, userHome: string): { dir: string; scope: 'project' | 'user' | 'builtin' }[] {
  return [
    { dir: join(projectDir, '.crab'), scope: 'project' as const },
    { dir: join(projectDir, '.claude'), scope: 'project' as const },
    { dir: userHome, scope: 'user' as const },
    { dir: BUILTIN_ROOT, scope: 'builtin' as const },
  ].filter((r) => existsSync(r.dir));
}

export function loadDefs(kind: 'skills' | 'agents' | 'commands' | 'teams', projectDir: string, userHome: string): MdDef[] {
  const seen = new Map<string, MdDef>();
  for (const root of searchRoots(projectDir, userHome)) {
    const dir = join(root.dir, kind);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      let file = join(dir, entry);
      if (kind === 'skills') {
        if (!statSync(file).isDirectory()) continue;
        file = join(file, 'SKILL.md');
        if (!existsSync(file)) continue;
      } else if (!entry.endsWith('.md')) continue;
      const { meta, body } = parseFrontmatter(readFileSync(file, 'utf8'));
      const name = String(meta.name ?? (kind === 'skills' ? entry : basename(entry, '.md')));
      if (seen.has(name)) continue; // 项目级优先
      seen.set(name, { name, description: String(meta.description ?? body.split('\n')[0] ?? ''), body, meta, file, scope: root.scope });
    }
  }
  return [...seen.values()];
}

/**
 * 项目指令文件（AGENTS.md / CRAB.md / CLAUDE.md），从 cwd 逐级向上直到 git 根，再加用户级 ~/.crab/CRAB.md。
 * 越靠近 cwd 越靠后（优先级越高）。
 */
export function loadInstructions(cwd: string, userHome: string): { file: string; content: string }[] {
  const names = ['AGENTS.md', 'CRAB.md', 'CLAUDE.md'];
  const found: { file: string; content: string }[] = [];
  let dir = cwd;
  const chain: string[] = [];
  for (let i = 0; i < 8; i += 1) {
    chain.push(dir);
    if (existsSync(join(dir, '.git'))) break;
    const parent = join(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  for (const d of chain.reverse()) {
    for (const n of names) {
      const f = join(d, n);
      if (existsSync(f)) found.push({ file: f, content: readFileSync(f, 'utf8').slice(0, 40_000) });
    }
  }
  const user = join(userHome, 'CRAB.md');
  if (existsSync(user)) found.unshift({ file: user, content: readFileSync(user, 'utf8').slice(0, 20_000) });
  return found;
}
