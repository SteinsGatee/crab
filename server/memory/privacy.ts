/**
 * 隐私过滤（入口即执行，借鉴记忆面包）：
 * - 命中黑名单的项目/应用整条丢弃，只记计数；
 * - 文本中的密钥、令牌、密码、私钥、Cookie 等替换为占位符后再入库。
 */

const RULES: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[私钥]'],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, '[API_KEY]'],
  [/\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}/g, '[GITHUB_TOKEN]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[AWS_KEY]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '[SLACK_TOKEN]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[JWT]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi, '$1 [TOKEN]'],
  [/((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|secret[_-]?key|cookie)\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi, '$1[REDACTED]'],
  [/(^|\s)(-p(?=\S{4,})|--password[= ])\S+/g, '$1$2[REDACTED]'],
  [/(https?:\/\/)[^\s/:@]+:[^\s/@]+@/g, '$1[CRED]@'],
  [/\b1[3-9]\d{9}\b/g, '[手机号]'],
  [/\b\d{17}[\dXx]\b/g, '[身份证]'],
];

export function redact(text: string): string {
  let out = text;
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out;
}

export class PrivacyFilter {
  private readonly blocklist: string[];
  dropped = 0;

  constructor(blocklist: readonly string[]) {
    this.blocklist = blocklist.map((b) => b.toLowerCase()).filter(Boolean);
  }

  /** 返回 null 表示整条丢弃 */
  apply<T extends { title: string; content: string; project?: string | undefined }>(item: T): T | null {
    const hay = `${item.project ?? ''}\n${item.title}`.toLowerCase();
    if (this.blocklist.some((b) => hay.includes(b))) {
      this.dropped += 1;
      return null;
    }
    return { ...item, title: redact(item.title), content: redact(item.content) };
  }
}
