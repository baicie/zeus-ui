import { createHash } from 'node:crypto'

export function normalize(value) {
  return value
    .normalize('NFKC')
    .replace(/[\p{Cf}\s._/\\-]/gu, '')
    .toLowerCase()
}

export const rules = [
  [
    '中国大陆手机号',
    /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\d)/,
  ],
  [
    '身份证号',
    /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dx](?!\d)/i,
  ],
  [
    '用户主目录',
    /(?:^|file:\/\/|[\s"'=(\x60:])(?:\/(?:Users|home)\/|[a-z]:[\\/]+Users[\\/]+)[\p{L}\d._-]+(?=[\\/\s"'\x60)]|$)/iu,
  ],
  [
    '内网地址',
    /(?<![\w.])(?:192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2}(?![\w.])|(?<![\w.])10(?:\.\d{1,3}){3}(?![\w.])|https?:\/\/[\w.-]+\.(?:corp|internal|intranet)\b/i,
  ],
  ['私钥', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----/],
  [
    '访问令牌',
    /(?<![a-z0-9])(?:gh[pousr]_|github_pat_|npm_|xox[baprs]-|sk-)[\w-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}/,
  ],
  [
    '凭据',
    /(?:bearer|authorization:\s*basic)\s+[\w+/=.-]{12,}|[a-z][\w+.-]*:\/\/[^/\s:@]+:[^\s/@]+@/i,
  ],
  [
    '明文密钥',
    /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|password|auth[_-]?token|_authToken)["']?\s*[:=]\s*(?:["'][\w+/=.!@#%-]{8,}["']|[\w+/=!-]{16,}(?:\s|$))/i,
  ],
]

export const riskyFile =
  /(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$).+)?|\.envrc|\.netrc|\.pypirc|id_(?:rsa|dsa|ecdsa|ed25519)|credentials\.json|.*\.(?:pem|key|p12|pfx|jks|har|log|dump|sqlite3?|kdbx))$/i

export function hasPrivateEmail(line) {
  if (!line.includes('@')) return false
  const addresses = line.matchAll(
    /[\w.%+-]{1,64}@([a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,})\b/gi,
  )
  for (const [email, domain] of addresses) {
    if (
      /^(?:users\.noreply\.github\.com|example\.(?:org|com|net))$|\.(?:test|invalid|example)$/i.test(
        domain,
      )
    ) {
      continue
    }
    if (!/^(?:noreply|support)@github\.com$/i.test(email)) return true
  }
  return false
}

/**
 * Returns the category of the first rule hit, never the matched text.
 * Terms must already be normalized with `normalize`.
 */
export function findContentIssue(text, terms) {
  const value = text.normalize('NFKC').replace(/[\p{Cf}\0]/gu, '')
  const folded = normalize(value)
  if (terms.some(term => folded.includes(term))) {
    return { kind: 'term', category: '本机禁止公开的标识' }
  }
  if (hasPrivateEmail(value)) {
    return { kind: 'email', category: '非匿名邮箱' }
  }
  for (const [name, pattern] of rules) {
    if (pattern.test(value)) return { kind: 'rule', category: name }
  }
  return null
}

// 窄范围白名单：仅允许 LICENSE / COPYING 中两条上游第三方许可的公开版权
// 署名行（Transcrypt 上游 MIT 许可正文，来源 packages/genui/schema/LICENSE）。
// 按规范化整行内容的 SHA-256 精确匹配，仓库源码中不复写邮箱；行内追加任何
// 其它内容都会改变摘要，仍按原规则命中。
export const LICENSE_CREDIT_FILE_NAMES = Object.freeze(['license', 'copying'])

export const LICENSE_CREDIT_ALLOWLIST = Object.freeze([
  {
    source:
      'packages/genui/schema/LICENSE:207 - Transcrypt upstream MIT license copyright notice',
    normalizedSha256:
      '0b42f5dc788314892f93cf7ed742083c2ac8300f325ba7a5cb86c19fd1887693',
  },
  {
    source:
      'packages/genui/schema/LICENSE:208 - Transcrypt upstream MIT license copyright notice',
    normalizedSha256:
      'd09a691fff50fb2939e902a5c581648e61bf6c3f32b2d68c80cf6f1a4dd1cdb4',
  },
])

export function isAllowedLicenseCreditLine(line) {
  const value = line.normalize('NFKC').replace(/[\p{Cf}\0]/gu, '')
  const digest = createHash('sha256').update(normalize(value)).digest('hex')
  return LICENSE_CREDIT_ALLOWLIST.some(
    entry => entry.normalizedSha256 === digest,
  )
}
