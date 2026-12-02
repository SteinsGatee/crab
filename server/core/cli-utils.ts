/** CLI 公共工具：参数解析、日期区间、输出格式。 */

export interface ParsedArgs {
  readonly _: string[];
  readonly flags: Record<string, string | boolean>;
}

/** 解析 --key value / --key=value / --flag / -f，其余为位置参数；"--" 之后全部视为位置参数 */
export function parseArgs(args: readonly string[], booleans: readonly string[] = []): ParsedArgs {
  const pos: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? '';
    if (a === '--') {
      pos.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const key = a.slice(2);
        const nxt = args[i + 1];
        if (!booleans.includes(key) && nxt !== undefined && !nxt.startsWith('-')) {
          flags[key] = nxt;
          i += 1;
        } else flags[key] = true;
      }
    } else if (a.startsWith('-') && a.length === 2) {
      flags[a.slice(1)] = true;
    } else pos.push(a);
  }
  return { _: pos, flags };
}

export function flagStr(p: ParsedArgs, key: string, d?: string): string | undefined {
  const v = p.flags[key];
  return typeof v === 'string' ? v : d;
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** 自然周（周一 00:00 至下周一 00:00）。offset=0 本周，-1 上周 */
export function weekRange(offset = 0, ref = new Date()): { from: number; to: number; label: string } {
  const day = startOfDay(ref);
  const dow = (day.getDay() + 6) % 7;
  const monday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - dow + offset * 7);
  const next = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7);
  const sunday = new Date(next.getTime() - 1);
  return { from: monday.getTime(), to: next.getTime(), label: `${fmtDate(monday)} ~ ${fmtDate(sunday)}` };
}

export function dayRange(dateStr?: string): { from: number; to: number; label: string } {
  const base = dateStr ? new Date(`${dateStr}T00:00:00`) : startOfDay(new Date());
  if (Number.isNaN(base.getTime())) throw new Error(`非法日期：${dateStr}（格式 YYYY-MM-DD）`);
  const from = startOfDay(base);
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
  return { from: from.getTime(), to: to.getTime(), label: fmtDate(from) };
}

export function fmtDate(d: Date | number): string {
  const x = typeof d === 'number' ? new Date(d) : d;
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  return `${fmtDate(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const color = {
  dim: (s: string) => (process.stdout.isTTY ? `\x1b[2m${s}\x1b[0m` : s),
  bold: (s: string) => (process.stdout.isTTY ? `\x1b[1m${s}\x1b[0m` : s),
  cyan: (s: string) => (process.stdout.isTTY ? `\x1b[36m${s}\x1b[0m` : s),
  green: (s: string) => (process.stdout.isTTY ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s: string) => (process.stdout.isTTY ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s: string) => (process.stdout.isTTY ? `\x1b[31m${s}\x1b[0m` : s),
};

export function printJson(v: unknown): void {
  process.stdout.write(`${JSON.stringify(v, null, 2)}\n`);
}
