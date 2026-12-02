/**
 * crab CLI 入口：所有能力都以命令形式提供，命令由插件注册（最长前缀匹配，支持 "memory search" 这类两级命令）。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { color, flagStr, parseArgs } from '../core/cli-utils.ts';
import { homePath, type ConfigStore } from '../core/config.ts';
import type { Kernel } from '../core/kernel.ts';
import { startServer } from '../http/server.ts';
import type { ModelRegistry } from '../llm/registry.ts';
import { boot } from '../plugins/index.ts';
import type { LocalSandbox } from '../sandbox/sandbox.ts';
import type { WorkService } from '../work/index.ts';
import { registerServiceCommands } from './service.ts';

const VERSION = '0.1.0';

function help(k: Kernel): void {
  const groups = new Map<string, { name: string; summary: string }[]>();
  for (const c of k.commands.values()) {
    const g = c.name.includes(' ') ? (c.name.split(' ')[0] as string) : '通用';
    groups.set(g, [...(groups.get(g) ?? []), c]);
  }
  console.log(`${color.bold('crab')} ${VERSION} — 个人工作 Agent\n`);
  console.log(`用法：crab <命令> [参数]   直接执行 ${color.cyan('crab')} 进入对话\n`);
  for (const [g, list] of [...groups].sort((a, b) => (a[0] === '通用' ? -1 : b[0] === '通用' ? 1 : a[0].localeCompare(b[0])))) {
    console.log(color.bold(g));
    for (const c of list.sort((a, b) => a.name.localeCompare(b.name))) console.log(`  ${c.name.padEnd(20)} ${color.dim(c.summary)}`);
  }
}

function registerShellCommands(k: Kernel): void {
  k.command({
    name: 'serve',
    summary: '启动本地服务（网页端 / 桌面端后端）',
    usage: 'crab serve [--port 3780] [--open] [--token 固定令牌]',
    async run(args) {
      const p = parseArgs(args, ['open']);
      const cfg = k.get<ConfigStore>('config').load();
      const { url, token } = await startServer(k, { port: Number(flagStr(p, 'port', String(cfg.server.port))), ...(flagStr(p, 'token') ? { token: flagStr(p, 'token') as string } : {}) });
      const full = `${url}/#token=${token}`;
      mkdirSync(homePath(), { recursive: true });
      writeFileSync(join(homePath(), 'server.json'), JSON.stringify({ url, token, pid: process.pid, startedAt: Date.now() }), { mode: 0o600 });
      await k.maybe<WorkService>('work')?.start();
      console.log(`${color.green('●')} Crab 已启动：${color.cyan(full)}`);
      console.log(color.dim('  飞书 / 定时 / 本机工作痕迹已开始监听；Ctrl+C 退出'));
      if (p.flags.open) spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [full], { stdio: 'ignore', detached: true }).unref();
      await new Promise<void>((resolve) => {
        process.once('SIGINT', () => resolve());
        process.once('SIGTERM', () => resolve());
      });
      return 0;
    },
  });
  k.command({
    name: 'web',
    summary: '启动服务并在浏览器中打开',
    async run(args, kernel) {
      return kernel.commands.get('serve')?.run([...args, '--open'], kernel);
    },
  });
  k.command({
    name: 'doctor',
    summary: '环境自检',
    async run() {
      const ok = (b: boolean) => (b ? color.green('✓') : color.red('✗'));
      const [maj = 0, min = 0] = process.versions.node.split('.').map(Number);
      console.log(`${ok(maj > 22 || (maj === 22 && min >= 12))} Node.js ${process.versions.node}（需要 >= 22.12）`);
      const sb = k.get<LocalSandbox>('sandbox');
      console.log(`${ok(sb.backend !== 'none')} 沙箱后端 ${sb.backend}（模式 ${sb.mode}，网络 ${sb.network ? '开' : '关'}）`);
      const models = k.get<ModelRegistry>('models').list();
      console.log(`${ok(models.some((m) => m.ready))} 可用模型 ${models.filter((m) => m.ready).map((m) => m.id).join(', ') || '无（crab secrets set ANTHROPIC_API_KEY）'}`);
      for (const [mod, why] of [['@anthropic-ai/sdk', 'Claude 模型']] as const) {
        let has = true;
        try {
          await import(mod);
        } catch {
          has = false;
        }
        console.log(`${has ? color.green('✓') : color.yellow('○')} ${mod}${has ? '' : color.dim(`（可选：${why}，pnpm install 后可用）`)}`);
      }
      console.log(`${color.green('✓')} 数据目录 ${homePath()}`);
      console.log(`${color.green('✓')} 插件 ${k.plugins.map((p) => p.name).join(', ')}`);
    },
  });
  k.command({
    name: 'plugins',
    summary: '已加载插件',
    async run() {
      for (const p of k.plugins) console.log(`${color.bold(p.name.padEnd(16))} ${color.dim(p.description ?? '')}`);
    },
  });
  k.command({
    name: 'tools',
    summary: 'Agent 可用工具',
    async run() {
      for (const t of k.tools.values()) console.log(`${t.readOnly ? color.green('R') : color.yellow('W')} ${t.name.padEnd(22)} ${color.dim(t.description.slice(0, 70))}`);
    },
  });
}

export async function main(argv: string[]): Promise<number> {
  if (argv[0] === '--version' || argv[0] === '-v') {
    console.log(VERSION);
    return 0;
  }
  // MCP 服务只在会运行 Agent 的命令里启动，避免管理类命令拉起子进程
  const lightweight = ['help', '--help', '-h', 'doctor', 'memory', 'report', 'config', 'secrets', 'models', 'sessions', 'plugins', 'tools', 'rpc', 'sandbox', 'skills', 'agents', 'service', 'sources', 'work'];
  const kernel = await boot(process.cwd(), { mcp: !lightweight.includes(argv[0] ?? '') });
  registerShellCommands(kernel);
  registerServiceCommands(kernel);
  try {
    if (!argv.length) return Number((await kernel.commands.get('chat')?.run([], kernel)) ?? 0);
    if (['help', '--help', '-h'].includes(argv[0] ?? '')) {
      help(kernel);
      return 0;
    }
    // 最长前缀匹配：先尝试两级命令
    const two = `${argv[0]} ${argv[1] ?? ''}`;
    const cmd = kernel.commands.get(two) ?? kernel.commands.get(argv[0] ?? '');
    if (!cmd) {
      const group = [...kernel.commands.keys()].filter((n) => n.startsWith(`${argv[0]} `));
      if (group.length) {
        console.log(group.map((g) => `  crab ${g.padEnd(20)} ${color.dim(kernel.commands.get(g)?.summary ?? '')}`).join('\n'));
        return 1;
      }
      // 未知命令视为一次性任务：crab "帮我总结今天的工作"
      return Number((await kernel.commands.get('exec')?.run(argv, kernel)) ?? 0);
    }
    const rest = argv.slice(cmd.name.split(' ').length);
    if (rest.includes('--help')) {
      console.log(`${cmd.summary}\n用法：${cmd.usage ?? `crab ${cmd.name}`}`);
      return 0;
    }
    return Number((await cmd.run(rest, kernel)) ?? 0);
  } catch (error) {
    console.error(color.red(`错误：${error instanceof Error ? error.message : String(error)}`));
    return 1;
  } finally {
    await kernel.dispose();
  }
}

const code = await main(process.argv.slice(2));
process.exit(code);
