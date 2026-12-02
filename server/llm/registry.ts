/** 模型注册表：根据配置档案与密钥实例化 ChatModel。 */
import type { ChatModel } from '../agent/types.ts';
import type { ConfigStore, ModelProfile, SecretStore } from '../core/config.ts';
import { AnthropicModel } from './anthropic.ts';
import { OpenAiCompatibleModel } from './openai-compatible.ts';

export interface ModelInfo {
  readonly id: string;
  readonly label: string;
  readonly provider: string;
  readonly ready: boolean;
  readonly missingKey?: string;
}

export class ModelRegistry {
  private readonly config: ConfigStore;
  private readonly secrets: SecretStore;
  private readonly custom = new Map<string, ChatModel>();

  constructor(config: ConfigStore, secrets: SecretStore) {
    this.config = config;
    this.secrets = secrets;
  }

  /** 插件可注册自定义模型实现（例如本地模型、内部网关） */
  register(model: ChatModel): () => void {
    this.custom.set(model.id, model);
    return () => this.custom.delete(model.id);
  }

  list(): ModelInfo[] {
    const infos: ModelInfo[] = this.config.load().models.map((p) => {
      const key = p.apiKeyRef ? this.secrets.get(p.apiKeyRef) : 'none';
      return {
        id: p.id,
        label: p.label ?? p.id,
        provider: p.provider,
        ready: Boolean(key),
        ...(key ? {} : { missingKey: p.apiKeyRef }),
      };
    });
    for (const m of this.custom.values()) infos.push({ id: m.id, label: m.id, provider: m.provider, ready: true });
    return infos;
  }

  profile(id: string): ModelProfile | undefined {
    return this.config.load().models.find((m) => m.id === id);
  }

  /** 解析模型：显式 id → 默认模型 → 第一个可用模型。 */
  resolve(id?: string, purpose: 'main' | 'small' = 'main'): ChatModel {
    const cfg = this.config.load();
    const candidates = [id, purpose === 'small' ? cfg.smallModel : undefined, cfg.defaultModel, ...this.list().filter((m) => m.ready).map((m) => m.id), ...this.custom.keys()].filter(
      (x): x is string => Boolean(x),
    );
    for (const cid of candidates) {
      const custom = this.custom.get(cid);
      if (custom) return custom;
      const p = this.profile(cid);
      if (!p) continue;
      const key = p.apiKeyRef ? this.secrets.get(p.apiKeyRef) : '';
      if (p.apiKeyRef && !key) {
        if (cid === id) throw new Error(`模型 ${cid} 缺少密钥 ${p.apiKeyRef}：执行 crab secrets set ${p.apiKeyRef} <value>`);
        continue;
      }
      return this.instantiate(p, key ?? '');
    }
    throw new Error('没有可用模型：请先配置 ANTHROPIC_API_KEY / OPENAI_API_KEY / DEEPSEEK_API_KEY（crab secrets set ...）');
  }

  private instantiate(p: ModelProfile, apiKey: string): ChatModel {
    const model = p.model ?? p.id;
    if (p.provider === 'anthropic') {
      return new AnthropicModel({
        id: p.id,
        model,
        apiKey,
        ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
        ...(p.effort ? { effort: p.effort } : {}),
        ...(p.maxTokens ? { maxTokens: p.maxTokens } : {}),
        ...(p.headers ? { headers: p.headers } : {}),
      });
    }
    return new OpenAiCompatibleModel({
      id: p.id,
      provider: p.provider,
      model,
      apiKey,
      baseUrl: p.baseUrl ?? (p.provider === 'deepseek' ? 'https://api.deepseek.com/v1' : 'https://api.openai.com/v1'),
      replayReasoning: p.provider === 'deepseek',
      ...(p.maxTokens ? { maxTokens: p.maxTokens } : {}),
      ...(p.headers ? { headers: p.headers } : {}),
    });
  }
}
