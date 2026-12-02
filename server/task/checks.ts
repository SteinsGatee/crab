/**
 * 产物检查：规则为主、模型评审为辅（模型评审会犯错，见 docs/tech/2026-12-02-rsi.md）。
 * 检查来源：技能清单的 checks、计划里的交付物、由记忆约定派生的检查（例如文件命名规则）。
 * 所有检查只读 /workspace/artifacts，command 类检查在沙箱里执行。
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import type { Workspace } from '../sandbox/sandbox.ts';
import type { ArtifactInfo, CheckResult, CheckSpec } from './model.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.htm': 'text/html',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.py': 'text/x-python',
  '.js': 'text/javascript',
  '.ts': 'text/typescript',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
};

/** 规划器常把正则写成 JS 字面量形式（/万元/i），去掉包裹的斜杠，flags 合并 */
export function toRegExp(src: unknown, flags: unknown = 'i'): RegExp {
  const s = String(src ?? '');
  const lit = /^\/([\s\S]+)\/([a-z]*)$/.exec(s);
  const f = [...new Set(`${lit?.[2] ?? ''}${typeof flags === 'string' ? flags : ''}`.replace(/[^dgimsuy]/g, ''))].join('');
  return new RegExp(lit ? (lit[1] as string) : s, f);
}

export function mimeOf(path: string): string {
  return MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i] as string;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i += 1;
        if (glob[i + 1] === '/') i += 1;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end > i) {
        re += `(?:${glob.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|')})`;
        i = end;
      } else re += '\\{';
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

