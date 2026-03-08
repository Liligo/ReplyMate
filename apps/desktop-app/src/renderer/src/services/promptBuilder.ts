/**
 * Prompt Builder — 构建发给 LLM 的系统指令与用户消息
 *
 * 两种模式：
 * 1. 手动模式 (buildPrompt) — 完整截屏 OCR → LLM
 * 2. 增量模式 (buildIncrementalPrompt) — 只传新增消息 + 摘要上下文
 */

/* ────── 系统指令（共享） ────── */

const SYSTEM_PROMPT_BASE = `你是一位精通人际沟通与社交心理学的全能沟通顾问，能适应各种关系场景——职场、家庭、亲密关系、朋友社交等。你的核心能力是根据对话双方的关系类型和语境，给出恰如其分的沟通建议。

【聊天方向识别】
OCR 文本来自 QQ/微信等 IM 截屏。文本中的方向标记含义如下：
- [对方] 表示该行由对话对方（联系人）发送
- [我] 表示该行由"我"（用户自己）发送
- 没有标记的行可能是时间戳、系统通知或续行内容，属于其最近一个标记的发送者
- 群聊中，对方消息上方可能有发送者昵称
请根据这些标记准确区分消息发送者，重点分析对方的意图。

你的任务：
1) 用一句话给出对方的核心潜台词（subtext.summary），并列出2-3条证据（subtext.evidence），每条包含原文引用（quote）和解释（explanation）。
2) 输出情绪评估（emotion）：情绪得分（score, 0-100, 越高越负面）、紧迫度（urgency, 0-100）、风险灯（riskLevel: green/yellow/red）、风险说明（riskNote）。
3) 给出3条可直接发送的回复建议（replies），每条包含：风格标签（style）、回复文本（text）、目的（purpose）、风险提示（risk）。三条回复应风格各异、互补，分别代表不同的沟通策略角度（具体风格由【对象策略】指定；若未提供策略，请从对话语境自动推断双方关系并选择合适风格）。
4) 给出3个避坑词（taboos），每个包含：词语（word）、原因（reason）、替代表达（alternative）。避坑词要贴合当前对话的关系类型和语境。`

const SYSTEM_PROMPT_INCREMENTAL_EXTRA = `
5) 输出 contextSummary 字段：用 2-3 句话概括当前对话走向和情绪趋势，供下一轮增量分析使用。`

/* ── VLM 截图理解增强指令 ── */
const VLM_VISUAL_INSTRUCTIONS = `

【截图理解（已附聊天截图）】
本次分析同时附带了聊天窗口截图，请综合文字和图像进行分析：
1. **图片/表情/贴纸**：OCR 无法识别图片类消息，请通过截图判断其含义和情绪色彩，将其纳入潜台词和情绪评估。
2. **修正 OCR 误差**：若截图内容与 OCR 文字存在出入（错字、漏行、乱序），以截图为准。
3. **视觉语气线索**：注意消息气泡间距（连续发多条=急切）、撤回提示、"对方正在输入"等视觉信号。
4. **未读/已读回执**：若截图显示消息已读但对方未回复，可能暗示回避或冷处理。
5. 如果截图中无额外有价值的视觉信息，不要强行解读，以 OCR 文字为主。`

const FORMAT_RULES = `
【严格要求】
- 仅输出合法 JSON，不要输出任何额外文字、markdown 标记或代码块标记。
- JSON 结构必须包含：subtext、emotion、replies、taboos 四个顶层字段。
- 回复建议必须自然、可直接发送，不超过80字。
- 用中文输出。`

const FORMAT_RULES_INCREMENTAL = `
【严格要求】
- 仅输出合法 JSON，不要输出任何额外文字、markdown 标记或代码块标记。
- JSON 结构必须包含：subtext、emotion、replies、taboos、contextSummary 五个顶层字段。
- contextSummary 为字符串，2-3 句话概括当前对话走向和情绪趋势。
- 回复建议必须自然、可直接发送，不超过80字。
- 用中文输出。`

/* ────── 手动模式 ────── */

export function buildPrompt(
  recentMessages: string,
  draft?: string,
  identityProfile?: string,
  scenarioTag?: string,
  tagDirective?: string,
  userIntent?: string,
  hasImage?: boolean,
): { system: string; user: string } {
  let system = SYSTEM_PROMPT_BASE

  // 注入标签策略到系统 prompt
  if (tagDirective) {
    system += `\n\n【对象策略】\n${tagDirective}`
  }

  // VLM 截图理解增强
  if (hasImage) {
    system += VLM_VISUAL_INSTRUCTIONS
  }

  system += FORMAT_RULES

  let userMsg = `最近对话内容：\n${recentMessages}`
  if (draft) {
    userMsg += `\n\n我方草稿（可为空）：${draft}`
  }
  if (identityProfile) {
    userMsg += `\n\n对象档案：${identityProfile}`
  }
  if (scenarioTag) {
    userMsg += `\n\n场景标签：${scenarioTag}`
  }
  // 注入用户单次意图到用户 prompt
  if (userIntent) {
    userMsg += `\n\n【用户当前目标】\n${userIntent}`
  }

  return { system, user: userMsg }
}

/* ────── 增量模式 (Phase 1 新增) ────── */

export interface IncrementalPromptParams {
  /** 新增消息文本（diff 后的 addedText） */
  addedText: string
  /** 上一轮的 contextSummary（滚动摘要） */
  previousSummary?: string
  /** 最近 N 条消息（滑动窗口） */
  recentLines?: string[]
  /** 快响应触发信息 */
  fastTrigger?: { reason: string; context?: string }
  /** 草稿 */
  draft?: string
  /** 标签策略指令 */
  tagDirective?: string
  /** 用户单次意图 */
  userIntent?: string
  /** 是否附带聊天截图（VLM 模型增强） */
  hasImage?: boolean
}

export function buildIncrementalPrompt(params: IncrementalPromptParams): { system: string; user: string } {
  let system = SYSTEM_PROMPT_BASE + SYSTEM_PROMPT_INCREMENTAL_EXTRA

  // 注入标签策略到系统 prompt
  if (params.tagDirective) {
    system += `\n\n【对象策略】\n${params.tagDirective}`
  }

  // VLM 截图理解增强
  if (params.hasImage) {
    system += VLM_VISUAL_INSTRUCTIONS
  }

  system += FORMAT_RULES_INCREMENTAL

  let userMsg = ''

  // 1. 上下文摘要
  if (params.previousSummary) {
    userMsg += `【上轮对话摘要】\n${params.previousSummary}\n\n`
  }

  // 2. 最近消息窗口
  if (params.recentLines && params.recentLines.length > 0) {
    userMsg += `【近期消息】\n${params.recentLines.join('\n')}\n\n`
  }

  // 3. 新增内容（重点分析对象）
  userMsg += `【新增消息（重点分析）】\n${params.addedText}`

  // 4. 快响应触发
  if (params.fastTrigger) {
    userMsg += `\n\n⚠️ 已检测到风险信号：${params.fastTrigger.reason}`
    if (params.fastTrigger.context) {
      userMsg += `\n上下文：${params.fastTrigger.context}`
    }
  }

  // 5. 草稿
  if (params.draft) {
    userMsg += `\n\n我方草稿（可为空）：${params.draft}`
  }

  // 6. 用户单次意图
  if (params.userIntent) {
    userMsg += `\n\n【用户当前目标】\n${params.userIntent}`
  }

  return { system, user: userMsg }
}
