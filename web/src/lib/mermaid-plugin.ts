import type { MermaidConfig as NativeMermaidConfig } from 'mermaid';
import type { DiagramPlugin } from 'streamdown';

type MermaidInstance = ReturnType<DiagramPlugin['getMermaid']>;
type StreamdownMermaidConfig = NonNullable<
  Parameters<DiagramPlugin['getMermaid']>[0]
>;

/**
 * 按需加载的 Mermaid 图表插件：
 * 1. 仅当页面实际出现闭合的 ```mermaid 代码块时，才动态 import('mermaid') 加载引擎；
 * 2. Streamdown 内置在流式代码块未闭合（isIncomplete=true）时延后渲染；
 * 3. 优先采用外部传入的 config.theme，支持 Light / Dark / Auto 动态重绘。
 */
let customConfig: StreamdownMermaidConfig | undefined;

function isDarkActive(): boolean {
  const attr = document.documentElement.dataset.theme;
  if (attr === 'dark') return true;
  if (attr === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

const lazyMermaidInstance: MermaidInstance = {
  initialize(cfg: StreamdownMermaidConfig) {
    customConfig = cfg;
  },
  async render(id: string, source: string): Promise<{ svg: string }> {
    const { default: mermaid } = await import('mermaid');
    const resolvedTheme =
      (customConfig?.theme as NativeMermaidConfig['theme']) ??
      (isDarkActive() ? 'dark' : 'neutral');
    const merged: NativeMermaidConfig = {
      ...(customConfig as NativeMermaidConfig | undefined),
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: resolvedTheme,
      fontFamily:
        "'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
    };
    mermaid.initialize(merged);
    return await mermaid.render(id, source);
  },
};

export const lazyMermaidPlugin: DiagramPlugin = {
  name: 'mermaid',
  type: 'diagram',
  language: 'mermaid',
  getMermaid(cfg?: StreamdownMermaidConfig): MermaidInstance {
    if (cfg) lazyMermaidInstance.initialize(cfg);
    return lazyMermaidInstance;
  },
};
