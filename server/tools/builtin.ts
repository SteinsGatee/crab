/**
 * 内置工具插件（工具语义参考 Claude Code / Codex）：
 *   bash、read_file、write_file、edit_file、glob、grep、list_dir、web_fetch、todo_write、task、skill
 * 文件类工具通过沙箱 Workspace 的虚拟路径访问，越界即拒绝。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { AgentRuntime } from '../agent/runtime.ts';
import type { ToolDefinition } from '../agent/types.ts';
import type { Plugin } from '../core/kernel.ts';
import { globToRegExp } from '../agent/permissions.ts';

const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** 遍历目录（跳过常见大目录），最多 limit 个文件 */
function walk(root: string, limit = 20_000): string[] {
  const skip = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', '__pycache__', 'target', '.DS_Store']);
  const out: string[] = [];
  const stack = [root];
  while (stack.length && out.length < limit) {
    const dir = stack.pop() as string;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const e of entries) {
      if (skip.has(e)) continue;
      const full = join(dir, e);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) stack.push(full);
      else out.push(full);
    }
  }
  return out;
}

export function builtinTools(runtime: AgentRuntime): ToolDefinition[] {
  const ws = (sessionId: string) => runtime.workspace(sessionId);
  const todos = new Map<string, { content: string; status: string }[]>();

  return [
    {
      name: 'bash',
      description:
        '在沙箱中执行 bash 命令（真实 bash/python/node）。工作目录为 /workspace，cd 会在调用之间保留。默认禁止网络与写工作区外路径；需要越权时调用会失败，可请求用户批准后以 escalate=true 重试。',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的命令' },
          timeout_ms: { type: 'number', description: '超时毫秒，默认 120000，最大 600000' },
          escalate: { type: 'boolean', description: '请求以完全权限（含网络）运行，需要用户批准' },
          justification: { type: 'string', description: 'escalate 时说明原因' },
        },
        required: ['command'],
      },
      describe: (i) => str(i.command),
      async execute(input, ctx) {
        const command = str(input.command).trim();
        if (!command) return { text: 'command 不能为空', isError: true };
        let mode: 'danger-full-access' | undefined;
        if (input.escalate === true) {
          const ok = await ctx.approve({ tool: 'bash', summary: command, reason: `请求越权执行：${str(input.justification, '未说明原因')}` });
          if (!ok) return { text: '用户拒绝了越权执行', isError: true };
          mode = 'danger-full-access';
        }
        const res = await ws(ctx.sessionId).exec(command, {
          timeoutMs: Math.min(num(input.timeout_ms, 120_000), 600_000),
          signal: ctx.signal,
          onOutput: (c) => ctx.progress(c),
          ...(mode ? { mode, network: true } : {}),
        });
        const parts = [res.stdout.trimEnd(), res.stderr.trim() ? `[stderr]\n${res.stderr.trimEnd()}` : '', `[exit ${res.exitCode}${res.truncated ? '，输出已截断' : ''}]`];
        if (res.exitCode !== 0 && res.deniedHint && !mode) parts.push('提示：疑似被沙箱拦截（写工作区外 / 网络）。如确有必要，可设置 escalate=true 并说明原因。');
        return { text: parts.filter(Boolean).join('\n'), isError: res.exitCode !== 0 };
      },
    },
    {
      name: 'read_file',
      description: '读取文本文件，返回带行号内容。可用 offset/limit 分段读取大文件。路径为 /workspace 下或 /opt/skills 下。',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, offset: { type: 'number', description: '起始行（1 开始）' }, limit: { type: 'number', description: '行数，默认 2000' } },
        required: ['path'],
      },
      describe: (i) => str(i.path),
      async execute(input, ctx) {
        const buf = ws(ctx.sessionId).read(str(input.path));
        if (buf.includes(0)) return { text: `二进制文件（${buf.length} 字节），无法以文本读取`, isError: true };
        const lines = buf.toString('utf8').split('\n');
        const start = Math.max(1, num(input.offset, 1));
        const limit = Math.min(num(input.limit, 2000), 5000);
        const slice = lines.slice(start - 1, start - 1 + limit);
        const body = slice.map((l, i) => `${String(start + i).padStart(6)}\t${l.length > 2000 ? `${l.slice(0, 2000)}…` : l}`).join('\n');
        const more = start - 1 + limit < lines.length ? `\n…（共 ${lines.length} 行，可用 offset=${start + limit} 继续读取）` : '';
        return { text: body + more };
      },
    },
    {
      name: 'write_file',
      description: '创建或覆盖文件（自动创建父目录）。修改已有文件优先使用 edit_file。',
      parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
      describe: (i) => str(i.path),
      async execute(input, ctx) {
        const content = str(input.content);
        ws(ctx.sessionId).write(str(input.path), content);
        return { text: `已写入 ${str(input.path)}（${Buffer.byteLength(content)} 字节）` };
      },
    },
    {
      name: 'edit_file',
      description: '精确字符串替换。old_string 必须在文件中唯一出现（或设置 replace_all=true）；保持原有缩进。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } },
        required: ['path', 'old_string', 'new_string'],
      },
      describe: (i) => str(i.path),
      async execute(input, ctx) {
        const w = ws(ctx.sessionId);
        const path = str(input.path);
        const oldS = str(input.old_string);
        const newS = str(input.new_string);
        if (!oldS) return { text: 'old_string 不能为空', isError: true };
        const cur = w.read(path).toString('utf8');
        const count = cur.split(oldS).length - 1;
        if (count === 0) return { text: `在 ${path} 中未找到 old_string`, isError: true };
        if (count > 1 && input.replace_all !== true) return { text: `old_string 出现 ${count} 次，请提供更多上下文使其唯一，或设置 replace_all=true`, isError: true };
        w.write(path, input.replace_all === true ? cur.replaceAll(oldS, newS) : cur.replace(oldS, () => newS));
        return { text: `已编辑 ${path}（替换 ${input.replace_all === true ? count : 1} 处）` };
      },
    },
    {
      name: 'glob',
      description: '按 glob 模式查找文件（如 "**/*.ts"、"src/**/index.*"），按修改时间倒序返回。',
      readOnly: true,
      parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: '搜索根目录，默认当前目录' } }, required: ['pattern'] },
      describe: (i) => str(i.pattern),
      async execute(input, ctx) {
        const w = ws(ctx.sessionId);
        const root = w.resolve(str(input.path, w.currentDir), false);
        const pattern = str(input.pattern).replace(/^\.\//, '');
        const re = globToRegExp(pattern.replaceAll('**/', '\u0000').replaceAll('**', '\u0001')
          .replaceAll('*', '\u0002')).source
          .replaceAll('\u0000', '(?:.*/)?')
          .replaceAll('\u0001', '.*')
          .replaceAll('\u0002', '[^/]*');
        const matcher = new RegExp(re);
        const files = walk(root)
          .map((f) => ({ f, rel: relative(root, f), m: statSync(f).mtimeMs }))
          .filter((x) => matcher.test(x.rel))
          .sort((a, b) => b.m - a.m)
          .slice(0, 500);
        return { text: files.length ? files.map((x) => w.toVirtual(x.f)).join('\n') : '无匹配文件' };
      },
    },
    {
      name: 'grep',
      description: '在文件内容中搜索正则（JavaScript 语法）。可用 include 过滤文件名 glob，返回 文件:行号:内容。',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: { pattern: { type: 'string' }, path: { type: 'string' }, include: { type: 'string', description: '如 *.ts' }, ignore_case: { type: 'boolean' } },
        required: ['pattern'],
      },
      describe: (i) => str(i.pattern),
      async execute(input, ctx) {
        const w = ws(ctx.sessionId);
        const root = w.resolve(str(input.path, w.currentDir), false);
        let re: RegExp;
        try {
          re = new RegExp(str(input.pattern), input.ignore_case === true ? 'i' : '');
        } catch (e) {
          return { text: `非法正则：${String(e)}`, isError: true };
        }
        const inc = input.include ? globToRegExp(str(input.include)) : null;
        const hits: string[] = [];
        const st = statSync(root);
        const files = st.isDirectory() ? walk(root) : [root];
        for (const f of files) {
          if (inc && !inc.test(f.split('/').pop() ?? '')) continue;
          let text: string;
          try {
            const buf = readFileSync(f);
            if (buf.length > 2_000_000 || buf.subarray(0, 8000).includes(0)) continue;
            text = buf.toString('utf8');
          } catch {
            continue;
          }
          const lines = text.split('\n');
          for (let i = 0; i < lines.length; i += 1) {
            if (re.test(lines[i] ?? '')) {
              hits.push(`${w.toVirtual(f)}:${i + 1}:${(lines[i] ?? '').slice(0, 300)}`);
              if (hits.length >= 300) break;
            }
          }
          if (hits.length >= 300) break;
        }
        return { text: hits.length ? hits.join('\n') : '无匹配' };
      },
    },
    {
      name: 'list_dir',
      description: '列出目录内容。',
      readOnly: true,
      parameters: { type: 'object', properties: { path: { type: 'string' } } },
      describe: (i) => str(i.path),
      async execute(input, ctx) {
        const entries = ws(ctx.sessionId).list(str(input.path) || undefined);
        return { text: entries.map((e) => `${e.dir ? 'd' : '-'} ${e.path}${e.dir ? '/' : ` (${e.size}B)`}`).join('\n') || '（空目录）' };
      },
    },
    {
      name: 'web_fetch',
      description: '抓取网页并返回纯文本（去除标签，最多 50000 字符）。仅支持 http/https。',
      readOnly: true,
      parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
      describe: (i) => str(i.url),
      async execute(input, ctx) {
        const url = new URL(str(input.url));
        if (!['http:', 'https:'].includes(url.protocol)) return { text: '仅支持 http/https', isError: true };
        if (!runtime.config.load().permissions.network) {
          const ok = await ctx.approve({ tool: 'web_fetch', summary: url.href, reason: '网络访问默认关闭，需要确认' });
          if (!ok) return { text: '用户拒绝了网络访问', isError: true };
        }
        const res = await fetch(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]), headers: { 'user-agent': 'crab-desktop' } });
        const raw = await res.text();
        const text = raw
          .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/g, ' ')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&')
          .replace(/\s{2,}/g, ' ')
          .trim();
        return { text: `HTTP ${res.status}\n${text.slice(0, 50_000)}`, isError: !res.ok };
      },
    },
    {
      name: 'todo_write',
      description: '维护当前任务清单（整体覆盖）。复杂任务开始时创建，完成一项立即标记 completed，同一时刻最多一项 in_progress。',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: {
          todos: {
            type: 'array',
            items: {
              type: 'object',
              properties: { content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } },
              required: ['content', 'status'],
            },
          },
        },
        required: ['todos'],
      },
      async execute(input, ctx) {
        const list = Array.isArray(input.todos) ? input.todos.map((t: any) => ({ content: str(t?.content), status: str(t?.status, 'pending') })) : [];
        todos.set(ctx.sessionId, list);
        runtime.sessions.append(ctx.sessionId, { t: 'todo', ts: Date.now(), todos: list });
        ctx.progress(JSON.stringify({ todos: list }));
        const mark = (s: string) => (s === 'completed' ? '[x]' : s === 'in_progress' ? '[~]' : '[ ]');
        return { text: list.map((t) => `${mark(t.status)} ${t.content}`).join('\n') || '清单已清空' };
      },
    },
    {
      name: 'task',
      description: '把一个独立子任务交给子 Agent，在独立上下文中执行并返回最终结果（共享同一 /workspace）。适合大范围搜索、调研、并行的独立工作。prompt 必须自包含。',
      parameters: {
        type: 'object',
        properties: {
          description: { type: 'string', description: '3-8 字的任务简述' },
          prompt: { type: 'string', description: '给子 Agent 的完整任务说明' },
          agent: { type: 'string', description: '子 Agent 名称（见 <subagents>），默认通用 Agent' },
        },
        required: ['prompt'],
      },
      describe: (i) => str(i.description, str(i.prompt).slice(0, 60)),
      readOnly: true,
      async execute(input, ctx) {
        if (ctx.depth >= 2) return { text: '子 Agent 嵌套层数已达上限', isError: true };
        const name = str(input.agent, 'crab');
        const base = runtime.profile(name, ctx.cwd);
        const profile = { ...base, name: name === 'crab' ? 'subagent' : name, tools: (base.tools ?? runtime.toolNames()).filter((t) => t !== 'task' || ctx.depth < 1) };
        const childId = runtime.sessions.create({ agent: profile.name, cwd: ctx.cwd, parent: ctx.sessionId });
        runtime.shareWorkspace(childId, ctx.sessionId);
        const res = await runtime.runProfile(profile, {
          input: str(input.prompt),
          cwd: ctx.cwd,
          sessionId: childId,
          signal: ctx.signal,
          depth: ctx.depth + 1,
          onEvent: (e) => {
            if (e.type === 'tool_start') ctx.progress(`→ ${e.name} ${JSON.stringify(e.input).slice(0, 160)}\n`);
          },
        });
        return { text: res.text || '（子 Agent 未返回内容）' };
      },
    },
    {
      name: 'skill',
      description: '加载技能的完整说明（SKILL.md 正文）。技能目录挂载在 /opt/skills/<name>/ 下，可读取其中的脚本与资源。',
      readOnly: true,
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      describe: (i) => str(i.name),
      async execute(input, ctx) {
        const s = runtime.defs('skills', ctx.cwd).find((d) => d.name === str(input.name));
        if (!s) return { text: `未找到技能 ${str(input.name)}`, isError: true };
        return { text: `# 技能：${s.name}\n来源：${s.file}\n\n${s.body}` };
      },
    },
  ];
}

export const builtinToolsPlugin: Plugin = {
  name: 'tools-builtin',
  description: '内置文件、命令、搜索、任务清单、子 Agent、技能工具',
  needs: ['runtime'],
  setup(k) {
    for (const t of builtinTools(k.get<AgentRuntime>('runtime'))) k.tool(t);
  },
};
