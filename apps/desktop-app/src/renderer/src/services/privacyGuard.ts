/**
 * PrivacyGuard — 本地脱敏
 * 在发送给 LLM 前，屏蔽手机号、邮箱、身份证号等敏感信息
 * 所有正则均在本地运行，原始文本不会离开用户电脑
 */

/* ── 正则模式（注意：长模式在前，避免被短模式截断） ── */

/** 身份证号 18 位（前后必须为非数字边界） */
const ID_CARD_RE = /(?<!\d)\d{17}[\dXx](?!\d)/g

/** 银行卡号 15–19 位（支持空格/短横分隔） */
const BANK_CARD_RE = /(?<!\d)(?:\d{4}[\s-]?){3,4}\d{3,4}(?!\d)/g

/** 大陆手机号（前后非数字） */
const PHONE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g

/** 固定电话（区号 + 号码，如 010-12345678、0755-1234567） */
const LANDLINE_RE = /(?<!\d)0\d{2,3}[\s-]?\d{7,8}(?!\d)/g

/** 邮箱地址 */
const EMAIL_RE = /[\w.-]+@[\w.-]+\.\w{2,}/gi

/** IPv4 地址 */
const IPV4_RE = /(?<!\d)(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?!\d)/g

/** URL（http/https 链接，含路径和查询参数） */
const URL_RE = /https?:\/\/[^\s<>"'，。！？）】]+/gi

/** 脱敏规则列表 — 顺序很重要：长模式在前 */
const SANITIZE_RULES: Array<{ re: RegExp; label: string }> = [
  { re: URL_RE,       label: '[链接]' },
  { re: EMAIL_RE,     label: '[邮箱]' },
  { re: ID_CARD_RE,   label: '[身份证号]' },
  { re: BANK_CARD_RE, label: '[银行卡号]' },
  { re: PHONE_RE,     label: '[手机号]' },
  { re: LANDLINE_RE,  label: '[电话号码]' },
  { re: IPV4_RE,      label: '[IP地址]' },
]

/** 对文本进行脱敏 */
export function sanitizeText(text: string, enabled: boolean = true): string {
  if (!enabled) return text

  let result = text
  for (const { re, label } of SANITIZE_RULES) {
    re.lastIndex = 0
    result = result.replace(re, label)
  }
  return result
}

/**
 * 返回脱敏前后的对比信息（透明模式用）
 * replacements 中的 index 是在原始文本中的位置
 */
export function sanitizeWithDiff(text: string): {
  sanitized: string
  replacements: Array<{ original: string; replacement: string; index: number }>
} {
  const replacements: Array<{ original: string; replacement: string; index: number }> = []

  // 第一遍：从原始文本中收集所有匹配
  for (const { re, label } of SANITIZE_RULES) {
    re.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      replacements.push({ original: match[0], replacement: label, index: match.index })
    }
  }

  // 按原始位置排序、去重（相同 index 只保留最长匹配）
  replacements.sort((a, b) => a.index - b.index || b.original.length - a.original.length)
  const deduped: typeof replacements = []
  let lastEnd = -1
  for (const r of replacements) {
    if (r.index >= lastEnd) {
      deduped.push(r)
      lastEnd = r.index + r.original.length
    }
  }
  deduped.length = 0
  replacements.splice(0, replacements.length, ...deduped.length ? deduped : [])

  // 第二遍：执行替换
  let sanitized = text
  for (const { re, label } of SANITIZE_RULES) {
    re.lastIndex = 0
    sanitized = sanitized.replace(re, label)
  }

  // 重新收集（简化实现，保证 replacements 准确）
  replacements.length = 0
  for (const { re, label } of SANITIZE_RULES) {
    re.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      replacements.push({ original: match[0], replacement: label, index: match.index })
    }
  }
  replacements.sort((a, b) => a.index - b.index)

  return { sanitized, replacements }
}
