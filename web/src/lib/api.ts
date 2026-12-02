import { DEMO, demoApi, demoBlob, demoStream } from './demo';
declare global {
  interface Window {
    __CRAB_TOKEN__?: string;
  }
}

const TOKEN_KEY = 'crab.token';

type TokenListener = (hasToken: boolean) => void;
const tokenListeners = new Set<TokenListener>();

function readStoredToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return sessionStorage.getItem(TOKEN_KEY) || window.__CRAB_TOKEN__ || '';
  } catch {
    return window.__CRAB_TOKEN__ || '';
  }
}

// 在线演示不需要令牌
let currentToken = DEMO ? 'demo' : '';

/**
 * 幂等解析并剥离 URL hash 中的 token 参数：
 * 兼容 #token=xxx、#/chat?token=xxx&team=a、#token=xxx&foo=bar 等全部形态，不破坏 HashRouter 路径与查询串。
 */
export function extractTokenFromLocation(): boolean {
  if (typeof window === 'undefined') return false;
  const rawHash = window.location.hash.replace(/^#/, '');
  if (!rawHash || !rawHash.includes('token=')) return false;

  let routePath = '';
  let queryPart = '';

  if (rawHash.startsWith('/')) {
    const qIdx = rawHash.indexOf('?');
    if (qIdx >= 0) {
      routePath = rawHash.slice(0, qIdx);
      queryPart = rawHash.slice(qIdx + 1);
    } else {
      return false;
    }
  } else {
    queryPart = rawHash.replace(/^\?/, '');
  }

  const params = new URLSearchParams(queryPart);
  const extracted = params.get('token');
  if (!extracted) return false;

  params.delete('token');
  setAuthToken(extracted);

  const restQuery = params.toString();
  const nextHash = routePath
    ? `#${routePath}${restQuery ? `?${restQuery}` : ''}`
    : restQuery
      ? `#/chat?${restQuery}`
      : '#/chat';

  window.history.replaceState(
    null,
    '',
    window.location.pathname + window.location.search + nextHash,
  );
  return true;
}

export function setAuthToken(nextToken: string): void {
  const trimmed = nextToken.trim();
  currentToken = trimmed;
  if (typeof window !== 'undefined') {
    try {
      if (trimmed) sessionStorage.setItem(TOKEN_KEY, trimmed);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      // ignore storage errors
    }
  }
  tokenListeners.forEach((fn) => fn(Boolean(trimmed)));
}

export function getAuthToken(): string {
  return currentToken;
}

export function hasAuthToken(): boolean {
  return Boolean(currentToken);
}

export function subscribeAuthToken(listener: TokenListener): () => void {
  tokenListeners.add(listener);
  return () => {
    tokenListeners.delete(listener);
  };
}

// 初始化提取并在捕获阶段监听 hashchange（优先于 HashRouter 拦截 #token=...）
if (typeof window !== 'undefined') {
  if (!DEMO) currentToken = readStoredToken();
  extractTokenFromLocation();
  window.addEventListener(
    'hashchange',
    () => {
      extractTokenFromLocation();
    },
    { capture: true },
  );
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown } = {},
): Promise<T> {
  const { method = 'GET', body } = opts;
  if (DEMO) {
    try {
      return await demoApi<T>(path, method, body);
    } catch (e) {
      throw new ApiError(400, e instanceof Error ? e.message : String(e));
    }
  }
  const res = await fetch(path, {
    method,
    headers: {
      'x-crab-token': currentToken,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const errMsg =
      data &&
      typeof data === 'object' &&
      'error' in data &&
      typeof data.error === 'string'
        ? data.error
        : `HTTP ${res.status}`;
    throw new ApiError(res.status, errMsg);
  }
  return data as T;
}

export const get = <T = unknown>(path: string): Promise<T> => api<T>(path);

export const post = <T = unknown>(path: string, body: unknown = {}): Promise<T> =>
  api<T>(path, { method: 'POST', body });

export const del = <T = unknown>(path: string): Promise<T> =>
  api<T>(path, { method: 'DELETE' });

export async function fetchBlob(path: string): Promise<Blob> {
  if (DEMO) return demoBlob(path);
  const res = await fetch(path, {
    headers: { 'x-crab-token': currentToken },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      if (text) msg = text;
    }
    throw new ApiError(res.status, msg);
  }
  return res.blob();
}

export interface StreamHandle {
  abort: () => void;
  done: Promise<void>;
}

function dispatchSseFrame(
  frame: string,
  onEvent: (eventName: string, data: unknown) => void,
): void {
  let ev = 'message';
  const dataLines: string[] = [];
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith('event:')) ev = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (!dataLines.length) return;
  try {
    onEvent(ev, JSON.parse(dataLines.join('\n')));
  } catch (err) {
    console.error('SSE JSON parse error:', err);
  }
}

/**
 * 消费 SSE 事件流：支持跨 TCP 分包的 CRLF 分帧与尾帧冲洗
 */
export function stream(
  path: string,
  body: unknown | undefined,
  onEvent: (eventName: string, data: unknown) => void,
): StreamHandle {
  if (DEMO) return demoStream(path, onEvent);
  const ac = new AbortController();
  const done = (async () => {
    const res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'x-crab-token': currentToken,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ac.signal,
    });
    if (!res.ok || !res.body) {
      const t = await res.text().catch(() => '');
      let msg = t;
      try {
        const parsed = JSON.parse(t) as { error?: string };
        msg = parsed.error || t;
      } catch {
        // plain text error
      }
      throw new ApiError(res.status, msg || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const sepRe = /\r?\n\r?\n/;

    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) {
        buf += dec.decode();
        break;
      }
      buf += dec.decode(value, { stream: true });
      let m: RegExpExecArray | null;
      while ((m = sepRe.exec(buf)) !== null) {
        const frame = buf.slice(0, m.index);
        buf = buf.slice(m.index + m[0].length);
        dispatchSseFrame(frame, onEvent);
      }
    }
    if (buf.trim()) {
      dispatchSseFrame(buf, onEvent);
    }
  })();

  return {
    abort: () => ac.abort(),
    done,
  };
}
