import { cjk } from '@streamdown/cjk';
import { math } from '@streamdown/math';
import { useEffect, useMemo, useState } from 'react';
import {
  defaultRemarkPlugins,
  Streamdown,
  type Components,
  type MermaidErrorComponentProps,
  type PluginConfig,
  type StreamdownTranslations,
} from 'streamdown';
import 'katex/dist/katex.min.css';
import 'streamdown/styles.css';
import {
  AlertBox,
  Button,
  CitationButton,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Icon,
} from '@/components/ui';
import { cn } from '@/lib/cn';
import { hljsCodePlugin } from '@/lib/hljs-plugin';
import { lazyMermaidPlugin } from '@/lib/mermaid-plugin';
import { useAppStore } from '@/store/use-app-store';

const STREAMDOWN_PLUGINS: PluginConfig = {
  code: hljsCodePlugin,
  math,
  mermaid: lazyMermaidPlugin,
  cjk,
};

const ZH_TRANSLATIONS: Partial<StreamdownTranslations> = {
  close: '关闭',
  copied: '已复制',
  copyCode: '复制代码',
  copyLink: '复制链接',
  copyTable: '复制表格',
  copyTableAsCsv: '复制为 CSV',
  copyTableAsMarkdown: '复制为 Markdown',
  copyTableAsTsv: '复制为 TSV',
  downloadDiagram: '下载图表',
  downloadDiagramAsMmd: '下载 Mermaid 源码 (.mmd)',
  downloadDiagramAsPng: '下载 PNG 图片',
  downloadDiagramAsSvg: '下载 SVG 矢量图',
  downloadFile: '下载代码',
  downloadImage: '下载图片',
  downloadTable: '下载表格',
  downloadTableAsCsv: '下载 CSV',
  downloadTableAsMarkdown: '下载 Markdown',
  errorMermaid: 'Mermaid 图表语法解析失败',
  exitFullscreen: '退出全屏',
  mermaidAriaLabel: 'Mermaid 流程图',
  mermaidFormatMmd: 'Mermaid (.mmd)',
  mermaidFormatPng: 'PNG 图片',
  mermaidFormatSvg: 'SVG 矢量图',
  openExternalLink: '打开外部链接',
  openLink: '打开链接',
  resetView: '重置视图',
  tableFormatCsv: 'CSV',
  tableFormatMarkdown: 'Markdown',
  tableFormatTsv: 'TSV',
  viewFullscreen: '全屏查看',
  zoomIn: '放大',
  zoomOut: '缩小',
};

interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdastNode[];
}

/**
 * Remark AST 插件：在已完成 remend 未闭合块修复和 Markdown AST 解析之后运行，
 * 仅拆分非代码/非链接节点中的 [#123] 为页内锚点链接 #crab-ref-123（天然兼容 rehype-sanitize 且不污染流式代码块）。
 */
function remarkCrabRefs() {
  const SKIP_TYPES = new Set([
    'code',
    'inlineCode',
    'link',
    'linkReference',
    'definition',
    'html',
  ]);

  function walk(node: MdastNode): void {
    if (!node.children || SKIP_TYPES.has(node.type)) return;
    const nextChildren: MdastNode[] = [];
    for (const child of node.children) {
      if (child.type === 'text' && child.value && child.value.includes('[#')) {
        const refRe = /\[#(\d+)\]/g;
        let last = 0;
        let m: RegExpExecArray | null;
        while ((m = refRe.exec(child.value)) !== null) {
          if (m.index > last) {
            nextChildren.push({
              type: 'text',
              value: child.value.slice(last, m.index),
            });
          }
          nextChildren.push({
            type: 'link',
            url: `#crab-ref-${m[1]}`,
            children: [{ type: 'text', value: `#${m[1]}` }],
          });
          last = m.index + m[0].length;
        }
        if (last < child.value.length) {
          nextChildren.push({
            type: 'text',
            value: child.value.slice(last),
          });
        }
      } else {
        walk(child);
        nextChildren.push(child);
      }
    }
    node.children = nextChildren;
  }

  return (tree: MdastNode) => {
    walk(tree);
  };
}

const REMARK_PLUGINS = [
  ...Object.values(defaultRemarkPlugins),
  remarkCrabRefs,
];

function useResolvedTheme(): 'light' | 'dark' {
  const theme = useAppStore((s) => s.theme);
  const [systemDark, setSystemDark] = useState<boolean>(
    () =>
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches),
  );

  useEffect(() => {
    if (theme !== 'auto' || typeof window === 'undefined' || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (ev: MediaQueryListEvent) => setSystemDark(ev.matches);
    setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [theme]);

  if (theme === 'dark') return 'dark';
  if (theme === 'light') return 'light';
  return systemDark ? 'dark' : 'light';
}

function CrabMermaidError({ chart, error, retry }: MermaidErrorComponentProps) {
  const [open, setOpen] = useState(false);
  return (
    <AlertBox tone="err" iconName="shield-alert" className="my-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">Mermaid 图表语法解析失败</span>
        <Button variant="secondary" size="sm" onClick={retry}>
          <Icon name="retry" size={12} />
          重试
        </Button>
      </div>
      <div className="mt-1 text-[12px] opacity-90">{error}</div>
      <Collapsible open={open} onOpenChange={setOpen} className="mt-1.5">
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="h-6 px-1.5 text-[11.5px]">
            {open ? '收起源码' : '查看图表源码'}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-1.5">
          <pre className="type-code-stream m-0 max-h-48 overflow-auto rounded-xs border border-border-subtle bg-bg-code p-2.5 whitespace-pre-wrap text-text-primary">
            {chart}
          </pre>
        </CollapsibleContent>
      </Collapsible>
    </AlertBox>
  );
}

/**
 * 基于 Streamdown 的流式 Markdown 渲染器
 */
export function Markdown({
  content,
  streaming = false,
  onRefClick,
  className,
}: {
  content: string;
  streaming?: boolean;
  onRefClick?: (id: number) => void;
  className?: string;
}) {
  const resolvedTheme = useResolvedTheme();

  const mermaidOptions = useMemo(
    () => ({
      config: {
        theme: resolvedTheme === 'dark' ? 'dark' : 'neutral',
      },
      errorComponent: CrabMermaidError,
    }),
    [resolvedTheme],
  );

  const components = useMemo<Components>(
    () => ({
      a: ({ href, children, node: _node, ...rest }) => {
        if (href?.startsWith('#crab-ref-')) {
          const refId = Number(href.slice('#crab-ref-'.length));
          if (!Number.isNaN(refId)) {
            return <CitationButton refId={refId} onSelect={onRefClick} />;
          }
        }
        return (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent-text hover:underline"
            {...rest}
          >
            {children}
          </a>
        );
      },
    }),
    [onRefClick],
  );

  return (
    <div className={cn('md', className)}>
      <Streamdown
        mode={streaming ? 'streaming' : 'static'}
        isAnimating={streaming}
        caret={streaming ? 'block' : undefined}
        plugins={STREAMDOWN_PLUGINS}
        remarkPlugins={REMARK_PLUGINS}
        mermaid={mermaidOptions}
        translations={ZH_TRANSLATIONS}
        components={components}
        linkSafety={{ enabled: false }}
      >
        {content}
      </Streamdown>
    </div>
  );
}
