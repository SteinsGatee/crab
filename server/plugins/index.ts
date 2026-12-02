/**
 * 启动装配：内置插件 + 用户插件（~/.crab/plugins/<name>/index.{mjs,js,ts}）+ 项目插件（.crab/plugins/）。
 * 用户插件导出 default Plugin（或 Plugin[]），与内置插件同等地位（参考 dsh：没有特权内核）。
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { homePath } from '../core/config.ts';
import { Kernel, type Plugin } from '../core/kernel.ts';
import { evalPlugin } from '../eval/index.ts';
import { memoryPlugin } from '../memory/index.ts';
import { docsPlugin } from '../docs/index.ts';
import { skillsPlugin } from '../skills/index.ts';
import { builtinToolsPlugin } from '../tools/builtin.ts';
import { mcpPlugin } from '../tools/mcp.ts';
import { agentPlugin } from './agent.ts';
import { corePlugin } from './core.ts';
import { workPlugin } from '../work/index.ts';
import { taskPlugin } from '../task/index.ts';

export function builtinPlugins(projectDir: string, opts: { mcp?: boolean } = {}): Plugin[] {
  return [
    corePlugin(projectDir),
    builtinToolsPlugin,
    memoryPlugin,
    docsPlugin,
    agentPlugin,
    skillsPlugin,
    evalPlugin,
    workPlugin,
    taskPlugin,
    ...(opts.mcp === false ? [] : [mcpPlugin]),
  ];
}

export async function externalPlugins(projectDir: string): Promise<{ plugins: Plugin[]; errors: string[] }> {
  const plugins: Plugin[] = [];
  const errors: string[] = [];
  for (const dir of [homePath('plugins'), join(projectDir, '.crab', 'plugins')]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const entry = ['index.mjs', 'index.js', 'index.ts'].map((f) => join(dir, name, f)).find(existsSync);
      if (!entry) continue;
      try {
        const mod = await import(pathToFileURL(entry).href);
        const exp = mod.default ?? mod.plugin;
        for (const p of Array.isArray(exp) ? exp : [exp]) {
          if (p && typeof p.setup === 'function' && typeof p.name === 'string') plugins.push(p);
          else errors.push(`${entry}：未导出合法插件`);
        }
      } catch (error) {
        errors.push(`${entry}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return { plugins, errors };
}

export async function boot(projectDir = process.cwd(), opts: { mcp?: boolean; external?: boolean } = {}): Promise<Kernel> {
  const kernel = new Kernel();
  for (const p of builtinPlugins(projectDir, opts)) await kernel.use(p);
  if (opts.external !== false) {
    const { plugins, errors } = await externalPlugins(projectDir);
    for (const p of plugins) {
      try {
        await kernel.use(p);
      } catch (error) {
        errors.push(`${p.name}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const e of errors) console.warn(`[crab] 插件加载失败 ${e}`);
  }
  return kernel;
}
