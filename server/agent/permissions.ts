/**
 * 权限决策（Codex 审批策略 + Claude Code 规则语法）：
 * - 规则："tool" 或 "tool(glob)"，glob 匹配工具的 describe() 摘要，例如 "bash(git status*)"、"bash(rm -rf*)"。
 * - deny 优先 → allow → 审批策略：
 *     never      ：不问，直接执行（越权由沙箱兜底拒绝）
 *     on-request ：只读工具直接执行；写/执行类工具在 workspace-write 下直接执行，在 read-only 下询问
 *     untrusted  ：除只读工具与白名单外全部询问
 */
import type { ToolDefinition } from './types.ts';

export type Decision = 'allow' | 'deny' | 'ask';

export interface PermissionPolicy {
  readonly sandbox: 'read-only' | 'workspace-write' | 'danger-full-access';
  readonly approval: 'untrusted' | 'on-request' | 'never';
  readonly allow: readonly string[];
  readonly deny: readonly string[];
}

export function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.');
  return new RegExp(`^${escaped}$`, 's');
}

export function matchRule(rule: string, tool: string, summary: string): boolean {
  const m = /^([A-Za-z0-9_.:*?-]+)(?:\((.*)\))?$/s.exec(rule.trim());
  if (!m) return false;
  if (!globToRegExp(m[1] ?? '').test(tool)) return false;
  if (m[2] === undefined) return true;
  return globToRegExp(m[2]).test(summary.trim());
}

export function decide(policy: PermissionPolicy, tool: ToolDefinition, input: Record<string, unknown>): { decision: Decision; reason: string } {
  const summary = tool.describe?.(input) ?? '';
  for (const r of policy.deny) if (matchRule(r, tool.name, summary)) return { decision: 'deny', reason: `命中拒绝规则 ${r}` };
  for (const r of policy.allow) if (matchRule(r, tool.name, summary)) return { decision: 'allow', reason: `命中允许规则 ${r}` };
  if (tool.readOnly) return { decision: 'allow', reason: '只读工具' };
  if (policy.approval === 'never') return { decision: 'allow', reason: '审批策略 never' };
  if (policy.approval === 'untrusted') return { decision: 'ask', reason: '审批策略 untrusted：非只读操作需确认' };
  if (policy.sandbox === 'read-only') return { decision: 'ask', reason: 'read-only 沙箱下的写入/执行需确认' };
  return { decision: 'allow', reason: `${policy.sandbox} 沙箱内执行` };
}
