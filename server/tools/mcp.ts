/**
 * MCP（Model Context Protocol）stdio 客户端插件：
 * 按配置 mcpServers 启动子进程，JSON-RPC（换行分隔）握手后把远端工具注册为 mcp__<server>__<tool>。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import type { Plugin } from '../core/kernel.ts';
import type { ConfigStore } from '../core/config.ts';

interface Pending {
  resolve(v: any): void;
  reject(e: Error): void;
}

export class McpClient {
  readonly name: string;
  private child: ChildProcess | null = null;
  private seq = 0;
  private buf = '';
  private readonly pending = new Map<number, Pending>();
  private readonly spec: { command: string; args?: string[]; env?: Record<string, string> };

  constructor(name: string, spec: { command: string; args?: string[]; env?: Record<string, string> }) {
    this.name = name;
    this.spec = spec;
  }

  async start(): Promise<void> {
    const child = spawn(this.spec.command, this.spec.args ?? [], { env: { ...process.env, ...this.spec.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    child.stdout?.on('data', (d: Buffer) => this.onData(d.toString('utf8')));
    child.stderr?.on('data', () => undefined);
    child.on('exit', () => {
      for (const p of this.pending.values()) p.reject(new Error(`MCP 服务 ${this.name} 已退出`));
      this.pending.clear();
    });
    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'crab-desktop', version: '0.1.0' },
    });
    this.notify('notifications/initialized', {});
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id) as Pending;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message ?? 'MCP error'));
        else p.resolve(msg.result);
      }
    }
  }

  private notify(method: string, params: unknown): void {
    this.child?.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  request(method: string, params: unknown, timeoutMs = 60_000): Promise<any> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${this.name}.${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.child?.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async listTools(): Promise<{ name: string; description?: string; inputSchema?: Record<string, unknown>; annotations?: { readOnlyHint?: boolean } }[]> {
    const res = await this.request('tools/list', {});
    return res?.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const res = await this.request('tools/call', { name, arguments: args }, 300_000);
    const text = (res?.content ?? [])
      .map((c: any) => (c.type === 'text' ? c.text : `[${c.type}]`))
      .join('\n');
    return { text, isError: Boolean(res?.isError) };
  }

  stop(): void {
    this.child?.kill();
    this.child = null;
  }
}

export const mcpPlugin: Plugin = {
  name: 'mcp',
  description: '连接 MCP 服务器并注册其工具',
  needs: ['config'],
  async setup(k) {
    const cfg = k.get<ConfigStore>('config').load();
    const clients: McpClient[] = [];
    for (const [name, spec] of Object.entries(cfg.mcpServers)) {
      if (spec.disabled) continue;
      const client = new McpClient(name, spec);
      try {
        await client.start();
        for (const t of await client.listTools()) {
          k.tool({
            name: `mcp__${name}__${t.name}`.replaceAll(/[^A-Za-z0-9_-]/g, '_').slice(0, 64),
            description: `[MCP:${name}] ${t.description ?? t.name}`,
            parameters: t.inputSchema ?? { type: 'object', properties: {} },
            readOnly: Boolean(t.annotations?.readOnlyHint),
            describe: (i) => JSON.stringify(i).slice(0, 200),
            execute: (input) => client.callTool(t.name, input),
          });
        }
        clients.push(client);
      } catch (error) {
        client.stop();
        console.warn(`[crab] MCP 服务 ${name} 启动失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    k.provide('mcp', clients);
    return () => clients.forEach((c) => c.stop());
  },
};
