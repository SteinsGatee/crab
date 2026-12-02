/**
 * 生命周期钩子（对齐 Claude Code hooks 语义）：
 * - 事件：PreToolUse / PostToolUse / UserPromptSubmit / Stop / SessionStart
 * - 以 JSON 通过 stdin 传给命令；退出码 0 放行，退出码 2 阻断（stderr 作为原因回给模型），其它非零仅告警。
 * - stdout 若是 JSON 且含 {"decision":"block","reason":...} 同样阻断；含 {"additionalContext": "..."} 会注入上下文。
 */
import { spawn } from 'node:child_process';
import type { HookSpec } from '../core/config.ts';

export type HookEvent = 'PreToolUse' | 'PostToolUse' | 'UserPromptSubmit' | 'Stop' | 'SessionStart';

export interface HookOutcome {
  readonly blocked: boolean;
  readonly reason?: string;
  readonly additionalContext?: string;
}

function runHook(spec: HookSpec, payload: unknown, cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', spec.command], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), spec.timeoutMs ?? 30_000);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: String(e) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

export class HookRunner {
  private readonly hooks: Partial<Record<HookEvent, HookSpec[]>>;
  private readonly cwd: string;

  constructor(hooks: Partial<Record<HookEvent, HookSpec[]>>, cwd: string) {
    this.hooks = hooks;
    this.cwd = cwd;
  }

  async fire(event: HookEvent, payload: Record<string, unknown>, toolName?: string): Promise<HookOutcome> {
    const specs = (this.hooks[event] ?? []).filter((h) => !h.matcher || !toolName || new RegExp(h.matcher).test(toolName));
    const contexts: string[] = [];
    for (const spec of specs) {
      const { code, stdout, stderr } = await runHook(spec, { hook_event_name: event, ...payload }, this.cwd);
      let parsed: any = null;
      try {
        parsed = stdout.trim() ? JSON.parse(stdout) : null;
      } catch {
        parsed = null;
      }
      if (code === 2 || parsed?.decision === 'block') {
        return { blocked: true, reason: (parsed?.reason as string) || stderr.trim() || `hook ${spec.command} 阻断` };
      }
      if (code !== 0) console.warn(`[crab] hook ${event} 退出码 ${code}: ${stderr.trim()}`);
      if (typeof parsed?.additionalContext === 'string') contexts.push(parsed.additionalContext);
    }
    return { blocked: false, ...(contexts.length ? { additionalContext: contexts.join('\n') } : {}) };
  }
}
