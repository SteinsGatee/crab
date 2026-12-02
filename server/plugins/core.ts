/** 核心插件：提供 config / secrets / models / sessions / sandbox / runtime 六个基础服务。 */
import { AgentRuntime } from '../agent/runtime.ts';
import { SessionStore } from '../agent/session-store.ts';
import { ConfigStore, homePath, SecretStore } from '../core/config.ts';
import type { Plugin } from '../core/kernel.ts';
import { MockModel } from '../llm/mock.ts';
import { ModelRegistry } from '../llm/registry.ts';
import { LocalSandbox } from '../sandbox/sandbox.ts';

export function corePlugin(projectDir = process.cwd()): Plugin {
  return {
    name: 'core',
    description: '配置、密钥、模型、会话、沙箱与 Agent 运行时',
    setup(k) {
      const config = new ConfigStore(projectDir);
      const secrets = new SecretStore();
      const models = new ModelRegistry(config, secrets);
      if (process.env.CRAB_MOCK_MODEL === '1') models.register(new MockModel());
      const sessions = new SessionStore(homePath('sessions'));
      const cfg = config.load();
      const sandbox = new LocalSandbox({
        root: homePath('workspaces'),
        skillsDir: homePath('skills'),
        mode: cfg.permissions.sandbox,
        network: cfg.permissions.network,
      });
      const runtime = new AgentRuntime(k, { config, models, sessions, sandbox });
      k.provide('config', config);
      k.provide('secrets', secrets);
      k.provide('models', models);
      k.provide('sessions', sessions);
      k.provide('sandbox', sandbox);
      k.provide('runtime', runtime);
    },
  };
}
