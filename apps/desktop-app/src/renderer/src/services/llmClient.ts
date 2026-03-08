/**
 * LLM Client — OpenAI 兼容 API 调用
 * 输出：结构化 JSON (LLMResult)
 *
 * Phase 1 扩展：支持自定义 system prompt（增量分析模式）
 * Phase 2 扩展：支持 VLM 图片理解（发送聊天截图）
 */
import type { LLMResult } from '../types'
import { buildPrompt } from './promptBuilder'

interface LLMConfig {
  baseUrl: string
  apiKey: string
  model: string
  supportsVision?: boolean
}

/* 1×1 白色像素 PNG — 用于探测模型是否支持 vision */
const TINY_IMAGE_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='

/**
 * 探测模型是否支持 vision（发送微型图片，若 200 即支持）
 * @returns true=支持图片, false=不支持
 */
export async function probeVisionSupport(config: LLMConfig): Promise<boolean> {
  try {
    const resp = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model || 'gpt-4o-mini',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Describe this image in one word.' },
              {
                type: 'image_url',
                image_url: { url: `data:image/png;base64,${TINY_IMAGE_B64}`, detail: 'low' },
              },
            ],
          },
        ],
        max_tokens: 10,
      }),
      signal: AbortSignal.timeout(20_000),
    })
    // 2xx → 模型能正常处理图片
    return resp.ok
  } catch {
    return false
  }
}

/**
 * 发送到 LLM 并解析结构化输出
 *
 * @param text      用户消息文本（手动模式：OCR全文；增量模式：已构建好的 user prompt）
 * @param config    LLM 配置
 * @param customSystemPrompt  可选自定义系统提示词（增量模式使用）
 * @param draft     可选草稿
 * @param imageBase64  可选聊天截图 JPEG base64（当模型支持 vision 时附加）
 */
export async function analyzeLLM(
  text: string,
  config: LLMConfig,
  customSystemPrompt?: string,
  draft?: string,
  imageBase64?: string,
): Promise<{ ok: boolean; result?: LLMResult; error?: string }> {
  if (!config.apiKey) {
    return { ok: false, error: '请先在设置中配置 API Key' }
  }

  // 如果提供了自定义 system prompt，直接使用 text 作为 user 消息
  let systemMsg: string
  let userMsg: string

  if (customSystemPrompt) {
    systemMsg = customSystemPrompt
    userMsg = text
  } else {
    const prompt = buildPrompt(text, draft)
    systemMsg = prompt.system
    userMsg = prompt.user
  }

  // 当模型支持 vision 且有截图时，构建多模态消息
  // 注：VLM 相关系统提示词已由 promptBuilder 统一注入，此处仅处理消息格式
  const sendImage = !!(imageBase64 && config.supportsVision)

  // 构建 user content：纯文本 或 多模态（text + image_url）
  const userContent: string | Array<Record<string, any>> = sendImage
    ? [
        { type: 'text', text: userMsg },
        {
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${imageBase64}`, detail: 'low' },
        },
      ]
    : userMsg

  try {
    const resp = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: 'system', content: systemMsg },
          { role: 'user', content: userContent }
        ],
        temperature: 0.7,
        max_tokens: 2000
      }),
      signal: AbortSignal.timeout(90_000)
    })

    if (!resp.ok) {
      const errBody = await resp.text()
      return { ok: false, error: `LLM API 错误 (${resp.status}): ${errBody.slice(0, 200)}` }
    }

    const data = await resp.json()
    const content = data.choices?.[0]?.message?.content || ''

    // 尝试解析 JSON
    const parsed = tryParseJSON(content)
    if (parsed) {
      return { ok: true, result: parsed as LLMResult }
    }

    // JSON 解析失败，返回兜底
    return { ok: true, result: buildFallbackResult(content) }
  } catch (err: any) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return { ok: false, error: '模型响应超时（已等待 90 秒）。可能原因：模型推理较慢或网络不稳定，请重试。' }
    }
    return { ok: false, error: `请求失败: ${err.message}` }
  }
}

/** 尝试从 LLM 输出中提取 JSON */
function tryParseJSON(text: string): any {
  // 直接尝试
  try { return JSON.parse(text) } catch { /* noop */ }

  // 尝试提取 ```json ... ``` 块
  const match = text.match(/```json\s*([\s\S]*?)```/)
  if (match) {
    try { return JSON.parse(match[1]) } catch { /* noop */ }
  }

  // 尝试找到第一个 { ... } 块
  const braceStart = text.indexOf('{')
  const braceEnd = text.lastIndexOf('}')
  if (braceStart >= 0 && braceEnd > braceStart) {
    try { return JSON.parse(text.slice(braceStart, braceEnd + 1)) } catch { /* noop */ }
  }

  return null
}

/** JSON 解析失败时的兜底结构 */
function buildFallbackResult(rawContent: string): LLMResult {
  return {
    subtext: { summary: '（模型输出未能结构化，原始回复见下方）', evidence: [] },
    emotion: { score: 50, urgency: 50, riskLevel: 'yellow', riskNote: '无法解析结构化输出' },
    replies: [
      { style: '原始回复', text: rawContent.slice(0, 500), purpose: '模型原始输出', risk: '未结构化' }
    ],
    taboos: []
  }
}

/** 模型超时兜底 */
function buildTimeoutFallback(): LLMResult {
  return {
    subtext: { summary: '模型响应超时，以下是通用建议', evidence: [] },
    emotion: { score: 50, urgency: 50, riskLevel: 'yellow', riskNote: '超时兜底' },
    replies: [
      { style: '先澄清', text: '关于这个问题，我想先确认一下：你说的是……对吗？', purpose: '争取时间、避免误解', risk: '无' },
      { style: '给承诺', text: '明白了，我这边梳理一下，今天下班前给你一个明确的方案。', purpose: '稳住对方', risk: '注意承诺可兑现' },
      { style: '表态度', text: '感谢提醒，我非常重视这个问题，马上安排跟进。', purpose: '表达重视', risk: '避免空话' }
    ],
    taboos: [
      { word: '不知道', reason: '显得不专业', alternative: '我需要确认一下' },
      { word: '不是我的问题', reason: '推卸责任', alternative: '我来看看怎么解决' }
    ]
  }
}
