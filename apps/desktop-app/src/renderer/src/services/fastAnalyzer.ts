/**
 * fastAnalyzer.ts — 快响应规则引擎 (Phase 1 - D3)
 *
 * 基于关键词的本地风险检测，不调用 LLM，200ms 内给出初步判断。
 * 用于 watching → new_message → fast_result 快速过渡。
 *
 * 规则：
 * 1. 高压词检测（命令 / 催促 / 威胁）
 * 2. 问题检测（疑问词 + 问号模式）
 * 3. 上下文窗口：匹配词 ±10~15 字符
 * 4. 30s 去重 cooldown（相同 triggerReason）
 */

import type { FastAnalysisResult } from '../types'

/* ────── 关键词表 ────── */

const HIGH_PRESSURE_KEYWORDS = [
  '必须', '立刻', '马上', '赶紧', '限你', '最后通牒',
  '别废话', '不准', '不许', '不行', '否则', '后果自负',
  '你给我', '听清楚', '警告', '最后一次', '再不',
  '不答应就', '别怪我', '信不信', '你等着',
]

const URGENCY_KEYWORDS = [
  '着急', '急', '快点', '快', '赶快', '抓紧',
  '等不了', '催', '来不及', '火烧眉毛',
  '紧急', '十万火急', '加急',
]

const QUESTION_PATTERNS = [
  /你(到底|究竟)?是不是/,
  /为什么(不|要|会|还)/,
  /怎么回事/,
  /什么意思/,
  /你说(清楚|明白)/,
  /回答我/,
  /你(有没有|能不能|愿不愿)/,
  /[\?？]$/m,
]

/* ────── 上下文窗口提取 ────── */

const CONTEXT_WINDOW = 15 // 前后各 15 字符

function extractContext(text: string, matchIndex: number, matchLength: number): string {
  const start = Math.max(0, matchIndex - CONTEXT_WINDOW)
  const end = Math.min(text.length, matchIndex + matchLength + CONTEXT_WINDOW)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < text.length ? '…' : ''
  return prefix + text.slice(start, end) + suffix
}

/* ────── 30 秒去重 Cooldown ────── */

const COOLDOWN_MS = 30_000
const _triggerHistory: Map<string, number> = new Map()

function isOnCooldown(triggerReason: string): boolean {
  const lastTime = _triggerHistory.get(triggerReason)
  if (!lastTime) return false
  return Date.now() - lastTime < COOLDOWN_MS
}

function recordTrigger(triggerReason: string): void {
  _triggerHistory.set(triggerReason, Date.now())
  // 清理过期条目
  if (_triggerHistory.size > 50) {
    const now = Date.now()
    for (const [key, ts] of _triggerHistory) {
      if (now - ts > COOLDOWN_MS * 2) _triggerHistory.delete(key)
    }
  }
}

/* ────── 方向标记过滤 ────── */

const DIRECTION_TAG_RE = /^\[(?:对方|我)\]\s*/

/**
 * 从带方向标记的文本中提取仅「对方」的消息行。
 * 没有标记的行归属最近一个标记的发送者。
 */
function extractOpponentText(annotatedText: string): string {
  const lines = annotatedText.split('\n')
  const opponentLines: string[] = []
  let lastSender: '对方' | '我' | null = null

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue

    if (trimmed.startsWith('[对方]')) {
      lastSender = '对方'
      opponentLines.push(trimmed.replace(DIRECTION_TAG_RE, ''))
    } else if (trimmed.startsWith('[我]')) {
      lastSender = '我'
      // 跳过自己的消息
    } else {
      // 无标记行：继承上一个发送者
      if (lastSender === '对方') {
        opponentLines.push(trimmed)
      }
    }
  }
  return opponentLines.join('\n')
}

/* ────── 主分析函数 ────── */

/**
 * 快速分析新增文本，200ms 内返回。
 * 输入文本可能带有 [对方]/[我] 方向标记，只对「对方」消息做关键词检测。
 *
 * @param addedText  - 增量文本（带方向标记的 annotatedAddedText）
 * @param fullText   - 完整文本（用于上下文提取，可带方向标记）
 * @returns FastAnalysisResult
 */
export function analyzeFast(addedText: string, fullText?: string): FastAnalysisResult {
  const raw = addedText.trim()
  if (!raw) {
    return { shouldNotify: false, riskLevel: 'green', urgency: 0, triggerReason: '' }
  }

  // 只对「对方」的消息做关键词检测，避免误报自己发的内容
  const text = extractOpponentText(raw) || raw.replace(DIRECTION_TAG_RE, '')
  if (!text.trim()) {
    // 全是自己的消息，不触发
    return { shouldNotify: false, riskLevel: 'green', urgency: 0, triggerReason: '' }
  }

  const searchText = fullText || raw

  // 1. 高压词检测 → red
  for (const kw of HIGH_PRESSURE_KEYWORDS) {
    const idx = text.indexOf(kw)
    if (idx !== -1) {
      const reason = `高压: ${kw}`
      if (isOnCooldown(reason)) continue
      recordTrigger(reason)
      const fIdx = searchText.indexOf(kw)
      return {
        shouldNotify: true,
        riskLevel: 'red',
        urgency: 85,
        triggerReason: reason,
        triggerContext: fIdx !== -1 ? extractContext(searchText, fIdx, kw.length) : undefined,
      }
    }
  }

  // 2. 催促词检测 → yellow
  for (const kw of URGENCY_KEYWORDS) {
    const idx = text.indexOf(kw)
    if (idx !== -1) {
      const reason = `催促: ${kw}`
      if (isOnCooldown(reason)) continue
      recordTrigger(reason)
      const fIdx = searchText.indexOf(kw)
      return {
        shouldNotify: true,
        riskLevel: 'yellow',
        urgency: 55,
        triggerReason: reason,
        triggerContext: fIdx !== -1 ? extractContext(searchText, fIdx, kw.length) : undefined,
      }
    }
  }

  // 3. 问题模式检测 → yellow
  for (const pattern of QUESTION_PATTERNS) {
    const match = pattern.exec(text)
    if (match) {
      const reason = `提问: ${match[0]}`
      if (isOnCooldown(reason)) continue
      recordTrigger(reason)
      const fMatch = pattern.exec(searchText)
      return {
        shouldNotify: true,
        riskLevel: 'yellow',
        urgency: 40,
        triggerReason: reason,
        triggerContext: fMatch
          ? extractContext(searchText, fMatch.index, fMatch[0].length)
          : undefined,
      }
    }
  }

  // 4. 无风险
  return { shouldNotify: false, riskLevel: 'green', urgency: 0, triggerReason: '' }
}

/** 重置 cooldown 记录（切换会话时调用） */
export function resetCooldowns(): void {
  _triggerHistory.clear()
}
