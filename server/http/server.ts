/**
 * 本地 HTTP 服务（node:http，零依赖）：
 * - 只监听 127.0.0.1；校验 Host 头防 DNS rebinding；/api 需要 x-crab-token（启动时随机生成，桌面壳/浏览器通过 URL hash 获取）。
 * - 路由由各插件注册；支持 SSE。
 * - 同时托管 web/ 静态资源（网页端与桌面端共用）。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HttpContext, HttpRoute, Kernel } from '../core/kernel.ts';

const WEB_ROOT = resolve(fileURLToPath(new URL('../../web/dist', import.meta.url)));
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};
const MAX_BODY = 10 * 1024 * 1024;

function compile(path: string): { re: RegExp; keys: string[] } {
  const keys: string[] = [];
  const re = new RegExp(
    `^${path.replace(/\/:([A-Za-z_]+)/g, (_m, k: string) => {
      keys.push(k);
      return '/([^/]+)';
    })}/?$`,
  );
  return { re, keys };
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function safeDecode(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/**
 * 额外允许的 Host（默认只有本机）：
 * - CRAB_ALLOWED_HOSTS：逗号分隔，显式开启；
 * - GitHub Codespaces：只放行当前 codespace 自己的转发域名 <codespace>-<port>.<转发域>（转发端口默认私有，需要 codespace 所有者登录）。
 */
function extraHosts(): string[] {
  const list = (process.env.CRAB_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  const name = process.env.CODESPACE_NAME;
  const domain = process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN;
  if (process.env.CODESPACES === 'true' && name && domain) list.push(`${name}-${process.env.CRAB_PORT ?? '3780'}.${domain}`.toLowerCase());
  return list;
}

export interface ServeOptions {
  readonly port: number;
  readonly host?: string;
  readonly token?: string;
}

export async function startServer(kernel: Kernel, opts: ServeOptions): Promise<{ server: Server; url: string; token: string }> {
  const token = opts.token ?? randomBytes(18).toString('base64url');
  const host = opts.host ?? '127.0.0.1';
  const compiled = new Map<HttpRoute, { re: RegExp; keys: string[] }>();
  const routeOf = (r: HttpRoute) => {
    let c = compiled.get(r);
    if (!c) {
      c = compile(r.path);
      compiled.set(r, c);
    }
    return c;
  };

  kernel.route({ method: 'GET', path: '/api/health', handler: (ctx) => ctx.json(200, { ok: true, plugins: kernel.plugins.map((p) => p.name), pid: process.pid }) });

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const hostHeader = (req.headers.host ?? '').replace(/:\d+$/, '');
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostHeader) && !extraHosts().includes(hostHeader.toLowerCase())) {
        res.writeHead(403).end('forbidden host');
        return;
      }
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('referrer-policy', 'no-referrer');

      if (!url.pathname.startsWith('/api/')) return serveStatic(url.pathname, res);

      const given = String(req.headers['x-crab-token'] ?? url.searchParams.get('token') ?? '');
      if (url.pathname !== '/api/health' && !safeEqual(given, token)) {
        res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      const method = req.method ?? 'GET';
      for (const r of kernel.routes) {
        if (r.method !== method) continue;
        const { re, keys } = routeOf(r);
        const m = re.exec(url.pathname);
        if (!m) continue;
        const params: Record<string, string> = {};
        for (let i = 0; i < keys.length; i++) {
          const decoded = safeDecode(m[i + 1] ?? '');
          if (decoded === null) {
            res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid url encoding' }));
            return;
          }
          params[keys[i]!] = decoded;
        }
      let bodyCache: Promise<unknown> | null = null;
      let sseOpen = false;
      const ctx: HttpContext = {
        method,
        path: url.pathname,
        params,
        query: url.searchParams,
        body() {
          bodyCache ??= new Promise((resolveBody, reject) => {
            const chunks: Buffer[] = [];
            let size = 0;
            req.on('data', (c: Buffer) => {
              size += c.length;
              if (size > MAX_BODY) {
                reject(new Error('请求体过大'));
                req.destroy();
              } else chunks.push(c);
            });
            req.on('end', () => {
              const text = Buffer.concat(chunks).toString('utf8');
              try {
                resolveBody(text ? JSON.parse(text) : null);
              } catch {
                reject(new Error('请求体不是合法 JSON'));
              }
            });
            req.on('error', reject);
          });
          return bodyCache;
        },
        json(status, data) {
          if (res.headersSent) return;
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(JSON.stringify(data));
        },
        sse() {
          const ac = new AbortController();
          sseOpen = true;
          res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
          res.write(': connected\n\n');
          const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
          res.on('close', () => {
            clearInterval(ping);
            ac.abort();
          });
          return {
            signal: ac.signal,
            send(event, data) {
              if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
            },
            end() {
              clearInterval(ping);
              if (!res.writableEnded) res.end();
            },
          };
        },
        raw: { req, res },
      };
      try {
        await r.handler(ctx);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (sseOpen) {
          if (!res.writableEnded) {
            res.write(`event: error\ndata: ${JSON.stringify({ message: msg })}\n\n`);
            res.end();
          }
        } else ctx.json(500, { error: msg });
      }
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'not found' }));
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' }).end(
          JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
        );
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(opts.port, host, () => resolveListen());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port;
  return { server, url: `http://127.0.0.1:${port}`, token };
}

function serveStatic(pathname: string, res: ServerResponse): void {
  const decoded = safeDecode(pathname);
  if (decoded === null) {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('bad request');
    return;
  }
  let file = resolve(WEB_ROOT, `.${decoded}`);
  if (file !== WEB_ROOT && !file.startsWith(WEB_ROOT + sep)) {
    res.writeHead(403).end();
    return;
  }
  if (!existsSync(file) || statSync(file).isDirectory()) {
    if (extname(decoded)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
      return;
    }
    file = join(WEB_ROOT, 'index.html');
  }
  if (!existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('web 构建产物缺失，请先执行 pnpm build');
    return;
  }
  const ext = extname(file);
  const cacheControl =
    ext === '.html'
      ? 'no-store'
      : decoded.startsWith('/assets/')
        ? 'public, max-age=31536000, immutable'
        : 'max-age=60';
  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': cacheControl,
    'content-security-policy':
      "default-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'; img-src 'self' data: blob: https:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-src 'self' blob:",
  });
  res.end(readFileSync(file));
}
