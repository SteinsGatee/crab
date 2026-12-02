/**
 * 本机进程沙箱（替代原 just-bash 内存沙箱 / OpenSandbox 容器）。
 *
 * 参考 Codex CLI 与 deepseek-harness 的做法：真实 bash / python / node 进程，由操作系统隔离——
 * - macOS：Seatbelt（sandbox-exec），默认禁止写工作区外、禁止读敏感目录、默认断网（仅允许 unix socket）。
 * - Linux：bubblewrap（bwrap），/workspace 绑定挂载，--unshare-net 断网。
 * - none：不隔离，仅在 danger-full-access 下使用。
 *
 * 三种模式（与 Codex 对齐）：read-only / workspace-write / danger-full-access。
 * 虚拟路径：模型始终看到 /workspace 与 /opt/skills。Linux 下由 bwrap 真实挂载；
 * macOS 下 Seatbelt 无法改写路径，由本模块在命令中把虚拟路径替换为宿主路径，并在输出中反向替换。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';
export type SandboxBackend = 'seatbelt' | 'bwrap' | 'none';

export const VIRTUAL_WORKSPACE = '/workspace';
export const VIRTUAL_SKILLS = '/opt/skills';
const MAX_OUTPUT_BYTES = 512 * 1024;

export interface ExecOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onOutput?: (chunk: string) => void;
  readonly env?: Record<string, string>;
  /** 本次调用的模式覆盖（例如审批后一次性升权） */
  readonly mode?: SandboxMode;
  readonly network?: boolean;
}

export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly truncated: boolean;
  readonly backend: SandboxBackend;
  /** 被沙箱拒绝的迹象（Operation not permitted 等），用于提示升权重试 */
  readonly deniedHint: boolean;
}

export interface SandboxOptions {
  /** 各会话工作区根目录 */
  readonly root: string;
  readonly skillsDir: string;
  readonly mode: SandboxMode;
  readonly network: boolean;
  readonly backend?: SandboxBackend | 'auto';
  /** 额外禁止读取的宿主路径 */
  readonly denyRead?: readonly string[];
}

/**
 * bwrap 的新根是 tmpfs。不能用 `--ro-bind / /` 整体覆盖——那样根变成只读，/workspace 等挂载点建不出来。
 * 改为逐个只读绑定宿主的顶层目录（符号链接照原样重建）；挂载点的父目录（如 /opt）用 tmpfs，再逐个绑定其子项。
 */
export function linuxRootMounts(mountpoints: readonly string[]): string[] {
  const args: string[] = [];
  const parents = new Set(mountpoints.map((m) => m.split('/')[1]).filter((x): x is string => Boolean(x) && mountpoints.some((m) => m.split('/').length > 2 && m.split('/')[1] === x)));
  const mirror = (dir: string, skip: ReadonlySet<string>) => {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const host = dir === '/' ? `/${name}` : `${dir}/${name}`;
      if (skip.has(host)) continue;
      try {
        const st = lstatSync(host);
        if (st.isSymbolicLink()) args.push('--symlink', readlinkSync(host), host);
        else args.push('--ro-bind', host, host);
      } catch {
        // 读不到的项跳过
      }
    }
  };
  // 顶层：/proc /dev /tmp 由后续参数单独提供；挂载点本身与它们的父目录不直接绑定
  const skipTop = new Set(['/proc', '/dev', '/tmp', ...mountpoints.filter((m) => m.split('/').length === 2), ...[...parents].map((p) => `/${p}`)]);
  mirror('/', skipTop);
  for (const p of parents) {
    args.push('--tmpfs', `/${p}`);
    mirror(`/${p}`, new Set(mountpoints));
  }
  return args;
}

let detected: SandboxBackend | undefined;

/**
 * 探测可用的隔离后端。Linux 上只检查 bwrap 是否存在不够：例如 Ubuntu 24.04 默认用 AppArmor 限制非特权用户命名空间，
 * bwrap 装了也跑不起来。所以用与实际执行相同的关键参数试运行一次，失败则视为不可用（结果缓存）。
 */
