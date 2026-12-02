import type { LanguageFn } from 'highlight.js';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import type {
  CodeHighlighterPlugin,
  HighlightOptions,
  HighlightResult,
  HighlightToken,
} from 'streamdown';

/**
 * 1. 常见高频语言默认静态注册（零异步闪烁，立即可用）
 */
const EAGER_LANGUAGES: [string, LanguageFn, string[]?][] = [
  ['javascript', javascript, ['js', 'jsx', 'mjs', 'cjs']],
  ['typescript', typescript, ['ts', 'tsx', 'mts', 'cts']],
  ['python', python, ['py']],
  ['bash', bash, ['sh', 'zsh', 'shell', 'console']],
  ['json', json, ['jsonc', 'jsonl']],
  ['sql', sql, []],
  ['go', go, ['golang']],
  ['rust', rust, ['rs']],
  ['java', java, []],
  ['css', css, []],
  ['xml', xml, ['html', 'xhtml', 'svg', 'vue']],
  ['yaml', yaml, ['yml']],
  ['markdown', markdown, ['md']],
  ['diff', diff, ['patch']],
];

for (const [name, fn, aliases] of EAGER_LANGUAGES) {
  hljs.registerLanguage(name, fn);
  if (aliases?.length) {
    hljs.registerAliases(aliases, { languageName: name });
  }
}

/**
 * 2. 其余非常见语言：仅当代码块识别到对应语言标签时才通过动态 import() 按需加载拆包资源
 */
const LAZY_LANGUAGE_LOADERS: Record<
  string,
  () => Promise<{ default: LanguageFn }>
> = {
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  csharp: () => import('highlight.js/lib/languages/csharp'),
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  swift: () => import('highlight.js/lib/languages/swift'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  php: () => import('highlight.js/lib/languages/php'),
  protobuf: () => import('highlight.js/lib/languages/protobuf'),
  dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
  lua: () => import('highlight.js/lib/languages/lua'),
  scala: () => import('highlight.js/lib/languages/scala'),
  graphql: () => import('highlight.js/lib/languages/graphql'),
  ini: () => import('highlight.js/lib/languages/ini'),
  makefile: () => import('highlight.js/lib/languages/makefile'),
  nginx: () => import('highlight.js/lib/languages/nginx'),
  perl: () => import('highlight.js/lib/languages/perl'),
  powershell: () => import('highlight.js/lib/languages/powershell'),
  r: () => import('highlight.js/lib/languages/r'),
  scss: () => import('highlight.js/lib/languages/scss'),
  less: () => import('highlight.js/lib/languages/less'),
  vim: () => import('highlight.js/lib/languages/vim'),
  wasm: () => import('highlight.js/lib/languages/wasm'),
  elixir: () => import('highlight.js/lib/languages/elixir'),
  erlang: () => import('highlight.js/lib/languages/erlang'),
  haskell: () => import('highlight.js/lib/languages/haskell'),
  clojure: () => import('highlight.js/lib/languages/clojure'),
  dart: () => import('highlight.js/lib/languages/dart'),
  groovy: () => import('highlight.js/lib/languages/groovy'),
  julia: () => import('highlight.js/lib/languages/julia'),
  ocaml: () => import('highlight.js/lib/languages/ocaml'),
  objectivec: () => import('highlight.js/lib/languages/objectivec'),
  pgsql: () => import('highlight.js/lib/languages/pgsql'),
  properties: () => import('highlight.js/lib/languages/properties'),
  thrift: () => import('highlight.js/lib/languages/thrift'),
};

const LAZY_ALIASES: Record<string, string> = {
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  h: 'c',
  cs: 'csharp',
  dotnet: 'csharp',
  kt: 'kotlin',
  kts: 'kotlin',
  rb: 'ruby',
  proto: 'protobuf',
  docker: 'dockerfile',
  gql: 'graphql',
  toml: 'ini',
  conf: 'ini',
  make: 'makefile',
  ps1: 'powershell',
  pwsh: 'powershell',
  objc: 'objectivec',
  postgres: 'pgsql',
  postgresql: 'pgsql',
};

const pendingLoads = new Map<string, Promise<boolean>>();

function normalizeLang(raw: string): string {
  const clean = raw.trim().toLowerCase();
  return LAZY_ALIASES[clean] ?? clean;
}

function loadLazyLanguage(canonical: string): Promise<boolean> {
  const existing = pendingLoads.get(canonical);
  if (existing) return existing;

  const loader = LAZY_LANGUAGE_LOADERS[canonical];
  if (!loader) return Promise.resolve(false);

  const promise = loader()
    .then((mod) => {
      hljs.registerLanguage(canonical, mod.default);
      return true;
    })
    .catch(() => false)
    .finally(() => {
      pendingLoads.delete(canonical);
    });

  pendingLoads.set(canonical, promise);
  return promise;
}

const NAMED_ENTITIES: Record<string, string> = {
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  amp: '&',
};

/**
 * 单遍 HTML 实体解码：支持十进制、十六进制与命名实体，杜绝二次反转义隐患
 */
function unescapeHtml(str: string): string {
  return str.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(lt|gt|quot|apos|amp));/gi,
    (full, dec?: string, hex?: string, named?: string) => {
      if (dec !== undefined) return String.fromCodePoint(Number.parseInt(dec, 10));
      if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16));
      if (named !== undefined) return NAMED_ENTITIES[named.toLowerCase()] ?? full;
      return full;
    },
  );
}

