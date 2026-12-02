/**
 * Crab 内核：一切皆插件（参考 deepseek-harness / Cordis 的思路，但保持极简）。
 *
 * - 插件通过 setup(kernel) 贡献：服务（service）、工具（tool）、CLI 命令（command）、HTTP 路由（route）。
 * - 每一次注册都会返回一个撤销函数，并记在插件名下；插件卸载时按逆序撤销，保证副作用可回收。
 * - 内核本身没有业务逻辑，记忆、工作引擎、Agent、沙箱都只是内置插件。
 */
import { EventEmitter } from 'node:events';
import type { ToolDefinition } from '../agent/types.ts';

export type Disposer = () => void | Promise<void>;

export interface CliCommand {
  /** 命令路径，例如 "memory search"。 */
  readonly name: string;
  readonly summary: string;
  readonly usage?: string;
  run(args: string[], kernel: Kernel): Promise<number | void>;
}

export interface HttpContext {
  readonly method: string;
  readonly path: string;
  readonly params: Record<string, string>;
  readonly query: URLSearchParams;
  body(): Promise<unknown>;
  json(status: number, data: unknown): void;
  /** 开启 SSE 流，返回发送函数；连接断开时 signal 触发。 */
  sse(): { send(event: string, data: unknown): void; end(): void; signal: AbortSignal };
  raw: { req: import('node:http').IncomingMessage; res: import('node:http').ServerResponse };
}

export interface HttpRoute {
  readonly method: 'GET' | 'POST' | 'DELETE';
  /** 支持 :param 占位符，例如 /api/sessions/:id */
  readonly path: string;
  handler(ctx: HttpContext): Promise<void> | void;
}

export interface Plugin {
  readonly name: string;
  readonly description?: string;
  /** 依赖的服务名，setup 前会校验已提供。 */
  readonly needs?: readonly string[];
  setup(kernel: Kernel): void | Disposer | Promise<void | Disposer>;
}

export class Kernel {
  readonly events = new EventEmitter();
  private readonly services = new Map<string, unknown>();
  readonly tools = new Map<string, ToolDefinition>();
  readonly commands = new Map<string, CliCommand>();
  readonly routes: HttpRoute[] = [];
  private readonly loaded: { plugin: Plugin; disposers: Disposer[] }[] = [];
  private current: Disposer[] | null = null;

  constructor() {
    this.events.setMaxListeners(200);
  }

  get plugins(): readonly Plugin[] {
    return this.loaded.map((l) => l.plugin);
  }

  async use(plugin: Plugin): Promise<void> {
    if (this.loaded.some((l) => l.plugin.name === plugin.name)) {
      throw new Error(`插件 ${plugin.name} 已加载`);
    }
    for (const need of plugin.needs ?? []) {
      if (!this.services.has(need)) {
        throw new Error(`插件 ${plugin.name} 依赖服务 "${need}"，但尚未提供`);
      }
    }
    const disposers: Disposer[] = [];
    this.current = disposers;
    try {
      const ret = await plugin.setup(this);
      if (typeof ret === 'function') disposers.push(ret);
    } catch (error) {
      this.current = null;
      await runDisposers(disposers);
      throw error;
    } finally {
      this.current = null;
    }
    this.loaded.push({ plugin, disposers });
    this.events.emit('plugin/loaded', plugin.name);
  }

  async unload(name: string): Promise<void> {
    const idx = this.loaded.findIndex((l) => l.plugin.name === name);
    if (idx < 0) return;
    const [entry] = this.loaded.splice(idx, 1);
    if (entry) await runDisposers(entry.disposers);
    this.events.emit('plugin/unloaded', name);
  }

  async dispose(): Promise<void> {
    while (this.loaded.length > 0) {
      const entry = this.loaded.pop();
      if (entry) await runDisposers(entry.disposers);
    }
  }

  private track(d: Disposer): Disposer {
    this.current?.push(d);
    return d;
  }

  provide<T>(name: string, impl: T): Disposer {
    if (this.services.has(name)) throw new Error(`服务 ${name} 已存在`);
    this.services.set(name, impl);
    return this.track(() => {
      if (this.services.get(name) === impl) this.services.delete(name);
    });
  }

  has(name: string): boolean {
    return this.services.has(name);
  }

  get<T>(name: string): T {
    if (!this.services.has(name)) throw new Error(`服务 ${name} 未提供`);
    return this.services.get(name) as T;
  }

  maybe<T>(name: string): T | undefined {
    return this.services.get(name) as T | undefined;
  }

  tool(def: ToolDefinition): Disposer {
    if (this.tools.has(def.name)) throw new Error(`工具 ${def.name} 已注册`);
    this.tools.set(def.name, def);
    return this.track(() => {
      if (this.tools.get(def.name) === def) this.tools.delete(def.name);
    });
  }

  command(cmd: CliCommand): Disposer {
    this.commands.set(cmd.name, cmd);
    return this.track(() => {
      if (this.commands.get(cmd.name) === cmd) this.commands.delete(cmd.name);
    });
  }

  route(route: HttpRoute): Disposer {
    this.routes.push(route);
    return this.track(() => {
      const i = this.routes.indexOf(route);
      if (i >= 0) this.routes.splice(i, 1);
    });
  }

  on(event: string, listener: (...args: any[]) => void): Disposer {
    this.events.on(event, listener);
    return this.track(() => {
      this.events.off(event, listener);
    });
  }
}

async function runDisposers(disposers: Disposer[]): Promise<void> {
  for (const d of [...disposers].reverse()) {
    try {
      await d();
    } catch (error) {
      console.error('[crab] dispose failed:', error);
    }
  }
}