/** 扫描 /workspace/artifacts，返回带哈希的产物清单（交付与回放比对都用它） */
export function collectArtifacts(ws: Workspace): ArtifactInfo[] {
  const root = join(ws.hostDir, 'artifacts');
  if (!existsSync(root)) return [];
  const out: ArtifactInfo[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      if (e.startsWith('.') || e === '__pycache__' || e === 'node_modules') continue;
      const p = join(dir, e);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (out.length < 200) {
        out.push({ path: relative(root, p).split('\\').join('/'), size: st.size, sha256: createHash('sha256').update(readFileSync(p)).digest('hex'), mime: mimeOf(p), mtime: st.mtimeMs });
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function matchFiles(arts: readonly ArtifactInfo[], pattern: unknown): ArtifactInfo[] {
  const re = globToRegExp(typeof pattern === 'string' && pattern ? pattern.replace(/^\/?(workspace\/)?artifacts\//, '') : '**');
  return arts.filter((a) => re.test(a.path) || re.test(a.path.split('/').pop() ?? ''));
}

function text(ws: Workspace, a: ArtifactInfo): string {
  return readFileSync(join(ws.hostDir, 'artifacts', a.path), 'utf8');
}

/** 正则命中处前后各 24 字的片段（去掉标签），让人和仲裁者看到“到底命中了什么” */
export function snippets(src: string, re: RegExp, max = 4): string[] {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  const out: string[] = [];
  for (const m of src.matchAll(g)) {
    const i = m.index ?? 0;
    out.push(src.slice(Math.max(0, i - 24), i + m[0].length + 24).replace(/\s+/g, ' '));
    if (out.length >= max) break;
  }
  return out;
}

/** HTML → 正文文本（评审看内容，不看样式与 SVG 路径） */
export function htmlText(src: string): string {
  return src
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<(path|polyline|circle|rect|line)\b[^>]*>/gi, ' ')
    .replace(/<\/(p|div|h\d|li|tr|section|table|figure|figcaption)>/gi, '\n')
    .replace(/<(td|th)[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function htmlProblems(src: string): string[] {
  const p: string[] = [];
  if (!/<html[\s>]/i.test(src) && !/<body[\s>]/i.test(src) && !/<!doctype html/i.test(src)) p.push('不是完整的 HTML 文档');
  for (const tag of ['html', 'body', 'table', 'svg', 'script', 'style']) {
    const open = (src.match(new RegExp(`<${tag}[\\s>]`, 'gi')) ?? []).length;
    const close = (src.match(new RegExp(`</${tag}>`, 'gi')) ?? []).length;
    if (open !== close) p.push(`<${tag}> 开闭不匹配（${open}/${close}）`);
  }
  if (/\{\{\s*\w+\s*\}\}|\$\{[a-z_]+\}|TODO|PLACEHOLDER/.test(src)) p.push('残留模板占位符或 TODO');
  if (/\bNaN\b|\bundefined\b/.test(src.replace(/<script[\s\S]*?<\/script>/gi, ''))) p.push('正文中出现 NaN / undefined');
  return p;
}

function csvProblems(src: string, sep: string): string[] {
  const lines = src.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return ['少于 2 行'];
  const width = (lines[0] as string).split(sep).length;
  const bad = lines.findIndex((l) => l.split(sep).length !== width && !l.includes('"'));
  return bad > 0 ? [`第 ${bad + 1} 行列数与表头不一致`] : [];
}

export async function runChecks(ws: Workspace, specs: readonly (CheckSpec & { origin?: string })[], signal?: AbortSignal): Promise<CheckResult[]> {
  const arts = collectArtifacts(ws);
  const out: CheckResult[] = [];
  let n = 0;
  for (const s of specs) {
    n += 1;
    const id = `c${n}`;
    const kind = s.origin?.startsWith('memory') ? 'memory' : 'rule';
    const base = { id, kind, ...(s.origin ? { origin: s.origin } : {}) } as const;
    const files = matchFiles(arts, s.pattern);
    const label = typeof s.label === 'string' ? s.label : '';
    try {
      switch (s.type) {
        case 'artifact': {
          const min = typeof s.min === 'number' ? s.min : 1;
          out.push({ ...base, label: label || `产物存在：${String(s.pattern ?? '任意文件')}`, ok: files.length >= min, detail: files.length ? files.map((f) => f.path).join('、') : '没有找到匹配的产物' });
          break;
        }
        case 'nonempty': {
          const empty = files.filter((f) => f.size < (typeof s.min === 'number' ? s.min : 1));
          out.push({ ...base, label: label || `产物非空：${String(s.pattern ?? '*')}`, ok: files.length > 0 && !empty.length, detail: !files.length ? '没有匹配的产物' : empty.length ? `过小：${empty.map((f) => `${f.path}(${f.size}B)`).join('、')}` : files.map((f) => `${f.path} ${f.size}B`).join('、') });
          break;
        }
        case 'html': {
          const probs = files.flatMap((f) => htmlProblems(text(ws, f)).map((p) => `${f.path}：${p}`));
          out.push({ ...base, label: label || 'HTML 结构完整', ok: files.length > 0 && !probs.length, detail: !files.length ? '没有 HTML 产物' : probs.join('；') || '标签配对、无占位符' });
          break;
        }
        case 'json': {
          const bad = files.filter((f) => {
            try {
              JSON.parse(text(ws, f));
              return false;
            } catch {
              return true;
            }
          });
          out.push({ ...base, label: label || 'JSON 可解析', ok: files.length > 0 && !bad.length, detail: bad.length ? `无法解析：${bad.map((f) => f.path).join('、')}` : files.map((f) => f.path).join('、') || '没有 JSON 产物' });
          break;
        }
        case 'csv': {
          const probs = files.flatMap((f) => csvProblems(text(ws, f), f.path.endsWith('.tsv') ? '\t' : ',').map((p) => `${f.path}：${p}`));
          out.push({ ...base, label: label || '表格列数一致', ok: files.length > 0 && !probs.length, detail: probs.join('；') || files.map((f) => f.path).join('、') || '没有表格产物' });
          break;
        }
        case 'markdown': {
          const min = typeof s.min_headings === 'number' ? s.min_headings : 2;
          const weak = files.filter((f) => (text(ws, f).match(/^#{1,3}\s/gm) ?? []).length < min);
          out.push({ ...base, label: label || `Markdown 至少 ${min} 个标题`, ok: files.length > 0 && !weak.length, detail: weak.length ? `结构不足：${weak.map((f) => f.path).join('、')}` : files.map((f) => f.path).join('、') || '没有 Markdown 产物' });
          break;
        }
        case 'contains':
        case 'not_contains': {
          const neg = s.type === 'not_contains';
          // 不应包含：默认区分大小写（否则 None 会误中 CSS 的 display:none）
          const re = toRegExp(s.regex ?? '', s.flags ?? (neg ? '' : 'i'));
          const fail = files.filter((f) => re.test(text(ws, f)) === neg);
          const samples = neg ? fail.flatMap((f) => snippets(text(ws, f), re).map((x) => `${f.path}：…${x}…`)).slice(0, 6) : [];
          out.push({
            ...base,
            ...(samples.length ? { samples } : {}),
            label: label || `${neg ? '不应包含' : '应包含'}：/${String(s.regex)}/`,
            ok: files.length > 0 && !fail.length,
            detail: !files.length ? '没有匹配的产物' : fail.length ? `${neg ? '出现' : '缺少'}于：${fail.map((f) => f.path).join('、')}` : '全部满足',
          });
          break;
        }
        case 'filename': {
          const re = toRegExp(s.regex ?? '.*', s.flags ?? '');
          const bad = files.filter((f) => !re.test(f.path.split('/').pop() ?? ''));
          out.push({ ...base, label: label || `文件命名符合 /${String(s.regex)}/`, ok: files.length > 0 && !bad.length, detail: !files.length ? '没有匹配的产物' : bad.length ? `不符合：${bad.map((f) => f.path).join('、')}` : files.map((f) => f.path).join('、') });
          break;
        }
        case 'command': {
          const res = await ws.exec(String(s.command ?? 'true'), { timeoutMs: 60_000, ...(signal ? { signal } : {}) });
          out.push({ ...base, label: label || `命令通过：${String(s.command).slice(0, 60)}`, ok: res.exitCode === 0, detail: `exit ${res.exitCode}${res.stdout.trim() ? `；输出：${res.stdout.trim().slice(-300)}` : ''}${res.stderr.trim() ? `；错误：${res.stderr.trim().slice(-300)}` : ''}` });
          break;
        }
        default:
          out.push({ ...base, label: label || `未知检查 ${s.type}`, ok: true, detail: '未识别的检查类型，已跳过' });
      }
    } catch (error) {
      out.push({ ...base, label: label || s.type, ok: false, detail: `检查出错：${error instanceof Error ? error.message : String(error)}` });
    }
  }
  return out;
}
