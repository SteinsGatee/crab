/**
 * 离线 Mock 模型（CRAB_MOCK_MODEL=1 时注册为 crab-mock）：
 * 用于 UI 开发、端到端测试与评测管线自检，不产生任何外部请求。
 * 行为：涉及“周报 / 工作 / 做了什么”→ 先调用 memory_digest 再基于结果撰写；涉及“文件”→ write_file + read_file；其余回声。
 */
import type { ChatModel, ChatRequest, LlmEvent, ToolCall } from '../agent/types.ts';
import { fmtDate, weekRange } from '../core/cli-utils.ts';

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export class MockModel implements ChatModel {
  readonly id = 'crab-mock';
  readonly provider = 'mock';
  private seq = 0;

  async *stream(req: ChatRequest): AsyncIterable<LlmEvent> {
    const last = req.messages.at(-1);
    const firstUser = [...req.messages].reverse().find((m) => m.role === 'user');
    const ask = firstUser?.role === 'user' ? firstUser.content : '';
    const hasTool = (n: string) => req.tools?.some((t) => t.name === n);
    let calls: ToolCall[] = [];
    let text = '';

    if (req.system.includes('只输出 JSON') && req.system.includes('评审')) {
      text = '{"score": 8, "reason": "mock 评审"}';
    } else if (req.system.includes('只输出 JSON') && req.system.includes('route')) {
      text = '{"route":"full","members":[],"brief":"按职责完成"}';
    } else if (last?.role === 'tool') {
      const refs = [...last.content.matchAll(/\[#(\d+)\]/g)].slice(0, 6).map((m) => `[#${m[1]}]`);
      const lines = last.content.split('\n').filter((l) => l.startsWith('### ')).slice(0, 4);
      text = `# 周报 ${weekRange(0).label}\n\n## 本周概览\n本周工作覆盖 ${lines.length} 个主要方向（mock 模型生成，仅用于界面与流程验证）。\n\n## 主要工作\n${lines.map((l, i) => `### ${l.slice(4)}\n- 推进相关开发与联调 ${refs[i] ?? ''}`).join('\n')}\n\n## 下周计划\n- 继续推进上述事项\n\n| 指标 | 数值 |\n| --- | --- |\n| 证据条数 | ${refs.length} |\n\n\`\`\`ts\nconst ok = true;\n\`\`\``;
    } else if (/周报|工作|做了什么|日报/.test(ask) && hasTool('memory_digest')) {
      const r = weekRange(0);
      text = '我先检索本周的工作记忆。';
      calls = [{ id: `mock_${++this.seq}`, name: 'memory_digest', input: { from: fmtDate(r.from), to: fmtDate(r.to - 1) } }];
    } else if (/文件/.test(ask) && hasTool('write_file')) {
      text = '好的，我来写入文件。';
      calls = [{ id: `mock_${++this.seq}`, name: 'write_file', input: { path: '/workspace/artifacts/hello.txt', content: 'crab ok' } }];
    } else {
      text = `收到：${ask.split('\n')[0]?.slice(0, 200)}\n\n这是 **crab-mock** 离线模型的回复，用于验证界面。配置真实模型后即可获得完整能力。`;
    }

    for (const ch of text.match(/[\s\S]{1,6}/g) ?? []) {
      if (req.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      yield { type: 'text', delta: ch };
      await delay(8);
    }
    yield {
      type: 'done',
      message: { role: 'assistant', content: text, ...(calls.length ? { toolCalls: calls } : {}) },
      stopReason: calls.length ? 'tool_use' : 'end_turn',
      usage: { inputTokens: Math.ceil(JSON.stringify(req.messages).length / 4), outputTokens: Math.ceil(text.length / 2) },
    };
  }
}