function scopeToColorVar(className: string | undefined): string | undefined {
  if (!className) return undefined;
  const tokens = className.split(/\s+/);
  if (
    tokens.includes('hljs-type') ||
    tokens.includes('hljs-class') ||
    tokens.includes('class_')
  ) {
    return 'var(--hljs-type)';
  }
  if (
    tokens.includes('hljs-keyword') ||
    tokens.includes('hljs-doctag') ||
    tokens.includes('hljs-template-tag') ||
    tokens.includes('hljs-operator') ||
    tokens.includes('hljs-name')
  ) {
    return 'var(--hljs-keyword)';
  }
  if (
    tokens.includes('hljs-string') ||
    tokens.includes('hljs-regexp') ||
    tokens.includes('hljs-char')
  ) {
    return 'var(--hljs-string)';
  }
  if (tokens.includes('hljs-number') || tokens.includes('hljs-literal')) {
    return 'var(--hljs-number)';
  }
  if (tokens.includes('hljs-comment')) {
    return 'var(--hljs-comment)';
  }
  if (
    tokens.includes('hljs-title') ||
    tokens.includes('hljs-section') ||
    tokens.includes('hljs-function') ||
    tokens.includes('function_')
  ) {
    return 'var(--hljs-title)';
  }
  if (tokens.includes('hljs-built_in') || tokens.includes('hljs-symbol')) {
    return 'var(--hljs-built-in)';
  }
  if (
    tokens.includes('hljs-attr') ||
    tokens.includes('hljs-attribute') ||
    tokens.includes('hljs-property') ||
    className.includes('hljs-selector-')
  ) {
    return 'var(--hljs-attr)';
  }
  if (
    tokens.includes('hljs-variable') ||
    tokens.includes('hljs-params') ||
    tokens.includes('hljs-subst')
  ) {
    return 'var(--hljs-variable)';
  }
  if (tokens.includes('hljs-meta') || tokens.includes('hljs-tag')) {
    return 'var(--hljs-meta)';
  }
  if (tokens.includes('hljs-addition')) {
    return 'var(--hljs-addition)';
  }
  if (tokens.includes('hljs-deletion')) {
    return 'var(--hljs-deletion)';
  }
  return undefined;
}

function resolveColorFromStack(stack: string[]): string | undefined {
  for (let i = stack.length - 1; i >= 0; i--) {
    const color = scopeToColorVar(stack[i]);
    if (color) return color;
  }
  return undefined;
}

/**
 * 将 highlight.js 输出的嵌套 <span ...> HTML 无损转换为 Streamdown Tokens 矩阵（支持父栈颜色继承）
 */
function hljsHtmlToTokens(html: string): HighlightToken[][] {
  const lines: HighlightToken[][] = [[]];
  const scopeStack: string[] = [];
  const tagRe = /<span\b([^>]*)>|<\/span>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  const pushText = (escaped: string) => {
    if (!escaped) return;
    const raw = unescapeHtml(escaped);
    const color = resolveColorFromStack(scopeStack);
    const parts = raw.split('\n');
    parts.forEach((part, idx) => {
      if (idx > 0) {
        lines.push([]);
      }
      if (part.length > 0) {
        const currentLine = lines[lines.length - 1]!;
        currentLine.push({
          content: part,
          ...(color ? { color } : {}),
        });
      }
    });
  };

  while ((match = tagRe.exec(html)) !== null) {
    if (match.index > lastIndex) {
      pushText(html.slice(lastIndex, match.index));
    }
    if (match[1] !== undefined) {
      const clsMatch = /class="([^"]*)"/.exec(match[1]);
      scopeStack.push(clsMatch?.[1] ?? '');
    } else {
      scopeStack.pop();
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < html.length) {
    pushText(html.slice(lastIndex));
  }

  return lines;
}

function plainResult(code: string): HighlightResult {
  return {
    tokens: code.split('\n').map((line) => (line ? [{ content: line }] : [])),
  };
}

function runHighlightSync(code: string, lang: string): HighlightResult {
  if (!hljs.getLanguage(lang)) {
    return plainResult(code);
  }
  try {
    const out = hljs.highlight(code, { language: lang, ignoreIllegals: true });
    return {
      tokens: hljsHtmlToTokens(out.value),
    };
  } catch {
    return plainResult(code);
  }
}

export const hljsCodePlugin: CodeHighlighterPlugin = {
  name: 'shiki',
  type: 'code-highlighter',
  getSupportedLanguages() {
    return [
      ...hljs.listLanguages(),
      ...Object.keys(LAZY_LANGUAGE_LOADERS),
      ...Object.keys(LAZY_ALIASES),
    ];
  },
  getThemes() {
    return ['github-light', 'github-dark'];
  },
  supportsLanguage(language: string) {
    const canonical = normalizeLang(language);
    return Boolean(
      hljs.getLanguage(canonical) || LAZY_LANGUAGE_LOADERS[canonical],
    );
  },
  highlight(
    options: HighlightOptions,
    callback?: (result: HighlightResult) => void,
  ): HighlightResult | null {
    const canonical = normalizeLang(options.language || '');
    if (!canonical || canonical === 'text' || canonical === 'plaintext') {
      return plainResult(options.code);
    }
    if (hljs.getLanguage(canonical)) {
      return runHighlightSync(options.code, canonical);
    }
    if (LAZY_LANGUAGE_LOADERS[canonical]) {
      void loadLazyLanguage(canonical).then((loaded) => {
        if (callback) {
          callback(
            loaded
              ? runHighlightSync(options.code, canonical)
              : plainResult(options.code),
          );
        }
      });
      return null;
    }
    return plainResult(options.code);
  },
};