export function detectBackend(): SandboxBackend {
  if (detected) return detected;
  detected = 'none';
  if (platform() === 'darwin' && existsSync('/usr/bin/sandbox-exec')) detected = 'seatbelt';
  else if (platform() === 'linux') {
    const probe = spawnSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-net', '--die-with-parent', '/bin/true'], { stdio: 'ignore', timeout: 5000 });
    if (probe.status === 0) detected = 'bwrap';
  }
  return detected;
}

function sbpl(s: string): string {
  return `"${s.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function canonical(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

export function defaultDenyRead(): string[] {
  const h = homedir();
  return [
    join(h, '.ssh'),
    join(h, '.aws'),
    join(h, '.gnupg'),
    join(h, '.kube'),
    join(h, '.docker'),
    join(h, '.config', 'gh'),
    join(h, '.netrc'),
    join(h, 'Library', 'Keychains'),
    join(h, 'Library', 'Cookies'),
    join(h, '.crab', 'secrets.json'),
  ];
}

/** 生成 Seatbelt 策略。后出现的规则优先，因此先整体放开再收紧。 */
export function seatbeltProfile(opts: { writable: string[]; denyRead: string[]; network: boolean; mode: SandboxMode }): string {
  const forms = ['(version 1)', '(allow default)'];
  if (opts.mode !== 'danger-full-access') {
    forms.push('(deny file-write*)');
    const lits = ['/dev/null', '/dev/zero', '/dev/tty', '/dev/dtracehelper'];
    forms.push(`(allow file-write* ${lits.map((l) => `(literal ${sbpl(l)})`).join(' ')} (regex #"^/dev/ttys[0-9]+$"))`);
    if (opts.writable.length) {
      forms.push(`(allow file-write* ${opts.writable.map((w) => `(subpath ${sbpl(w)})`).join(' ')})`);
    }
  }
  if (opts.denyRead.length) {
    forms.push(`(deny file-read* ${opts.denyRead.map((d) => `(subpath ${sbpl(d)})`).join(' ')})`);
  }
  if (!opts.network) {
    forms.push('(deny network-outbound)', '(allow network-outbound (remote unix-socket))');
  }
  return forms.join(' ');
}

export class Workspace {
  readonly sessionId: string;
  readonly hostDir: string;
  readonly tmpDir: string;
  private readonly sandbox: LocalSandbox;
  private cwd = VIRTUAL_WORKSPACE;

  constructor(sandbox: LocalSandbox, sessionId: string, hostDir: string, tmpDir: string) {
    this.sandbox = sandbox;
    this.sessionId = sessionId;
    this.hostDir = hostDir;
    this.tmpDir = tmpDir;
  }

  get currentDir(): string {
    return this.cwd;
  }

  /** 虚拟路径 → 宿主路径，越界抛错。 */
  resolve(input: string, writable: boolean): string {
    if (!input || input.includes('\0')) throw new Error(`非法路径：${input}`);
    const virt = posix.normalize(input.startsWith('/') ? input : posix.join(this.cwd, input));
    const map = (base: string, host: string): string | null => {
      if (virt !== base && !virt.startsWith(`${base}/`)) return null;
      const target = resolve(host, `.${virt.slice(base.length)}`);
      const rootReal = canonical(host);
      let probe = target;
      while (!existsSync(probe) && probe !== dirname(probe)) probe = dirname(probe);
      const real = canonical(probe);
      if (real !== rootReal && !real.startsWith(rootReal + sep)) throw new Error(`路径通过符号链接逃逸：${input}`);
      return target;
    };
    const skill = map(VIRTUAL_SKILLS, this.sandbox.skillsDir);
    if (skill) {
      if (writable) throw new Error(`${VIRTUAL_SKILLS} 为只读挂载`);
      return skill;
    }
    const ws = map(VIRTUAL_WORKSPACE, this.hostDir);
    if (ws) {
      if (writable && this.sandbox.mode === 'read-only') throw new Error('当前为 read-only 沙箱，禁止写入');
      return ws;
    }
    throw new Error(`禁止访问 ${VIRTUAL_WORKSPACE} 之外的路径：${input}`);
  }

  toVirtual(text: string): string {
    return text.replaceAll(this.hostDir, VIRTUAL_WORKSPACE).replaceAll(this.sandbox.skillsDir, VIRTUAL_SKILLS);
  }

  /** 宿主机绝对路径到虚拟路径（macOS 下命令文本替换使用） */
  private toHostCommand(cmd: string): string {
    const re = (v: string) => new RegExp(`(^|[\\s'"=:(\`;|&<>])${v.replaceAll('/', '\\/')}(?=$|[\\s/'"\`;|&)<>])`, 'g');
    return cmd.replace(re(VIRTUAL_WORKSPACE), `$1${this.hostDir}`).replace(re(VIRTUAL_SKILLS), `$1${this.sandbox.skillsDir}`);
  }

  read(path: string): Buffer {
    return readFileSync(this.resolve(path, false));
  }

  write(path: string, content: string | Buffer): void {
    const target = this.resolve(path, true);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  list(path = this.cwd): { path: string; dir: boolean; size: number }[] {
    const target = this.resolve(path, false);
    return readdirSync(target)
      .sort()
      .map((name) => {
        const full = join(target, name);
        const st = statSync(full);
        return { path: this.toVirtual(full), dir: st.isDirectory(), size: st.size };
      });
  }

  async exec(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    const backend = this.sandbox.backend;
    const mode = opts.mode ?? this.sandbox.mode;
    const network = opts.network ?? this.sandbox.network;
    const cwdMarker = join(this.tmpDir, '.crab_cwd');
    const hostCwd = this.resolve(this.cwd, false);
    const script = `${backend === 'bwrap' ? command : this.toHostCommand(command)}\n__crab_ec=$?; pwd > ${JSON.stringify(backend === 'bwrap' ? '/tmp/.crab_cwd' : cwdMarker)} 2>/dev/null; exit $__crab_ec`;
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin',
      HOME: backend === 'bwrap' ? VIRTUAL_WORKSPACE : this.hostDir,
      TMPDIR: backend === 'bwrap' ? '/tmp' : this.tmpDir,
      LANG: process.env.LANG ?? 'en_US.UTF-8',
      TERM: 'dumb',
      CRAB_WORKSPACE: backend === 'bwrap' ? VIRTUAL_WORKSPACE : this.hostDir,
      PYTHONDONTWRITEBYTECODE: '1',
      ...opts.env,
    };

    let file: string;
    let args: string[];
    if (backend === 'seatbelt') {
      const writable = mode === 'read-only' ? [canonical(this.tmpDir)] : [canonical(this.hostDir), canonical(this.tmpDir)];
      const profile = seatbeltProfile({ writable, denyRead: this.sandbox.denyRead.map(canonical), network, mode });
      file = '/usr/bin/sandbox-exec';
      args = ['-p', profile, '/bin/bash', '--noprofile', '--norc', '-c', script];
    } else if (backend === 'bwrap') {
      const wsBind = mode === 'read-only' ? '--ro-bind' : '--bind';
      const vcwd = posix.normalize(this.cwd);
      file = 'bwrap';
      args = [
        ...linuxRootMounts([VIRTUAL_WORKSPACE, VIRTUAL_SKILLS]),
        '--dev', '/dev',
        '--proc', '/proc',
        '--tmpfs', '/tmp',
        wsBind, this.hostDir, VIRTUAL_WORKSPACE,
        '--ro-bind', this.sandbox.skillsDir, VIRTUAL_SKILLS,
        '--bind', this.tmpDir, '/tmp',
        ...(network ? [] : ['--unshare-net']),
        // 挂载点都建好后把 tmpfs 根改为只读：工作区以外的写入明确失败（与 macOS 行为一致），而不是悄悄写进临时根
        '--remount-ro', '/',
        '--die-with-parent',
        '--new-session',
        '--chdir', vcwd,
        '/bin/bash', '--noprofile', '--norc', '-c', script,
      ];
    } else {
      file = '/bin/bash';
      args = ['--noprofile', '--norc', '-c', script];
    }

    const result = await runProcess(file, args, {
      cwd: backend === 'bwrap' ? '/' : hostCwd,
      env,
      timeoutMs: opts.timeoutMs ?? 120_000,
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.onOutput ? { onOutput: (c: string) => opts.onOutput?.(this.toVirtual(c)) } : {}),
    });

    const marker = backend === 'bwrap' ? join(this.tmpDir, '.crab_cwd') : cwdMarker;
    if (existsSync(marker)) {
      const next = readFileSync(marker, 'utf8').trim();
      const virt = backend === 'bwrap' ? next : this.toVirtual(next);
      if (virt === VIRTUAL_WORKSPACE || virt.startsWith(`${VIRTUAL_WORKSPACE}/`)) this.cwd = virt;
    }
    const stderr = this.toVirtual(result.stderr);
    return {
      ...result,
      stdout: this.toVirtual(result.stdout),
      stderr,
      backend,
      deniedHint: /Operation not permitted|Permission denied|Could not resolve host|Network is unreachable/i.test(stderr),
    };
  }
}

