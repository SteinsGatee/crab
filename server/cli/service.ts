/**
 * 部署为本机后台服务：登录即启动、崩溃自动重启、日志写入 ~/.crab/logs/、固定访问令牌（地址不变）。
 * - macOS：launchd 用户服务（~/Library/LaunchAgents/ai.crab.server.plist）
 * - Linux：systemd 用户服务（~/.config/systemd/user/crab.service）
 * 只监听 127.0.0.1；团队共用的服务器部署见 docs（需要反向代理与 HTTPS）。
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { color } from '../core/cli-utils.ts';
import { homePath } from '../core/config.ts';
import type { Kernel } from '../core/kernel.ts';

const LABEL = 'ai.crab.server';
const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const REPO = fileURLToPath(new URL('../..', import.meta.url));

function serviceToken(): string {
  const file = homePath('service-token');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  mkdirSync(dirname(file), { recursive: true });
  const token = randomBytes(18).toString('base64url');
  writeFileSync(file, token, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function plist(port: number, token: string, logFile: string): string {
  const args = [process.execPath, MAIN, 'serve', '--port', String(port), '--token', token];
  const env: Record<string, string> = {
    PATH: [dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    HOME: homedir(),
    ...(process.env.CRAB_HOME ? { CRAB_HOME: process.env.CRAB_HOME } : {}),
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${args.map((a) => `\n    <string>${xml(a)}</string>`).join('')}
  </array>
  <key>WorkingDirectory</key><string>${xml(REPO)}</string>
  <key>EnvironmentVariables</key>
  <dict>${Object.entries(env)
    .map(([k, v]) => `\n    <key>${k}</key><string>${xml(v)}</string>`)
    .join('')}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${xml(logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict>
</plist>
`;
}

function systemdUnit(port: number, token: string, logFile: string): string {
  return `[Unit]
Description=Crab super agent
After=network-online.target

[Service]
ExecStart=${process.execPath} ${MAIN} serve --port ${port} --token ${token}
WorkingDirectory=${REPO}
Environment=HOME=${homedir()}
Restart=always
RestartSec=10
StandardOutput=append:${logFile}
StandardError=append:${logFile}

[Install]
WantedBy=default.target
`;
}

const plistPath = () => join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const unitPath = () => join(homedir(), '.config', 'systemd', 'user', 'crab.service');
const uid = () => String(process.getuid?.() ?? '');
const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8' });

async function health(port: number, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return true;
    } catch {
      // 还没起来
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

export function registerServiceCommands(k: Kernel): void {
  k.command({
    name: 'service install',
    summary: '部署为本机后台服务（登录自启、崩溃重启、固定地址）',
    usage: 'crab service install [--port 3780]',
    async run(args) {
      const i = args.indexOf('--port');
      const port = i >= 0 ? Number(args[i + 1]) : 3780;
      const token = serviceToken();
      const logDir = homePath('logs');
      mkdirSync(logDir, { recursive: true });
      const logFile = join(logDir, 'server.log');
      if (process.platform === 'darwin') {
        const file = plistPath();
        mkdirSync(dirname(file), { recursive: true });
        run('launchctl', ['bootout', `gui/${uid()}/${LABEL}`]);
        writeFileSync(file, plist(port, token, logFile));
        const r = run('launchctl', ['bootstrap', `gui/${uid()}`, file]);
        if (r.status !== 0) throw new Error(`launchctl bootstrap 失败：${r.stderr || r.stdout}`);
      } else if (process.platform === 'linux') {
        const file = unitPath();
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, systemdUnit(port, token, logFile));
        run('systemctl', ['--user', 'daemon-reload']);
        const r = run('systemctl', ['--user', 'enable', '--now', 'crab.service']);
        if (r.status !== 0) throw new Error(`systemctl 启用失败：${r.stderr || r.stdout}`);
      } else {
        throw new Error('目前只支持 macOS（launchd）和 Linux（systemd）');
      }
      const ok = await health(port, 20_000);
      console.log(`${ok ? color.green('●') : color.yellow('●')} Crab 服务${ok ? '已启动' : '已安装，但 20 秒内未响应（查看日志）'}`);
      console.log(`  地址：${color.cyan(`http://127.0.0.1:${port}/#token=${token}`)}`);
      console.log(color.dim(`  日志：${logFile}`));
      console.log(color.dim('  登录后自动启动，崩溃后自动重启；卸载：crab service uninstall'));
      return ok ? 0 : 1;
    },
  });
  k.command({
    name: 'service uninstall',
    summary: '停止并移除后台服务',
    async run() {
      if (process.platform === 'darwin') {
        run('launchctl', ['bootout', `gui/${uid()}/${LABEL}`]);
        rmSync(plistPath(), { force: true });
      } else if (process.platform === 'linux') {
        run('systemctl', ['--user', 'disable', '--now', 'crab.service']);
        rmSync(unitPath(), { force: true });
        run('systemctl', ['--user', 'daemon-reload']);
      }
      console.log('已移除后台服务（数据仍在 ~/.crab）');
    },
  });
  k.command({
    name: 'service status',
    summary: '后台服务状态',
    async run(args) {
      const i = args.indexOf('--port');
      const port = i >= 0 ? Number(args[i + 1]) : 3780;
      const installed = process.platform === 'darwin' ? existsSync(plistPath()) : existsSync(unitPath());
      const ok = await health(port, 1500);
      console.log(`${ok ? color.green('●') : color.red('●')} ${installed ? '已安装' : '未安装'} · ${ok ? '运行中' : '未响应'}`);
      if (installed && existsSync(homePath('service-token'))) console.log(`  地址：http://127.0.0.1:${port}/#token=${serviceToken()}`);
      return ok ? 0 : 1;
    },
  });
}