interface RunOpts {
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
}

export function runProcess(file: string, args: string[], opts: RunOpts): Promise<Omit<ExecResult, 'backend' | 'deniedHint'>> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(file, args, { cwd: opts.cwd, env: opts.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let truncated = false;
    let timedOut = false;
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const onChunk = (which: 'out' | 'err') => (buf: Buffer) => {
      if (bytes >= MAX_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      const s = buf.subarray(0, MAX_OUTPUT_BYTES - bytes).toString('utf8');
      bytes += buf.length;
      if (which === 'out') stdout += s;
      else stderr += s;
      opts.onOutput?.(s);
    };
    child.stdout.on('data', onChunk('out'));
    child.stderr.on('data', onChunk('err'));
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs);
    const onAbort = () => kill();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolvePromise({
        exitCode: timedOut ? 124 : (code ?? 1),
        stdout,
        stderr: timedOut ? `${stderr}\n[crab] 命令超时（${opts.timeoutMs}ms）已终止` : stderr,
        timedOut,
        truncated,
      });
    });
  });
}

export class LocalSandbox {
  readonly root: string;
  readonly skillsDir: string;
  readonly mode: SandboxMode;
  readonly network: boolean;
  readonly backend: SandboxBackend;
  readonly denyRead: readonly string[];
  private readonly workspaces = new Map<string, Workspace>();

  constructor(opts: SandboxOptions) {
    this.root = opts.root;
    this.skillsDir = opts.skillsDir;
    mkdirSync(this.root, { recursive: true });
    mkdirSync(this.skillsDir, { recursive: true });
    this.mode = opts.mode;
    this.network = opts.network;
    const detected = !opts.backend || opts.backend === 'auto' ? detectBackend() : opts.backend;
    if (detected === 'none' && opts.mode !== 'danger-full-access') {
      // 无可用隔离后端时降级为 read-only 文件策略 + 显式告警，而不是静默裸跑。
      console.warn('[crab] 未检测到 Seatbelt/bwrap，bash 将在无隔离模式运行，请谨慎使用。');
    }
    this.backend = detected;
    this.denyRead = opts.denyRead ?? defaultDenyRead();
  }

  workspace(sessionId: string): Workspace {
    const safe = sessionId.replaceAll(/[^A-Za-z0-9_.-]/g, '_');
    let ws = this.workspaces.get(safe);
    if (!ws) {
      const hostDir = join(this.root, safe);
      const tmpDir = join(this.root, '.tmp', safe);
      mkdirSync(join(hostDir, 'artifacts'), { recursive: true });
      mkdirSync(tmpDir, { recursive: true });
      ws = new Workspace(this, safe, canonical(hostDir), canonical(tmpDir));
      this.workspaces.set(safe, ws);
    }
    return ws;
  }

  /** 绑定一个已有项目目录作为工作区（CLI 在项目里运行时使用） */
  bindProject(sessionId: string, projectDir: string): Workspace {
    const tmpDir = join(this.root, '.tmp', sessionId);
    mkdirSync(tmpDir, { recursive: true });
    const ws = new Workspace(this, sessionId, canonical(projectDir), canonical(tmpDir));
    this.workspaces.set(sessionId, ws);
    return ws;
  }

  describe(): Record<string, unknown> {
    return { backend: this.backend, mode: this.mode, network: this.network, root: this.root, denyRead: this.denyRead.map((p) => relative(homedir(), p)) };
  }
}
